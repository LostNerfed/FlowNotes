import {
  Fragment,
  Slice,
  type Node as PMNode,
  type Schema,
} from "@tiptap/pm/model";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { Color } from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import { TextStyle } from "@tiptap/extension-text-style";
import Underline from "@tiptap/extension-underline";
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type Editor,
  type ReactNodeViewProps,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { exitSuggestion } from "@tiptap/suggestion";
import { common, createLowlight } from "lowlight";
import { AlertTriangle } from "lucide-react";
import {
  createElement,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type Ref,
} from "react";
import { ES } from "../../i18n/es";
import { api, resolveVaultAssetUrl } from "../../lib/ipc";
import {
  markdownToTipTapDoc,
  stripCalendarTaskMarkers,
  tipTapDocToMarkdown,
} from "../../lib/markdownCodec";
import type {
  CalendarItemDetail,
  FontStyle,
  NoteDocument,
  NoteTaskSyncPatch,
} from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { BlockHandle } from "./BlockHandle";
import { BacklinksPanel } from "./BacklinksPanel";
import {
  CalendarEventEmbedNode,
  EventEmbedPopover,
} from "./CalendarEventEmbedNode";
import {
  CalendarTaskItem,
  type ScheduleTaskRequest,
} from "./CalendarTaskItemView";
import { CalloutNode } from "./CalloutNode";
import { EditorBubbleMenu } from "./EditorBubbleMenu";
import { PageHeader } from "./PageHeader";
import { ScheduleTaskPopover } from "./ScheduleTaskPopover";
import {
  SlashMenu,
  SLASH_PLUGIN_KEY,
  createSlashCommandExtension,
  type SlashCommandItem,
  type SlashMenuHandle,
  type SlashMenuState,
} from "./SlashMenu";
import { ToggleNode } from "./ToggleNode";
import {
  WikiLinkNode,
  buildWikiLinkAttrs,
  countBareStems,
  ensureFolderPath,
  flattenTreeNotes,
  parseWikiLinkCreateTarget,
} from "./WikiLinkNode";
import {
  WikiLinkSuggestion,
  WIKI_LINK_PLUGIN_KEY,
  createWikiLinkSuggestionExtension,
  insertWikiLinkAtRange,
  type WikiLinkMenuHandle,
  type WikiLinkMenuState,
  type WikiLinkSuggestionItem,
} from "./WikiLinkSuggestion";

const lowlight = createLowlight(common);

const AUTOSAVE_DEBOUNCE_MS = 400;
const CALENDAR_SYNC_META = "calendarSync";

function stripCalendarAttrsFromHtml(html: string): string {
  return stripCalendarTaskMarkers(html).replace(
    /\sdata-cal-uid=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    ""
  );
}

function stripCalendarAttrsFromFragment(
  fragment: Fragment,
  schema: Schema
): Fragment {
  let changed = false;
  const children: PMNode[] = [];
  fragment.forEach((child) => {
    const cleaned = stripCalendarAttrsFromNode(child, schema);
    if (cleaned !== child) changed = true;
    children.push(cleaned);
  });
  return changed ? Fragment.fromArray(children) : fragment;
}

function stripCalendarAttrsFromNode(node: PMNode, schema: Schema): PMNode {
  if (node.isText) return node;
  const cleanedContent =
    node.content.size > 0
      ? stripCalendarAttrsFromFragment(node.content, schema)
      : node.content;
  const needsStrip =
    node.type.name === "taskItem" && Boolean(node.attrs?.calUid);
  if (!needsStrip && cleanedContent === node.content) {
    return node;
  }
  const nextAttrs = needsStrip ? { ...node.attrs, calUid: null } : node.attrs;
  return node.type.create(nextAttrs, cleanedContent, node.marks);
}

function stripCalendarAttrsFromSlice(slice: Slice, schema: Schema): Slice {
  const cleaned = stripCalendarAttrsFromFragment(slice.content, schema);
  if (cleaned === slice.content) return slice;
  return new Slice(cleaned, slice.openStart, slice.openEnd);
}

function coordsToAnchorRect(
  view: Editor["view"],
  pos: number
): DOMRect | null {
  try {
    const clamped = Math.max(0, Math.min(pos, view.state.doc.content.size));
    const coords = view.coordsAtPos(clamped);
    return {
      x: coords.left,
      y: coords.top,
      top: coords.top,
      left: coords.left,
      right: coords.right,
      bottom: coords.bottom,
      width: Math.max(0, coords.right - coords.left),
      height: Math.max(0, coords.bottom - coords.top),
      toJSON: () => ({}),
    } as DOMRect;
  } catch {
    return null;
  }
}

/**
 * Applies a single `NoteTaskSyncPatch` surgically to the matching `taskItem`
 * node without reloading the document, dropping unsaved edits in other blocks,
 * or losing the user's cursor selection.
 */
