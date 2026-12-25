import type { Editor } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  CheckSquare,
  ChevronRight,
  Code,
  Copy,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Lightbulb,
  List,
  ListOrdered,
  Plus,
  Quote,
  RefreshCw,
  Trash2,
  Type,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type RefObject,
} from "react";
import { ES } from "../../i18n/es";

/**
 * Recursively clears `calUid` from any `taskItem` node inside a duplicated
 * TipTap JSON snapshot so block duplication never clones `<!-- fn-cal:<uid> -->`.
 */
export function stripCalendarUidsFromJson(
  json: Record<string, unknown>
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...json };
  if (
    copy.type === "taskItem" &&
    copy.attrs &&
    typeof copy.attrs === "object"
  ) {
    const attrs = { ...(copy.attrs as Record<string, unknown>) };
    if ("calUid" in attrs && attrs.calUid !== null) {
      attrs.calUid = null;
    }
    copy.attrs = attrs;
  }
  if (Array.isArray(copy.content)) {
    copy.content = copy.content.map((child) =>
      child && typeof child === "object"
        ? stripCalendarUidsFromJson(child as Record<string, unknown>)
        : child
    );
  }
  return copy;
}

interface HoveredBlock {
  pos: number;
  nodeSize: number;
  top: number;
}

interface TurnIntoOption {
  id: string;
  label: string;
  icon: LucideIcon;
  apply: (editor: Editor, pos: number, node: PMNode) => void;
}

function extractInlineOrText(node: PMNode) {
  if (node.isTextblock) {
    return node.content.toJSON() ?? [];
  }
  const text = node.textContent;
  return text ? [{ type: "text", text }] : [];
}

function buildParagraphJson(node: PMNode) {
  const content = extractInlineOrText(node);
  return content.length > 0
    ? { type: "paragraph", content }
    : { type: "paragraph" };
}

const TURN_INTO_OPTIONS: TurnIntoOption[] = [
  {
    id: "paragraph",
    label: ES.editor.slash.textTitle,
    icon: Type,
    apply: (editor, pos, node) => {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          buildParagraphJson(node)
        )
        .run();
    },
  },
  {
    id: "h1",
    label: ES.editor.slash.h1Title,
    icon: Heading1,
    apply: (editor, pos, node) => {
      const content = extractInlineOrText(node);
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "heading",
            attrs: { level: 1 },
            ...(content.length > 0 ? { content } : {}),
          }
        )
        .run();
    },
  },
  {
    id: "h2",
    label: ES.editor.slash.h2Title,
    icon: Heading2,
    apply: (editor, pos, node) => {
      const content = extractInlineOrText(node);
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "heading",
            attrs: { level: 2 },
            ...(content.length > 0 ? { content } : {}),
          }
        )
        .run();
    },
  },
  {
    id: "h3",
    label: ES.editor.slash.h3Title,
    icon: Heading3,
    apply: (editor, pos, node) => {
      const content = extractInlineOrText(node);
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "heading",
            attrs: { level: 3 },
            ...(content.length > 0 ? { content } : {}),
          }
        )
        .run();
    },
  },
  {
    id: "bulletList",
    label: ES.editor.slash.bulletTitle,
    icon: List,
    apply: (editor, pos, node) => {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "bulletList",
            content: [{ type: "listItem", content: [buildParagraphJson(node)] }],
          }
        )
        .run();
    },
  },
  {
    id: "orderedList",
    label: ES.editor.slash.orderedTitle,
    icon: ListOrdered,
    apply: (editor, pos, node) => {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "orderedList",
            content: [{ type: "listItem", content: [buildParagraphJson(node)] }],
          }
        )
        .run();
    },
  },
  {
    id: "taskList",
    label: ES.editor.slash.taskTitle,
    icon: CheckSquare,
    apply: (editor, pos, node) => {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "taskList",
            content: [
              {
                type: "taskItem",
                attrs: { checked: false },
                content: [buildParagraphJson(node)],
              },
            ],
          }
        )
        .run();
    },
  },
  {
    id: "callout",
    label: ES.editor.slash.calloutTitle,
    icon: Lightbulb,
    apply: (editor, pos, node) => {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "callout",
            attrs: { color: "blue", icon: "💡" },
            content: [buildParagraphJson(node)],
          }
        )
        .run();
    },
  },
  {
    id: "toggle",
    label: ES.editor.slash.toggleTitle,
    icon: ChevronRight,
    apply: (editor, pos, node) => {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "toggle",
            attrs: { summary: node.textContent.slice(0, 80), open: true },
            content: [{ type: "paragraph" }],
          }
        )
        .run();
    },
  },
  {
    id: "blockquote",
    label: ES.editor.slash.quoteTitle,
    icon: Quote,
    apply: (editor, pos, node) => {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          { type: "blockquote", content: [buildParagraphJson(node)] }
        )
        .run();
    },
  },
  {
    id: "codeBlock",
    label: ES.editor.slash.codeTitle,
    icon: Code,
    apply: (editor, pos, node) => {
      const text = node.textContent;
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: pos, to: pos + node.nodeSize },
          {
            type: "codeBlock",
            attrs: { language: "" },
            ...(text ? { content: [{ type: "text", text }] } : {}),
          }
        )
        .run();
    },
  },
];

