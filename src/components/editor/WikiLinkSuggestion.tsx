import { Extension, type Editor, type JSONContent, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion, { exitSuggestion } from "@tiptap/suggestion";
import { FilePlus, FileText } from "lucide-react";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { ES } from "../../i18n/es";
import { folderBreadcrumb } from "../../lib/format";
import { api } from "../../lib/ipc";
import type { SearchHit } from "../../lib/types";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  buildWikiLinkAttrs,
  countBareStems,
  extractStems,
  flattenTreeNotes,
  normalizeVaultRelPath,
} from "./WikiLinkNode";

export type WikiLinkSuggestionItem =
  | {
      kind: "note";
      id: string;
      noteId: string;
      title: string;
      relPath: string;
      relStem: string;
      icon: string | null;
      folderLabel: string;
      target: string;
      alias: string | null;
    }
  | {
      kind: "create";
      id: "__create__";
      query: string;
    };

export interface WikiLinkMenuState {
  editor: Editor;
  range: Range;
  query: string;
  items: WikiLinkSuggestionItem[];
  coords: { top: number; left: number };
}

export interface WikiLinkMenuHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}

export const WIKI_LINK_PLUGIN_KEY = new PluginKey("wikiLinkSuggestion");

const WIKI_LINK_SUGGESTION_LIMIT = 15;

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function getSafeCoords(
  clientRect?: (() => DOMRect | null) | null
): { top: number; left: number } {
  try {
    const rect = clientRect?.();
    if (!rect) return { top: 0, left: 0 };
    const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 320));
    const left = Math.min(rect.left, Math.max(8, window.innerWidth - 320));
    return { top: Math.max(8, top), left: Math.max(8, left) };
  } catch {
    return { top: 0, left: 0 };
  }
}

async function queryWikiLinkItems(
  query: string
): Promise<WikiLinkSuggestionItem[]> {
  const state = useWorkspaceStore.getState();
  const treeNotes = flattenTreeNotes(state.tree);
  const trimmed = query.trim();
  const needle = normalizeSearch(trimmed);

  interface RawCandidate {
    noteId: string;
    title: string;
    relPath: string;
    icon: string | null;
  }

  const candidates: RawCandidate[] = [];
  const seenIds = new Set<string>();

  const pushCandidate = (c: RawCandidate) => {
    if (!c.noteId || seenIds.has(c.noteId)) return;
    seenIds.add(c.noteId);
    candidates.push(c);
  };

  if (needle.length === 0) {
    if (treeNotes.length > 0) {
      for (const note of treeNotes) {
        pushCandidate({
          noteId: note.id,
          title: note.title,
          relPath: note.relPath,
          icon: note.icon,
        });
        if (candidates.length >= WIKI_LINK_SUGGESTION_LIMIT) break;
      }
    } else {
      for (const recent of state.recents) {
        pushCandidate({
          noteId: recent.id,
          title: recent.title,
          relPath: recent.relPath,
          icon: recent.icon,
        });
        if (candidates.length >= WIKI_LINK_SUGGESTION_LIMIT) break;
      }
    }
  } else {
    let remoteHits: SearchHit[] = [];
    if (typeof api.searchVault === "function") {
      try {
        remoteHits = await api.searchVault(trimmed, WIKI_LINK_SUGGESTION_LIMIT);
      } catch {
        remoteHits = [];
      }
    }

    for (const hit of remoteHits) {
      pushCandidate({
        noteId: hit.noteId,
        title: hit.title,
        relPath: hit.relPath,
        icon: hit.icon,
      });
    }

    for (const note of treeNotes) {
      if (candidates.length >= WIKI_LINK_SUGGESTION_LIMIT) break;
      const matches =
        normalizeSearch(note.title).includes(needle) ||
        normalizeSearch(note.relStem).includes(needle) ||
        normalizeSearch(note.bareStem).includes(needle);
      if (matches) {
        pushCandidate({
          noteId: note.id,
          title: note.title,
          relPath: note.relPath,
          icon: note.icon,
        });
      }
    }
  }

  const allKnownPaths: Array<{ relPath: string }> = [
    ...treeNotes,
    ...candidates.map((c) => ({ relPath: c.relPath })),
  ];
  const bareStemCounts = countBareStems(allKnownPaths);

  const noteItems: WikiLinkSuggestionItem[] = candidates
    .slice(0, WIKI_LINK_SUGGESTION_LIMIT)
    .map((candidate) => {
      const { target, alias } = buildWikiLinkAttrs(candidate, bareStemCounts);
      const { relStem } = extractStems(candidate.relPath);
      return {
        kind: "note",
        id: candidate.noteId,
        noteId: candidate.noteId,
        title: candidate.title || ES.editor.untitled,
        relPath: normalizeVaultRelPath(candidate.relPath),
        relStem,
        icon: candidate.icon,
        folderLabel: folderBreadcrumb(candidate.relPath),
        target,
        alias,
      };
    });

  const lowerQuery = trimmed.toLowerCase();
  const hasExactMatch =
    trimmed.length > 0 &&
    noteItems.some(
      (item) =>
        item.kind === "note" &&
        (item.title.trim().toLowerCase() === lowerQuery ||
          item.target.toLowerCase() === lowerQuery ||
          item.relStem.toLowerCase() === lowerQuery)
    );

  if (trimmed.length > 0 && !hasExactMatch) {
    noteItems.push({
      kind: "create",
      id: "__create__",
      query: trimmed,
    });
  }

  return noteItems;
}