export function applyNoteTaskSyncPatch(
  editor: Editor,
  patch: NoteTaskSyncPatch
): boolean {
  if (editor.isDestroyed) return false;
  const targetUid = patch.uid.trim();
  if (!targetUid) return false;

  let matchPos: number | null = null;
  let matchNode: PMNode | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (matchPos !== null) return false;
    if (node.type.name === "taskItem" && node.attrs.calUid === targetUid) {
      matchPos = pos;
      matchNode = node;
      return false;
    }
    return true;
  });

  if (matchPos === null || !matchNode) return false;
  const taskNode = matchNode as PMNode;
  const taskPos = matchPos as number;

  const nextUid = patch.newUid?.trim() || targetUid;
  const nextChecked = Boolean(patch.checked);
  const normalizedSummary = patch.summary
    .replace(/\r\n|\r|\n/g, " ")
    .trim();

  const firstChild = taskNode.firstChild;
  const currentInlineMd =
    firstChild?.type.name === "paragraph"
      ? tipTapDocToMarkdown({
          type: "doc",
          content: [firstChild.toJSON()],
        })
          .replace(/\r?\n$/, "")
          .trim()
      : firstChild
        ? firstChild.textContent.trim()
        : "";
  const checkedChanged = Boolean(taskNode.attrs.checked) !== nextChecked;
  const uidChanged = taskNode.attrs.calUid !== nextUid;
  const summaryChanged =
    firstChild?.type.name === "paragraph" &&
    currentInlineMd !== normalizedSummary;

  if (!checkedChanged && !uidChanged && !summaryChanged) {
    return false;
  }

  const tr = editor.state.tr;
  if (checkedChanged || uidChanged) {
    tr.setNodeMarkup(taskPos, undefined, {
      ...taskNode.attrs,
      checked: nextChecked,
      calUid: nextUid,
    });
  }
  if (summaryChanged && firstChild) {
    const paraContentFrom = taskPos + 2;
    const paraContentTo = paraContentFrom + firstChild.content.size;
    if (normalizedSummary.length > 0) {
      let replacement: Fragment;
      try {
        const parsedDoc = markdownToTipTapDoc(normalizedSummary);
        const parsedFirst = parsedDoc.content?.[0];
        if (parsedFirst?.type === "paragraph" && parsedFirst.content?.length) {
          replacement = Fragment.fromArray(
            parsedFirst.content.map((childJson) =>
              editor.state.schema.nodeFromJSON(childJson)
            )
          );
        } else if (parsedFirst?.type === "paragraph") {
          replacement = Fragment.empty;
        } else {
          replacement = Fragment.from(
            editor.state.schema.text(normalizedSummary)
          );
        }
      } catch {
        replacement = Fragment.from(
          editor.state.schema.text(normalizedSummary)
        );
      }
      if (replacement.size > 0) {
        tr.replaceWith(paraContentFrom, paraContentTo, replacement);
      } else {
        tr.delete(paraContentFrom, paraContentTo);
      }
    } else {
      tr.delete(paraContentFrom, paraContentTo);
    }
  }
  tr.setMeta(CALENDAR_SYNC_META, true);
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  return true;
}

const FONT_CLASS_MAP: Record<FontStyle, string> = {
  sans: "font-sans",
  serif: "font-serif",
  mono: "font-mono",
};

function VaultImageView({ node }: ReactNodeViewProps) {
  const vaultPath = useWorkspaceStore((s) => s.vault?.path ?? null);
  const rawSrc = typeof node.attrs.src === "string" ? node.attrs.src : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const title = typeof node.attrs.title === "string" ? node.attrs.title : undefined;
  const resolvedSrc = resolveVaultAssetUrl(rawSrc, vaultPath);

  return createElement(
    NodeViewWrapper,
    { as: "figure", className: "my-3" },
    createElement("img", {
      src: resolvedSrc,
      alt,
      title,
      draggable: false,
      className:
        "max-h-[540px] max-w-full rounded-[6px] border border-[var(--border-hairline)] object-contain",
    })
  );
}

const VaultImage = Image.extend({
  addNodeView() {
    return ReactNodeViewRenderer(VaultImageView);
  },
});

function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return file.arrayBuffer().then((buf) => new Uint8Array(buf));
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error("Could not read file bytes"));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsArrayBuffer(file);
  });
}

function extractImageFiles(
  data: DataTransfer | null | undefined
): File[] {
  if (!data) return [];
  const fromFiles = data.files
    ? Array.from(data.files).filter((file) => file.type.startsWith("image/"))
    : [];
  if (fromFiles.length > 0) return fromFiles;
  if (!data.items) return [];
  const fromItems: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) fromItems.push(file);
    }
  }
  return fromItems;
}

export interface RichBodyEditorHandle {
  cancelPendingBodyFlush: () => void;
  getPendingBody: () => string | null;
}

export interface RichBodyEditorProps {
  initialBody: string;
  bodyItemKey?: string;
  onBodyChange: (md: string) => void;
  allowCalendarBlocks?: boolean;
  placeholder?: string;
}

export interface NotionEditorProps {
  note?: NoteDocument;
  bodyOnly?: boolean;
  initialBody?: string;
  bodyItemKey?: string;
  onBodyChange?: (md: string) => void;
  allowCalendarBlocks?: boolean;
  bodyEditorRef?: Ref<RichBodyEditorHandle>;
  onOpenTrash?: () => void;
}

/**
 * Decoupled TipTap body editor for embedded surfaces such as
 * `CalendarItemSidePeek` (`X-FLOWNOTES-BODY-MD`). Never touches
 * `workspaceStore.activeNote`, `saveActiveNote`, `PageHeader`, or
 * `BacklinksPanel`. Keeps `[[WikiLinks]]` active and debounces
 * `onBodyChange(markdown)` at 400ms with itemKey + vaultEpoch flush hygiene.
 */
export const RichBodyEditor = forwardRef<
  RichBodyEditorHandle,
  RichBodyEditorProps