const BLOCK_DRAG_MIME = "application/x-flownotes-block";

export interface BlockHandleProps {
  editor: Editor | null;
  containerRef: RefObject<HTMLDivElement | null>;
}

function getTopLevelBlockInfo(
  editor: Editor,
  element: HTMLElement,
  container: HTMLElement
): HoveredBlock | null {
  try {
    const posInDom = editor.view.posAtDOM(element, 0);
    const $pos = editor.state.doc.resolve(Math.min(posInDom, editor.state.doc.content.size));
    const depth = $pos.depth >= 1 ? 1 : 0;
    const blockPos = depth === 1 ? $pos.before(1) : posInDom;
    const node = editor.state.doc.nodeAt(blockPos);
    if (!node) return null;

    const elRect = element.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const top = Math.max(0, elRect.top - containerRect.top);
    return {
      pos: blockPos,
      nodeSize: node.nodeSize,
      top,
    };
  } catch {
    return null;
  }
}

export function BlockHandle({ editor, containerRef }: BlockHandleProps) {
  const [hovered, setHovered] = useState<HoveredBlock | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showTurnInto, setShowTurnInto] = useState(false);
  const [dropIndicatorTop, setDropIndicatorTop] = useState<number | null>(null);

  const dragSourceRef = useRef<HoveredBlock | null>(null);
  const dropTargetRef = useRef<number | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const findBlockChildAtY = useCallback(
    (clientY: number): HTMLElement | null => {
      if (!editor) return null;
      const pm = editor.view.dom;
      const children = Array.from(pm.children) as HTMLElement[];
      if (children.length === 0) return null;

      let closest: HTMLElement | null = null;
      let closestDist = Number.POSITIVE_INFINITY;
      for (const child of children) {
        const rect = child.getBoundingClientRect();
        if (clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
          return child;
        }
        const center = (rect.top + rect.bottom) / 2;
        const dist = Math.abs(clientY - center);
        if (dist < closestDist) {
          closestDist = dist;
          closest = child;
        }
      }
      return closestDist < 80 ? closest : null;
    },
    [editor]
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !editor) return;

    const handleMouseMove = (event: MouseEvent) => {
      if (menuOpen) return;
      const target = event.target as Node | null;
      if (handleRef.current && target && handleRef.current.contains(target)) {
        return;
      }
      const blockEl = findBlockChildAtY(event.clientY);
      if (!blockEl) return;
      const info = getTopLevelBlockInfo(editor, blockEl, container);
      if (info) {
        setHovered(info);
      }
    };

    const handleMouseLeave = () => {
      if (!menuOpen) {
        setHovered(null);
      }
    };

    const handleDragOver = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
      }

      const pm = editor.view.dom;
      const children = Array.from(pm.children) as HTMLElement[];
      const containerRect = container.getBoundingClientRect();
      let bestTargetPos: number | null = null;
      let indicatorY: number | null = null;

      for (const child of children) {
        const rect = child.getBoundingClientRect();
        const info = getTopLevelBlockInfo(editor, child, container);
        if (!info) continue;
        const mid = (rect.top + rect.bottom) / 2;
        if (event.clientY < mid) {
          bestTargetPos = info.pos;
          indicatorY = rect.top - containerRect.top;
          break;
        }
        bestTargetPos = info.pos + info.nodeSize;
        indicatorY = rect.bottom - containerRect.top;
      }

      dropTargetRef.current = bestTargetPos;
      setDropIndicatorTop(indicatorY);
    };

    const handleDrop = (event: globalThis.DragEvent) => {
      const source = dragSourceRef.current;
      const rawDest = dropTargetRef.current;
      dragSourceRef.current = null;
      dropTargetRef.current = null;
      setDropIndicatorTop(null);

      if (!source || rawDest === null) return;
      event.preventDefault();

      const { state, dispatch } = editor.view;
      const node = state.doc.nodeAt(source.pos);
      if (!node) return;

      const sourceEnd = source.pos + node.nodeSize;
      if (rawDest >= source.pos && rawDest <= sourceEnd) {
        return;
      }

      const tr = state.tr;
      tr.delete(source.pos, sourceEnd);
      const adjustedDest =
        rawDest > source.pos ? rawDest - node.nodeSize : rawDest;
      tr.insert(
        Math.max(0, Math.min(adjustedDest, tr.doc.content.size)),
        node
      );
      dispatch(tr.scrollIntoView());
      setHovered(null);
    };

    const handleDragEnd = () => {
      dragSourceRef.current = null;
      dropTargetRef.current = null;
      setDropIndicatorTop(null);
    };

    container.addEventListener("mousemove", handleMouseMove);
    container.addEventListener("mouseleave", handleMouseLeave);
    container.addEventListener("dragover", handleDragOver);
    container.addEventListener("drop", handleDrop);
    container.addEventListener("dragend", handleDragEnd);

    return () => {
      container.removeEventListener("mousemove", handleMouseMove);
      container.removeEventListener("mouseleave", handleMouseLeave);
      container.removeEventListener("dragover", handleDragOver);
      container.removeEventListener("drop", handleDrop);
      container.removeEventListener("dragend", handleDragEnd);
    };
  }, [editor, containerRef, findBlockChildAtY, menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        menuRef.current &&
        target &&
        !menuRef.current.contains(target) &&
        !(handleRef.current && handleRef.current.contains(target))
      ) {
        setMenuOpen(false);
        setShowTurnInto(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        setShowTurnInto(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  if (!editor) return null;

  const handleAddBelow = () => {
    if (!hovered) return;
    const insertPos = hovered.pos + hovered.nodeSize;
    editor
      .chain()
      .focus()
      .insertContentAt(insertPos, {
        type: "paragraph",
        content: [{ type: "text", text: "/" }],
      })
      .setTextSelection(insertPos + 2)
      .run();
  };

  const handleDuplicate = () => {
    if (!hovered) return;
    const node = editor.state.doc.nodeAt(hovered.pos);
    if (!node) return;
    const duplicated = stripCalendarUidsFromJson(
      node.toJSON() as Record<string, unknown>
    );
    editor
      .chain()
      .focus()
      .insertContentAt(hovered.pos + node.nodeSize, duplicated)
      .run();
    setMenuOpen(false);
    setShowTurnInto(false);
  };

  const handleDelete = () => {
    if (!hovered) return;
    const node = editor.state.doc.nodeAt(hovered.pos);
    if (!node) return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: hovered.pos, to: hovered.pos + node.nodeSize })
      .run();
    setMenuOpen(false);
    setShowTurnInto(false);
    setHovered(null);
  };

  const handleDragStart = (event: DragEvent<HTMLButtonElement>) => {
    if (!hovered) return;
    dragSourceRef.current = hovered;
    event.dataTransfer.setData(BLOCK_DRAG_MIME, String(hovered.pos));
    event.dataTransfer.effectAllowed = "move";
    setMenuOpen(false);
  };

  return (
    <>
      {dropIndicatorTop !== null && (
        <div
          aria-hidden="true"
          data-block-drop-indicator=""
          style={{ top: `${dropIndicatorTop}px` }}
          className="pointer-events-none absolute right-12 left-12 z-30 h-[2px] rounded-full bg-[var(--accent-blue)]"
        />
      )}

      {hovered && (
        <div
          ref={handleRef}
          data-block-handle=""
          style={{ top: `${hovered.top + 2}px` }}
          className="absolute left-1.5 z-20 flex items-center gap-0.5 text-[var(--text-muted)] transition-opacity"
        >
          <button
            type="button"
            aria-label={ES.editor.blockHandle.addBlock}
            title={ES.editor.blockHandle.addBlock}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleAddBelow}
            className="flex h-6 w-5 items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
          </button>

          <button
            type="button"
            draggable
            aria-label={ES.editor.blockHandle.dragBlock}
            title={ES.editor.blockHandle.dragBlock}
            aria-expanded={menuOpen}
            onDragStart={handleDragStart}
            onClick={() => {
              setMenuOpen((prev) => !prev);
              setShowTurnInto(false);
            }}
            className="flex h-6 w-4 cursor-grab items-center justify-center rounded-[4px] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>

          {menuOpen && (
            <div
              ref={menuRef}
              role="menu"
              aria-label={ES.editor.blockHandle.menuLabel}
              className="absolute top-7 left-0 z-50 w-[200px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 shadow-xl"
            >
              <button
                type="button"
                role="menuitem"
                onClick={handleDuplicate}
                className="flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{ES.editor.blockHandle.duplicate}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => setShowTurnInto((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 rounded-[5px] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>{ES.editor.blockHandle.turnInto}</span>
                </span>
                <ChevronRight
                  className={`h-3.5 w-3.5 text-[var(--text-muted)] transition-transform ${
                    showTurnInto ? "rotate-90" : ""
                  }`}
                />
              </button>

              {showTurnInto && (
                <div className="my-1 max-h-[200px] overflow-y-auto border-y border-[var(--border-hairline)] py-1">
                  {TURN_INTO_OPTIONS.map((option) => {
                    const Icon = option.icon;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const node = editor.state.doc.nodeAt(hovered.pos);
                          if (node) {
                            option.apply(editor, hovered.pos, node);
                          }
                          setMenuOpen(false);
                          setShowTurnInto(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Icon className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                role="menuitem"
                onClick={handleDelete}
                className="flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--color-red-text)] hover:bg-[var(--color-red-surface-bg)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{ES.editor.blockHandle.delete}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