export function insertWikiLinkAtRange(
  editor: Editor,
  range: Range,
  attrs: { target: string; alias: string | null }
): void {
  const docSize = editor.state.doc.content.size;
  const safeFrom = Math.max(0, Math.min(range.from, docSize));
  const safeTo = Math.max(safeFrom, Math.min(range.to, docSize));
  const afterChar = editor.state.doc.textBetween(
    safeTo,
    Math.min(safeTo + 1, docSize),
    "",
    ""
  );
  const needsTrailingSpace = !/^\s$/.test(afterChar);
  const content: JSONContent[] = [
    { type: "wikiLink", attrs },
    ...(needsTrailingSpace ? [{ type: "text", text: " " }] : []),
  ];
  editor
    .chain()
    .focus()
    .insertContentAt({ from: safeFrom, to: safeTo }, content)
    .run();
}

export interface CreateWikiLinkExtensionOptions {
  onStateChange: (state: WikiLinkMenuState | null) => void;
  getKeyDownHandler: () => ((event: KeyboardEvent) => boolean) | null;
}

export function createWikiLinkSuggestionExtension(
  options: CreateWikiLinkExtensionOptions
) {
  return Extension.create({
    name: "wikiLinkSuggestion",

    addProseMirrorPlugins() {
      return [
        Suggestion<WikiLinkSuggestionItem>({
          editor: this.editor,
          pluginKey: WIKI_LINK_PLUGIN_KEY,
          char: "[[",
          allowSpaces: true,
          startOfLine: false,
          allowedPrefixes: null,
          items: ({ query }) => queryWikiLinkItems(query),
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from);
            if ($from.parent.type.name === "codeBlock") return false;
            const text = state.doc.textBetween(
              range.from,
              range.to,
              "",
              ""
            );
            return !text.includes("]]");
          },
          render: () => {
            return {
              onStart: (props) => {
                options.onStateChange({
                  editor: props.editor,
                  range: props.range,
                  query: props.query,
                  items: props.items,
                  coords: getSafeCoords(props.clientRect),
                });
              },
              onUpdate: (props) => {
                options.onStateChange({
                  editor: props.editor,
                  range: props.range,
                  query: props.query,
                  items: props.items,
                  coords: getSafeCoords(props.clientRect),
                });
              },
              onKeyDown: (props) => {
                if (props.event.key === "Escape") {
                  exitSuggestion(props.view, WIKI_LINK_PLUGIN_KEY);
                  options.onStateChange(null);
                  return true;
                }
                const handler = options.getKeyDownHandler();
                return handler ? handler(props.event) : false;
              },
              onExit: () => {
                options.onStateChange(null);
              },
            };
          },
        }),
      ];
    },
  });
}

export interface WikiLinkSuggestionProps {
  state: WikiLinkMenuState | null;
  onSelect: (item: WikiLinkSuggestionItem) => void;
  onDismiss: () => void;
}

export const WikiLinkSuggestion = forwardRef<
  WikiLinkMenuHandle,
  WikiLinkSuggestionProps
>(function WikiLinkSuggestion({ state, onSelect, onDismiss }, ref) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSelectedIndex(0);
  }, [state?.query, state?.items.length]);

  useEffect(() => {
    if (!state) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-wikilink-index="${selectedIndex}"]`
    );
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [selectedIndex, state]);

  useEffect(() => {
    if (!state) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as globalThis.Node | null;
      if (listRef.current && target && !listRef.current.contains(target)) {
        onDismiss();
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [state, onDismiss]);

  useImperativeHandle(
    ref,
    () => ({
      onKeyDown(event: KeyboardEvent) {
        if (!state) return false;
        const count = state.items.length;
        if (event.key === "ArrowDown") {
          event.preventDefault();
          if (count > 0) {
            setSelectedIndex((prev) => (prev + 1) % count);
          }
          return true;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          if (count > 0) {
            setSelectedIndex((prev) => (prev - 1 + count) % count);
          }
          return true;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          const target = state.items[selectedIndex];
          if (target) {
            onSelect(target);
          }
          return true;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          onDismiss();
          return true;
        }
        return false;
      },
    }),
    [state, selectedIndex, onSelect, onDismiss]
  );

  if (!state) return null;

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={ES.editor.wikiLink.menuLabel}
      style={{
        top: `${state.coords.top}px`,
        left: `${state.coords.left}px`,
        maxHeight: `${Math.min(300, Math.max(120, (typeof window !== "undefined" ? window.innerHeight : 768) - state.coords.top - 12))}px`,
      }}
      className="fixed z-50 max-h-[300px] w-[300px] overflow-y-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 shadow-xl"
    >
      {state.items.length === 0 ? (
        <div className="px-2.5 py-2 text-[12.5px] text-[var(--text-muted)]">
          {ES.editor.wikiLink.empty}
        </div>
      ) : (
        state.items.map((item, index) => {
          const isSelected = index === selectedIndex;
          if (item.kind === "create") {
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-wikilink-index={index}
                onMouseEnter={() => setSelectedIndex(index)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(item)}
                className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left transition-colors ${
                  isSelected
                    ? "bg-[var(--bg-hover)] text-[var(--accent-blue)]"
                    : "text-[var(--accent-blue)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FilePlus className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate text-[13px] font-medium">
                  {`${ES.editor.wikiLink.createPrefix} '${item.query}'`}
                </span>
              </button>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              data-wikilink-index={index}
              onMouseEnter={() => setSelectedIndex(index)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(item)}
              className={`flex w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left transition-colors ${
                isSelected
                  ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                  : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
                {item.icon ? (
                  <span className="text-[13px] leading-none">{item.icon}</span>
                ) : (
                  <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium leading-tight">
                  {item.title}
                </span>
                <span className="block truncate text-[11px] text-[var(--text-muted)]">
                  {item.folderLabel}
                </span>
              </span>
            </button>
          );
        })
      )}
    </div>
  );
});