>(function RichBodyEditor(
  {
    initialBody,
    bodyItemKey = "__default__",
    onBodyChange,
    allowCalendarBlocks = false,
    placeholder = ES.editor.placeholder,
  },
  ref
) {
  const vaultEpoch = useWorkspaceStore((s) => s.vaultEpoch);
  const [slashState, setSlashState] = useState<SlashMenuState | null>(null);
  const [wikiLinkState, setWikiLinkState] =
    useState<WikiLinkMenuState | null>(null);

  const slashMenuRef = useRef<SlashMenuHandle | null>(null);
  const wikiLinkMenuRef = useRef<WikiLinkMenuHandle | null>(null);
  const isCreatingWikiLinkRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const activeItemKeyRef = useRef(bodyItemKey);
  const lastVaultEpochRef = useRef(vaultEpoch);
  const lastSerializedBodyRef = useRef(initialBody);
  const onBodyChangeRef = useRef(onBodyChange);
  const pendingBodyRef = useRef<string | null>(null);
  const pendingMetaRef = useRef<{
    itemKey: string;
    vaultEpoch: number;
    callback: (md: string) => void;
  } | null>(null);
  const uploadImagesRef = useRef<
    (files: File[], insertPos?: number) => Promise<void>
  >(async () => {});

  onBodyChangeRef.current = onBodyChange;

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const cancelPendingBodyFlush = useCallback(() => {
    clearSaveTimer();
    pendingBodyRef.current = null;
    pendingMetaRef.current = null;
  }, [clearSaveTimer]);

  useImperativeHandle(
    ref,
    () => ({
      cancelPendingBodyFlush,
      getPendingBody: () => pendingBodyRef.current,
    }),
    [cancelPendingBodyFlush]
  );

  const flushPendingBody = useCallback(() => {
    const hasTimer = saveTimerRef.current !== null;
    const body = pendingBodyRef.current;
    const meta = pendingMetaRef.current;
    clearSaveTimer();
    pendingBodyRef.current = null;
    pendingMetaRef.current = null;

    if (!hasTimer && body === null) return;
    if (body === null || !meta) return;
    if (
      meta.itemKey !== activeItemKeyRef.current ||
      meta.vaultEpoch !== useWorkspaceStore.getState().vaultEpoch
    ) {
      return;
    }
    meta.callback(body);
  }, [clearSaveTimer]);

  const scheduleBodyEmit = useCallback(
    (md: string, itemKey: string, expectedVaultEpoch: number) => {
      clearSaveTimer();
      pendingBodyRef.current = md;
      pendingMetaRef.current = {
        itemKey,
        vaultEpoch: expectedVaultEpoch,
        callback: onBodyChangeRef.current,
      };
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const pendingBody = pendingBodyRef.current;
        const pendingMeta = pendingMetaRef.current;
        pendingBodyRef.current = null;
        pendingMetaRef.current = null;
        if (pendingBody === null || !pendingMeta) return;
        if (
          pendingMeta.itemKey !== activeItemKeyRef.current ||
          pendingMeta.vaultEpoch !== useWorkspaceStore.getState().vaultEpoch
        ) {
          return;
        }
        pendingMeta.callback(pendingBody);
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [clearSaveTimer]
  );

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        codeBlock: false,
        link: false,
        underline: false,
      }),
      CodeBlockLowlight.configure({ lowlight }),
      TaskList,
      CalendarTaskItem.configure({
        nested: true,
        allowCalendarBlocks,
      }),
      CalendarEventEmbedNode,
      ToggleNode,
      CalloutNode,
      VaultImage.configure({ inline: false, allowBase64: false }),
      WikiLinkNode,
      Placeholder.configure({ placeholder }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true }),
      createSlashCommandExtension({
        onStateChange: setSlashState,
        getKeyDownHandler: () => (event) =>
          slashMenuRef.current?.onKeyDown(event) ?? false,
        allowCalendarBlocks,
      }),
      createWikiLinkSuggestionExtension({
        onStateChange: setWikiLinkState,
        getKeyDownHandler: () => (event) =>
          wikiLinkMenuRef.current?.onKeyDown(event) ?? false,
      }),
    ],
    [placeholder, allowCalendarBlocks]
  );

  const initialDoc = useMemo(
    () => markdownToTipTapDoc(initialBody),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const editor = useEditor({
    extensions,
    content: initialDoc,
    editorProps: {
      attributes: {
        class: "flownotes-prose",
      },
      transformPastedHTML: stripCalendarAttrsFromHtml,
      transformPastedText: stripCalendarTaskMarkers,
      transformPasted: (slice, view) =>
        stripCalendarAttrsFromSlice(slice, view.state.schema),
      handlePaste(_view, event) {
        const files = extractImageFiles(event.clipboardData);
        if (files.length === 0) return false;
        event.preventDefault();
        void uploadImagesRef.current(files);
        return true;
      },
      handleDrop(view, event, _slice, moved) {
        if (moved) return false;
        const files = extractImageFiles(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        void uploadImagesRef.current(files, coords?.pos);
        return true;
      },
    },
    onUpdate({ editor: currentEditor }) {
      const targetKey = activeItemKeyRef.current;
      const md = tipTapDocToMarkdown(currentEditor.getJSON());
      lastSerializedBodyRef.current = md;
      scheduleBodyEmit(md, targetKey, useWorkspaceStore.getState().vaultEpoch);
    },
  });

  useEffect(() => {
    uploadImagesRef.current = async (files: File[], insertPos?: number) => {
      if (!editor || files.length === 0) return;
      const targetKey = activeItemKeyRef.current;
      for (const file of files) {
        try {
          const bytes = await readFileBytes(file);
          const relPath = await api.saveAsset(file.name || "imagen.png", bytes);
          if (activeItemKeyRef.current !== targetKey || editor.isDestroyed) {
            return;
          }
          const imageNode = {
            type: "image",
            attrs: {
              src: relPath,
              alt: file.name || ES.editor.imageAltDefault,
            },
          };
          if (typeof insertPos === "number") {
            editor.chain().focus().insertContentAt(insertPos, imageNode).run();
          } else {
            editor.chain().focus().setImage(imageNode.attrs).run();
          }
        } catch {
          useWorkspaceStore
            .getState()
            .addToast(ES.editor.imageUploadError, "error");
        }
      }
    };
  }, [editor]);

  useEffect(() => {
    if (lastVaultEpochRef.current !== vaultEpoch) {
      lastVaultEpochRef.current = vaultEpoch;
      clearSaveTimer();
      pendingBodyRef.current = null;
      pendingMetaRef.current = null;
    }
  }, [vaultEpoch, clearSaveTimer]);

  useEffect(() => {
    if (!editor) return;

    const itemChanged = activeItemKeyRef.current !== bodyItemKey;
    if (itemChanged) {
      flushPendingBody();
      activeItemKeyRef.current = bodyItemKey;
      lastSerializedBodyRef.current = initialBody;
      exitSuggestion(editor.view, SLASH_PLUGIN_KEY);
      exitSuggestion(editor.view, WIKI_LINK_PLUGIN_KEY);
      setSlashState(null);
      setWikiLinkState(null);
      editor.commands.setContent(markdownToTipTapDoc(initialBody), {
        emitUpdate: false,
      });
      return;
    }

    if (
      saveTimerRef.current === null &&
      pendingBodyRef.current === null &&
      initialBody !== lastSerializedBodyRef.current
    ) {
      lastSerializedBodyRef.current = initialBody;
      editor.commands.setContent(markdownToTipTapDoc(initialBody), {
        emitUpdate: false,
      });
    }
  }, [editor, bodyItemKey, initialBody, flushPendingBody]);

  useEffect(() => {
    return () => {
      flushPendingBody();
    };
  }, [flushPendingBody]);

  const handlePickImage = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (files.length > 0) {
      void uploadImagesRef.current(files);
    }
  };

  const handleSlashSelect = useCallback(
    (item: SlashCommandItem) => {
      if (!slashState) return;
      const { editor: targetEditor, range } = slashState;
      setSlashState(null);
      item.action(targetEditor, range, { onPickImage: handlePickImage });
    },
    [slashState, handlePickImage]
  );

  const handleDismissSlash = useCallback(() => {
    if (editor) {
      exitSuggestion(editor.view, SLASH_PLUGIN_KEY);
    }
    setSlashState(null);
  }, [editor]);

  const handleWikiLinkSelect = useCallback(
    async (item: WikiLinkSuggestionItem) => {
      if (!wikiLinkState) return;
      const { editor: targetEditor, range } = wikiLinkState;
      const sourceKey = activeItemKeyRef.current;

      if (item.kind === "note") {
        setWikiLinkState(null);
        exitSuggestion(targetEditor.view, WIKI_LINK_PLUGIN_KEY);
        insertWikiLinkAtRange(targetEditor, range, {
          target: item.target,
          alias: item.alias,
        });
        return;
      }

      if (isCreatingWikiLinkRef.current) return;
      const parsed = parseWikiLinkCreateTarget(item.query);
      setWikiLinkState(null);
      exitSuggestion(targetEditor.view, WIKI_LINK_PLUGIN_KEY);
      if (!parsed) return;

      isCreatingWikiLinkRef.current = true;
      const initialTarget =
        parsed.folderSegments.length > 0
          ? `${parsed.folderSegments.join("/")}/${parsed.leafTitle}`
          : parsed.leafTitle;
      insertWikiLinkAtRange(targetEditor, range, {
        target: initialTarget,
        alias: null,
      });

      try {
        const parentRel = await ensureFolderPath(parsed.folderSegments);
        const created = await api.createNote(parentRel, parsed.leafTitle);
        if (
          targetEditor.isDestroyed ||
          activeItemKeyRef.current !== sourceKey
        ) {
          return;
        }
        const treeNotes = flattenTreeNotes(useWorkspaceStore.getState().tree);
        const counts = countBareStems([
          ...treeNotes,
          { relPath: created.meta.relPath },
        ]);
        const attrs = buildWikiLinkAttrs(
          { relPath: created.meta.relPath, title: created.meta.title },
          counts
        );

        if (attrs.target !== initialTarget || attrs.alias !== null) {
          let matchPos: number | null = null;
          let bestDist = Number.POSITIVE_INFINITY;
          targetEditor.state.doc.descendants((docNode, pos) => {
            if (
              docNode.type.name === "wikiLink" &&
              docNode.attrs.target === initialTarget &&
              (docNode.attrs.alias ?? null) === null
            ) {
              const dist = Math.abs(pos - range.from);
              if (dist < bestDist) {
                bestDist = dist;
                matchPos = pos;
              }
            }
            return true;
          });
          if (matchPos !== null) {
            const tr = targetEditor.state.tr.setNodeMarkup(
              matchPos,
              undefined,
              attrs
            );
            targetEditor.view.dispatch(tr);
          }
        }

        void useWorkspaceStore.getState().refreshTree();
        void useWorkspaceStore.getState().refreshRecents();
      } catch {
        useWorkspaceStore.getState().addToast(ES.errors.generic, "error");
      } finally {
        isCreatingWikiLinkRef.current = false;
      }
    },
    [wikiLinkState]
  );

  const handleDismissWikiLink = useCallback(() => {
    if (editor) {
      exitSuggestion(editor.view, WIKI_LINK_PLUGIN_KEY);
    }
    setWikiLinkState(null);
  }, [editor]);

  return (
    <div
      data-body-only-editor=""
      className="relative min-h-[120px] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[14px]"
    >
      <EditorContent editor={editor} />

      <EditorBubbleMenu
        editor={editor}
        slashMenuOpen={slashState !== null || wikiLinkState !== null}
      />

      <SlashMenu
        ref={slashMenuRef}
        state={slashState}
        onSelect={handleSlashSelect}
        onDismiss={handleDismissSlash}
      />

      <WikiLinkSuggestion
        ref={wikiLinkMenuRef}
        state={wikiLinkState}
        onSelect={(item) => void handleWikiLinkSelect(item)}
        onDismiss={handleDismissWikiLink}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileInputChange}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
      />
    </div>
  );
});

export function NotionEditor(props: NotionEditorProps) {
  if (props.bodyOnly) {
    return (
      <RichBodyEditor
        ref={props.bodyEditorRef}
        initialBody={props.initialBody ?? ""}
        bodyItemKey={props.bodyItemKey}
        onBodyChange={props.onBodyChange ?? (() => {})}
        allowCalendarBlocks={props.allowCalendarBlocks ?? false}
      />
    );
  }
  if (!props.note) {
    return null;
  }
  return (
    <FullNotionEditor
      note={props.note}
      allowCalendarBlocks={props.allowCalendarBlocks ?? true}
      onOpenTrash={props.onOpenTrash}
    />
  );
}

function FullNotionEditor({
  note,
  allowCalendarBlocks = true,
  onOpenTrash,
}: {
  note: NoteDocument;
  allowCalendarBlocks?: boolean;
  onOpenTrash?: () => void;
}) {
  const vaultEpoch = useWorkspaceStore((s) => s.vaultEpoch);
  const externalConflict = useWorkspaceStore((s) => s.externalConflict);
  const isSaving = useWorkspaceStore((s) => s.isSaving);
  const isDirty = useWorkspaceStore((s) => s.isDirty);
  const updateActiveNoteDraft = useWorkspaceStore((s) => s.updateActiveNoteDraft);
  const saveActiveNote = useWorkspaceStore((s) => s.saveActiveNote);
  const reloadActiveNoteFromDisk = useWorkspaceStore(
    (s) => s.reloadActiveNoteFromDisk
  );
  const keepLocalChanges = useWorkspaceStore((s) => s.keepLocalChanges);

  const [slashState, setSlashState] = useState<SlashMenuState | null>(null);
  const [wikiLinkState, setWikiLinkState] =
    useState<WikiLinkMenuState | null>(null);
  const [scheduleRequest, setScheduleRequest] = useState<{
    taskPos: number;
    initialTitle: string;
    anchorRect: DOMRect | null;
  } | null>(null);
  const [eventEmbedRequest, setEventEmbedRequest] = useState<{
    insertPos: number;
    anchorRect: DOMRect | null;
  } | null>(null);

  const slashMenuRef = useRef<SlashMenuHandle | null>(null);
  const wikiLinkMenuRef = useRef<WikiLinkMenuHandle | null>(null);
  const requestScheduleRef = useRef<(request: ScheduleTaskRequest) => void>(
    () => {}
  );
  const onOpenTrashRef = useRef(onOpenTrash);
  const hydrateSeqRef = useRef(0);
  const isCreatingWikiLinkRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const activeNoteIdRef = useRef(note.meta.id);
  const lastVaultEpochRef = useRef(vaultEpoch);
  const lastSerializedBodyRef = useRef(note.body);
  const pendingSnapshotRef = useRef<NoteDocument | null>(null);
  const pendingSnapshotMetaRef = useRef<{
    noteId: string;
    vaultEpoch: number;
  } | null>(null);
  const outgoingConflictRef = useRef(externalConflict);
  const uploadImagesRef = useRef<
    (files: File[], insertPos?: number) => Promise<void>
  >(async () => {});

  onOpenTrashRef.current = onOpenTrash;
  requestScheduleRef.current = (request) => {
    setScheduleRequest({
      taskPos: request.pos,
      initialTitle: request.text,
      anchorRect: request.anchorRect,
    });
  };

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const flushPendingSave = useCallback(() => {
    if (saveTimerRef.current === null && pendingSnapshotRef.current === null) {
      return;
    }
    const hadTimer = saveTimerRef.current !== null;
    clearSaveTimer();
    const snapshot = pendingSnapshotRef.current;
    const pendingMeta = pendingSnapshotMetaRef.current;
    const state = useWorkspaceStore.getState();
    if (
      !snapshot ||
      !pendingMeta ||
      pendingMeta.noteId !== snapshot.meta.id ||
      pendingMeta.vaultEpoch !== state.vaultEpoch ||
      state.isFlushSuppressed(snapshot.meta.id) ||
      (!hadTimer && !state.isDirty)
    ) {
      pendingSnapshotRef.current = null;
      pendingSnapshotMetaRef.current = null;
      return;
    }
    const isCurrentActive = state.activeNote?.meta.id === snapshot.meta.id;
    if (isCurrentActive ? state.externalConflict : outgoingConflictRef.current) {
      return;
    }
    pendingSnapshotRef.current = null;
    pendingSnapshotMetaRef.current = null;
    void saveActiveNote({
      snapshot,
      expectedVaultEpoch: pendingMeta.vaultEpoch,
    }).then((savedMeta) => {
      if (savedMeta) {
        useTabsStore
          .getState()
          .updateTabForNoteRename(
            savedMeta.id,
            savedMeta.title,
            savedMeta.relPath
          );
      }
    });
  }, [clearSaveTimer, saveActiveNote]);

  const scheduleAutosave = useCallback(
    (noteId: string, expectedVaultEpoch: number) => {
      clearSaveTimer();
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const state = useWorkspaceStore.getState();
        if (
          state.vaultEpoch !== expectedVaultEpoch ||
          state.isFlushSuppressed(noteId)
        ) {
          pendingSnapshotRef.current = null;
          pendingSnapshotMetaRef.current = null;
          return;
        }
        if (!state.activeNote || state.activeNote.meta.id !== noteId) return;
        if (state.externalConflict) return;
        const pendingMeta = pendingSnapshotMetaRef.current;
        if (
          pendingMeta &&
          (pendingMeta.noteId !== noteId ||
            pendingMeta.vaultEpoch !== state.vaultEpoch)
        ) {
          pendingSnapshotRef.current = null;
          pendingSnapshotMetaRef.current = null;
          return;
        }
        const snapshot = pendingSnapshotRef.current ?? state.activeNote;
        pendingSnapshotRef.current = null;
        pendingSnapshotMetaRef.current = null;
        void saveActiveNote({ snapshot, expectedVaultEpoch }).then(
          (savedMeta) => {
            if (savedMeta) {
              useTabsStore
                .getState()
                .updateTabForNoteRename(
                  savedMeta.id,
                  savedMeta.title,
                  savedMeta.relPath
                );
            }
          }
        );
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [clearSaveTimer, saveActiveNote]
  );

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        codeBlock: false,
        link: false,
        underline: false,
      }),
      CodeBlockLowlight.configure({ lowlight }),
      TaskList,
      CalendarTaskItem.configure({
        nested: true,
        allowCalendarBlocks,
        onRequestSchedule: (req) => requestScheduleRef.current(req),
      }),
      CalendarEventEmbedNode.configure({
        onOpenTrash: () => onOpenTrashRef.current?.(),
      }),
      ToggleNode,
      CalloutNode,
      VaultImage.configure({ inline: false, allowBase64: false }),
      WikiLinkNode,
      Placeholder.configure({ placeholder: ES.editor.placeholder }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true }),
      createSlashCommandExtension({
        onStateChange: setSlashState,
        getKeyDownHandler: () => (event) =>
          slashMenuRef.current?.onKeyDown(event) ?? false,
        allowCalendarBlocks,
      }),
      createWikiLinkSuggestionExtension({
        onStateChange: setWikiLinkState,
        getKeyDownHandler: () => (event) =>
          wikiLinkMenuRef.current?.onKeyDown(event) ?? false,
      }),
    ],
    [allowCalendarBlocks]
  );

  const initialDoc = useMemo(
    () => markdownToTipTapDoc(note.body),
    // Only compute initial document once on mount; subsequent switches use setContent
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const editor = useEditor({
    extensions,
    content: initialDoc,
    editorProps: {
      attributes: {
        class: "flownotes-prose",
      },
      transformPastedHTML: stripCalendarAttrsFromHtml,
      transformPastedText: stripCalendarTaskMarkers,
      transformPasted: (slice, view) =>
        stripCalendarAttrsFromSlice(slice, view.state.schema),
      handlePaste(_view, event) {
        const files = extractImageFiles(event.clipboardData);
        if (files.length === 0) return false;
        event.preventDefault();
        void uploadImagesRef.current(files);
        return true;
      },
      handleDrop(view, event, _slice, moved) {
        if (moved) return false;
        const files = extractImageFiles(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        void uploadImagesRef.current(files, coords?.pos);
        return true;
      },
    },
    onUpdate({ editor: currentEditor, transaction }) {
      const targetNoteId = activeNoteIdRef.current;
      const md = tipTapDocToMarkdown(currentEditor.getJSON());
      lastSerializedBodyRef.current = md;
      if (transaction.getMeta(CALENDAR_SYNC_META)) {
        const latestState = useWorkspaceStore.getState();
        if (saveTimerRef.current !== null || latestState.isDirty) {
          updateActiveNoteDraft({ body: md });
          const latest = useWorkspaceStore.getState().activeNote;
          if (latest && latest.meta.id === targetNoteId) {
            pendingSnapshotRef.current = {
              ...latest,
              meta: { ...latest.meta },
              body: md,
            };
            pendingSnapshotMetaRef.current = {
              noteId: targetNoteId,
              vaultEpoch: latestState.vaultEpoch,
            };
          }
        } else {
          useWorkspaceStore.setState((s) =>
            s.activeNote && s.activeNote.meta.id === targetNoteId
              ? { activeNote: { ...s.activeNote, body: md } }
              : {}
          );
        }
        return;
      }
      updateActiveNoteDraft({ body: md });
      const latestState = useWorkspaceStore.getState();
      const latest = latestState.activeNote;
      if (latest && latest.meta.id === targetNoteId) {
        pendingSnapshotRef.current = {
          ...latest,
          meta: { ...latest.meta },
          body: md,
        };
        pendingSnapshotMetaRef.current = {
          noteId: targetNoteId,
          vaultEpoch: latestState.vaultEpoch,
        };
      }
      scheduleAutosave(targetNoteId, latestState.vaultEpoch);
    },
  });

  useEffect(() => {
    uploadImagesRef.current = async (files: File[], insertPos?: number) => {
      if (!editor || files.length === 0) return;
      const targetNoteId = activeNoteIdRef.current;

      for (const file of files) {
        try {
          const bytes = await readFileBytes(file);
          const relPath = await api.saveAsset(file.name || "imagen.png", bytes);
          if (activeNoteIdRef.current !== targetNoteId) return;

          const imageNode = {
            type: "image",
            attrs: {
              src: relPath,
              alt: file.name || ES.editor.imageAltDefault,
            },
          };

          if (typeof insertPos === "number") {
            editor.chain().focus().insertContentAt(insertPos, imageNode).run();
          } else {
            editor.chain().focus().setImage(imageNode.attrs).run();
          }
        } catch {
          useWorkspaceStore
            .getState()
            .addToast(ES.editor.imageUploadError, "error");
        }
      }
    };
  }, [editor]);

  // Drop pending snapshots/timers immediately whenever Vault epoch changes (switch or restore)
  useEffect(() => {
    if (lastVaultEpochRef.current !== vaultEpoch) {
      lastVaultEpochRef.current = vaultEpoch;
      clearSaveTimer();
      pendingSnapshotRef.current = null;
      pendingSnapshotMetaRef.current = null;
    }
  }, [vaultEpoch, clearSaveTimer]);

  // Keep editor synced when switching notes or when reloading cleanly from disk/history
  useEffect(() => {
    if (!editor) return;

    const noteChanged = activeNoteIdRef.current !== note.meta.id;
    if (noteChanged) {
      if (saveTimerRef.current !== null) {
        flushPendingSave();
      }
      clearSaveTimer();
      pendingSnapshotRef.current = null;
      pendingSnapshotMetaRef.current = null;
      activeNoteIdRef.current = note.meta.id;
      outgoingConflictRef.current = externalConflict;
      lastSerializedBodyRef.current = note.body;
      exitSuggestion(editor.view, SLASH_PLUGIN_KEY);
      exitSuggestion(editor.view, WIKI_LINK_PLUGIN_KEY);
      setSlashState(null);
      setWikiLinkState(null);
      setScheduleRequest(null);
      setEventEmbedRequest(null);
      editor.commands.setContent(markdownToTipTapDoc(note.body), {
        emitUpdate: false,
      });
      return;
    }

    outgoingConflictRef.current = externalConflict;

    // Never overwrite unsaved edits while externalConflict is active (Review Focus #4b)
    if (externalConflict) {
      return;
    }

    if (
      !useWorkspaceStore.getState().isDirty &&
      note.body !== lastSerializedBodyRef.current
    ) {
      clearSaveTimer();
      pendingSnapshotRef.current = null;
      pendingSnapshotMetaRef.current = null;
      lastSerializedBodyRef.current = note.body;
      editor.commands.setContent(markdownToTipTapDoc(note.body), {
        emitUpdate: false,
      });
    }
  }, [
    editor,
    note.meta.id,
    note.body,
    externalConflict,
    clearSaveTimer,
    flushPendingSave,
  ]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        flushPendingSave();
      }
    };
  }, [flushPendingSave]);

  // Hydrate calendar items cache for fn-cal / fn-event markers in the active note
  useEffect(() => {
    if (typeof api.getNoteCalendarItems !== "function") return;
    let cancelled = false;

    const hydrate = () => {
      const seq = ++hydrateSeqRef.current;
      const targetId = note.meta.id;
      api
        .getNoteCalendarItems(targetId)
        .then((links) => {
          if (cancelled || seq !== hydrateSeqRef.current) return;
          const items = [...links.tasks, ...links.events, ...links.linked];
          if (items.length > 0) {
            useCalendarStore.getState().primeItemsCache(items);
          }
        })
        .catch(() => {
          // Non-fatal: chips fall back cleanly when lookup fails
        });
    };

    hydrate();

    let unlisten: (() => void) | undefined;
    if (typeof api.onCalendarChanged === "function") {
      api
        .onCalendarChanged(() => {
          if (!cancelled) hydrate();
        })
        .then((fn) => {
          if (cancelled) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {
          // Running outside Tauri runtime
        });
    }

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [note.meta.id, vaultEpoch]);

  // Surgical ProseMirror sync from calendar://note-task-synced and save_note calendarSyncPatches
  useEffect(() => {
    if (!editor) return;

    const applyMatchingPatches = (patches: NoteTaskSyncPatch[]) => {
      if (editor.isDestroyed) return;
      const currentNoteId = activeNoteIdRef.current;
      for (const patch of patches) {
        if (patch.noteId === currentNoteId) {
          if (patch.noteContentHash) {
            useWorkspaceStore
              .getState()
              .applyInternalContentHash(patch.noteId, patch.noteContentHash);
          }
          applyNoteTaskSyncPatch(editor, patch);
        }
      }
    };

    const unsubscribeStore = useWorkspaceStore
      .getState()
      .onCalendarSyncPatches(applyMatchingPatches);

    let unlistenEvent: (() => void) | undefined;
    let cancelled = false;
    if (typeof api.onNoteTaskSynced === "function") {
      api
        .onNoteTaskSynced((patch) => {
          if (!cancelled) {
            applyMatchingPatches([patch]);
          }
        })
        .then((fn) => {
          if (cancelled) {
            fn();
          } else {
            unlistenEvent = fn;
          }
        })
        .catch(() => {
          // Running outside Tauri runtime
        });
    }

    return () => {
      cancelled = true;
      unsubscribeStore();
      unlistenEvent?.();
    };
  }, [editor]);

  const handleScheduleTaskFromSlash = useCallback(
    (targetEditor: Editor, range: { from: number; to: number }) => {
      const $from = targetEditor.state.doc.resolve(range.from);
      let alreadyInTask = false;
      for (let depth = $from.depth; depth > 0; depth -= 1) {
        if ($from.node(depth).type.name === "taskItem") {
          alreadyInTask = true;
          break;
        }
      }
      if (alreadyInTask) {
        targetEditor.chain().focus().deleteRange(range).run();
      } else {
        targetEditor.chain().focus().deleteRange(range).toggleTaskList().run();
      }

      const nextSel = targetEditor.state.selection.$from;
      let taskPos: number | null = null;
      let initialTitle = "";
      for (let depth = nextSel.depth; depth > 0; depth -= 1) {
        if (nextSel.node(depth).type.name === "taskItem") {
          taskPos = nextSel.before(depth);
          initialTitle = nextSel.node(depth).textContent.trim();
          break;
        }
      }
      if (taskPos !== null) {
        setScheduleRequest({
          taskPos,
          initialTitle,
          anchorRect: coordsToAnchorRect(targetEditor.view, taskPos),
        });
      }
    },
    []
  );

  const handleInsertEventFromSlash = useCallback(
    (targetEditor: Editor, range: { from: number; to: number }) => {
      targetEditor.chain().focus().deleteRange(range).run();
      const insertPos = targetEditor.state.selection.from;
      setEventEmbedRequest({
        insertPos,
        anchorRect: coordsToAnchorRect(targetEditor.view, insertPos),
      });
    },
    []
  );

  const handleTaskScheduled = useCallback(
    (created: CalendarItemDetail) => {
      if (!editor || editor.isDestroyed || !scheduleRequest) return;
      const { doc, schema } = editor.state;
      let targetPos: number | null = null;
      let targetNode: PMNode | null = null;

      if (scheduleRequest.taskPos <= doc.content.size) {
        const direct = doc.nodeAt(scheduleRequest.taskPos);
        if (direct && direct.type.name === "taskItem") {
          targetPos = scheduleRequest.taskPos;
          targetNode = direct;
        }
      }
      if (targetPos === null || !targetNode) {
        let bestDist = Number.POSITIVE_INFINITY;
        doc.descendants((node, pos) => {
          if (node.type.name === "taskItem" && !node.attrs.calUid) {
            const dist = Math.abs(pos - scheduleRequest.taskPos);
            if (dist < bestDist) {
              bestDist = dist;
              targetPos = pos;
              targetNode = node;
            }
          }
          return true;
        });
      }
      if (targetPos === null || !targetNode) return;

      const matchedNode = targetNode as PMNode;
      const matchedPos = targetPos as number;
      const tr = editor.state.tr.setNodeMarkup(matchedPos, undefined, {
        ...matchedNode.attrs,
        calUid: created.uid,
      });

      const firstChild = matchedNode.firstChild;
      const normalizedSummary = created.summary.trim();
      const currentText = firstChild ? firstChild.textContent.trim() : "";
      if (
        firstChild?.type.name === "paragraph" &&
        normalizedSummary.length > 0 &&
        (currentText.length === 0 ||
          normalizedSummary !== scheduleRequest.initialTitle.trim())
      ) {
        const paraContentFrom = matchedPos + 2;
        const paraContentTo = paraContentFrom + firstChild.content.size;
        tr.replaceWith(
          paraContentFrom,
          paraContentTo,
          schema.text(normalizedSummary)
        );
      }

      editor.view.dispatch(tr);
    },
    [editor, scheduleRequest]
  );

  const handleEventEmbedSelected = useCallback(
    (uid: string) => {
      if (!editor || editor.isDestroyed || !eventEmbedRequest) return;
      const insertPos = Math.max(
        0,
        Math.min(eventEmbedRequest.insertPos, editor.state.doc.content.size)
      );
      editor
        .chain()
        .focus()
        .insertContentAt(insertPos, {
          type: "calendarEventEmbed",
          attrs: { uid },
        })
        .run();
    },
    [editor, eventEmbedRequest]
  );

  const handlePickImage = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (files.length > 0) {
      void uploadImagesRef.current(files);
    }
  };

  const handleSlashSelect = useCallback(
    (item: SlashCommandItem) => {
      if (!slashState) return;
      const { editor: targetEditor, range } = slashState;
      setSlashState(null);
      item.action(targetEditor, range, {
        onPickImage: handlePickImage,
        onScheduleTask: handleScheduleTaskFromSlash,
        onInsertEvent: handleInsertEventFromSlash,
      });
    },
    [
      slashState,
      handlePickImage,
      handleScheduleTaskFromSlash,
      handleInsertEventFromSlash,
    ]
  );

  const handleDismissSlash = useCallback(() => {
    if (editor) {
      exitSuggestion(editor.view, SLASH_PLUGIN_KEY);
    }
    setSlashState(null);
  }, [editor]);

  const handleWikiLinkSelect = useCallback(
    async (item: WikiLinkSuggestionItem) => {
      if (!wikiLinkState) return;
      const { editor: targetEditor, range } = wikiLinkState;
      const sourceNoteId = activeNoteIdRef.current;

      if (item.kind === "note") {
        setWikiLinkState(null);
        exitSuggestion(targetEditor.view, WIKI_LINK_PLUGIN_KEY);
        insertWikiLinkAtRange(targetEditor, range, {
          target: item.target,
          alias: item.alias,
        });
        return;
      }

      if (isCreatingWikiLinkRef.current) return;
      const parsed = parseWikiLinkCreateTarget(item.query);
      setWikiLinkState(null);
      exitSuggestion(targetEditor.view, WIKI_LINK_PLUGIN_KEY);
      if (!parsed) return;

      isCreatingWikiLinkRef.current = true;
      const initialTarget =
        parsed.folderSegments.length > 0
          ? `${parsed.folderSegments.join("/")}/${parsed.leafTitle}`
          : parsed.leafTitle;
      insertWikiLinkAtRange(targetEditor, range, {
        target: initialTarget,
        alias: null,
      });

      try {
        const parentRel = await ensureFolderPath(parsed.folderSegments);
        const created = await api.createNote(parentRel, parsed.leafTitle);
        if (
          targetEditor.isDestroyed ||
          activeNoteIdRef.current !== sourceNoteId
        ) {
          return;
        }
        const treeNotes = flattenTreeNotes(useWorkspaceStore.getState().tree);
        const counts = countBareStems([
          ...treeNotes,
          { relPath: created.meta.relPath },
        ]);
        const attrs = buildWikiLinkAttrs(
          { relPath: created.meta.relPath, title: created.meta.title },
          counts
        );

        if (attrs.target !== initialTarget || attrs.alias !== null) {
          let matchPos: number | null = null;
          let bestDist = Number.POSITIVE_INFINITY;
          targetEditor.state.doc.descendants((docNode, pos) => {
            if (
              docNode.type.name === "wikiLink" &&
              docNode.attrs.target === initialTarget &&
              (docNode.attrs.alias ?? null) === null
            ) {
              const dist = Math.abs(pos - range.from);
              if (dist < bestDist) {
                bestDist = dist;
                matchPos = pos;
              }
            }
            return true;
          });
          if (matchPos !== null) {
            const tr = targetEditor.state.tr.setNodeMarkup(
              matchPos,
              undefined,
              attrs
            );
            targetEditor.view.dispatch(tr);
          }
        }

        void useWorkspaceStore.getState().refreshTree();
        void useWorkspaceStore.getState().refreshRecents();
      } catch {
        useWorkspaceStore.getState().addToast(ES.errors.generic, "error");
      } finally {
        isCreatingWikiLinkRef.current = false;
      }
    },
    [wikiLinkState]
  );

  const handleDismissWikiLink = useCallback(() => {
    if (editor) {
      exitSuggestion(editor.view, WIKI_LINK_PLUGIN_KEY);
    }
    setWikiLinkState(null);
  }, [editor]);

  const handleFocusBody = useCallback(() => {
    editor?.commands.focus("start");
  }, [editor]);

  const frameClassName = `${
    note.meta.fullWidth ? "max-w-full px-12" : "max-w-[720px] px-12"
  } ${FONT_CLASS_MAP[note.meta.fontStyle]}`;

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-[var(--bg-canvas)]">
      {externalConflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--color-yellow-surface-bg)] px-6 py-2 text-[13px] text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--color-yellow-text)]" />
            <span>{ES.editor.externalConflict}</span>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void reloadActiveNoteFromDisk()}
              className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium hover:bg-[var(--bg-hover)]"
            >
              {ES.editor.reloadFromDisk}
            </button>
            <button
              type="button"
              onClick={keepLocalChanges}
              className="rounded-[5px] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {ES.editor.keepLocalChanges}
            </button>
          </div>
        </div>
      )}

      <PageHeader
        note={note}
        frameClassName={frameClassName}
        onFocusBody={handleFocusBody}
        pendingSnapshotRef={pendingSnapshotRef}
        pendingSnapshotMetaRef={pendingSnapshotMetaRef}
        onCancelBodyTimer={clearSaveTimer}
      />

      <div
        ref={editorContainerRef}
        data-editor-frame=""
        className={`relative mx-auto w-full flex-1 pt-2 pb-24 ${frameClassName}`}
      >
        <BlockHandle editor={editor} containerRef={editorContainerRef} />
        <EditorContent editor={editor} />

        <EditorBubbleMenu
          editor={editor}
          slashMenuOpen={slashState !== null || wikiLinkState !== null}
        />

        <SlashMenu
          ref={slashMenuRef}
          state={slashState}
          onSelect={handleSlashSelect}
          onDismiss={handleDismissSlash}
        />

        <WikiLinkSuggestion
          ref={wikiLinkMenuRef}
          state={wikiLinkState}
          onSelect={(item) => void handleWikiLinkSelect(item)}
          onDismiss={handleDismissWikiLink}
        />

        <ScheduleTaskPopover
          isOpen={scheduleRequest !== null}
          onClose={() => setScheduleRequest(null)}
          noteId={note.meta.id}
          initialTitle={scheduleRequest?.initialTitle ?? ""}
          anchorRect={scheduleRequest?.anchorRect ?? null}
          onScheduled={handleTaskScheduled}
        />

        <EventEmbedPopover
          isOpen={eventEmbedRequest !== null}
          onClose={() => setEventEmbedRequest(null)}
          noteId={note.meta.id}
          anchorRect={eventEmbedRequest?.anchorRect ?? null}
          onSelectEvent={handleEventEmbedSelected}
        />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleFileInputChange}
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />

        <div
          aria-live="polite"
          className="mt-8 text-right text-[11px] text-[var(--text-muted)]"
        >
          {isSaving ? ES.editor.saving : !isDirty ? ES.editor.saved : ""}
        </div>

        <BacklinksPanel
          noteId={note.meta.id}
          updatedAt={note.meta.updatedAt}
        />
      </div>
    </div>
  );
}
