import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  Bold,
  Code,
  Italic,
  Link2,
  Palette,
  Strikethrough,
  Trash2,
  Underline,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { SEMANTIC_COLORS } from "../../lib/types";

type ActivePopover = "color" | "link" | null;

export interface EditorBubbleMenuProps {
  editor: Editor | null;
  slashMenuOpen?: boolean;
}

function normalizeHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^(?:https?:|mailto:|tel:|#|\/)/i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

export function EditorBubbleMenu({
  editor,
  slashMenuOpen = false,
}: EditorBubbleMenuProps) {
  const [popover, setPopover] = useState<ActivePopover>(null);
  const [linkDraft, setLinkDraft] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const linkInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (popover === "link") {
      window.requestAnimationFrame(() => linkInputRef.current?.focus());
    }
  }, [popover]);

  useEffect(() => {
    if (!popover) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        setPopover(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPopover(null);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [popover]);

  if (!editor) return null;

  const openLinkPopover = () => {
    if (popover === "link") {
      setPopover(null);
      return;
    }
    const currentHref = editor.getAttributes("link").href;
    setLinkDraft(typeof currentHref === "string" ? currentHref : "");
    setPopover("link");
  };

  const applyLink = () => {
    const href = normalizeHref(linkDraft);
    if (!href) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    } else {
      editor
        .chain()
        .focus()
        .extendMarkRange("link")
        .setLink({ href })
        .run();
    }
    setPopover(null);
  };

  const buttonClass = (active: boolean) =>
    `flex h-7 w-7 items-center justify-center rounded-[5px] transition-colors ${
      active
        ? "bg-[var(--bg-hover)] text-[var(--accent-blue)]"
        : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
    }`;

  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: "top" }}
      shouldShow={({ editor: currentEditor, state }) => {
        if (slashMenuOpen) return false;
        const { from, to, empty } = state.selection;
        if (empty || from === to) return false;
        if (!currentEditor.isEditable) return false;
        if (currentEditor.isActive("codeBlock")) return false;
        if (currentEditor.isActive("image")) return false;
        const text = state.doc.textBetween(from, to, " ").trim();
        return text.length > 0;
      }}
    >
      <div
        ref={containerRef}
        role="toolbar"
        aria-label={ES.editor.bubble.label}
        onMouseDown={(e) => {
          const target = e.target as HTMLElement;
          if (target.tagName !== "INPUT") {
            e.preventDefault();
          }
        }}
        className="relative flex items-center gap-0.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 shadow-xl"
      >
        <button
          type="button"
          aria-label={ES.editor.bubble.bold}
          title={ES.editor.bubble.bold}
          aria-pressed={editor.isActive("bold")}
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={buttonClass(editor.isActive("bold"))}
        >
          <Bold className="h-3.5 w-3.5" strokeWidth={2.2} />
        </button>

        <button
          type="button"
          aria-label={ES.editor.bubble.italic}
          title={ES.editor.bubble.italic}
          aria-pressed={editor.isActive("italic")}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={buttonClass(editor.isActive("italic"))}
        >
          <Italic className="h-3.5 w-3.5" strokeWidth={2} />
        </button>

        <button
          type="button"
          aria-label={ES.editor.bubble.underline}
          title={ES.editor.bubble.underline}
          aria-pressed={editor.isActive("underline")}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          className={buttonClass(editor.isActive("underline"))}
        >
          <Underline className="h-3.5 w-3.5" strokeWidth={2} />
        </button>

        <button
          type="button"
          aria-label={ES.editor.bubble.strike}
          title={ES.editor.bubble.strike}
          aria-pressed={editor.isActive("strike")}
          onClick={() => editor.chain().focus().toggleStrike().run()}
          className={buttonClass(editor.isActive("strike"))}
        >
          <Strikethrough className="h-3.5 w-3.5" strokeWidth={2} />
        </button>

        <button
          type="button"
          aria-label={ES.editor.bubble.code}
          title={ES.editor.bubble.code}
          aria-pressed={editor.isActive("code")}
          onClick={() => editor.chain().focus().toggleCode().run()}
          className={buttonClass(editor.isActive("code"))}
        >
          <Code className="h-3.5 w-3.5" strokeWidth={2} />
        </button>

        <span
          className="mx-1 h-4 w-px bg-[var(--border-hairline)]"
          aria-hidden="true"
        />

        <button
          type="button"
          aria-label={ES.editor.bubble.color}
          title={ES.editor.bubble.color}
          aria-expanded={popover === "color"}
          onClick={() =>
            setPopover((prev) => (prev === "color" ? null : "color"))
          }
          className={buttonClass(
            popover === "color" ||
              Boolean(editor.getAttributes("textStyle").color) ||
              editor.isActive("highlight")
          )}
        >
          <Palette className="h-3.5 w-3.5" strokeWidth={2} />
        </button>

        <button
          type="button"
          aria-label={ES.editor.bubble.link}
          title={ES.editor.bubble.link}
          aria-expanded={popover === "link"}
          onClick={openLinkPopover}
          className={buttonClass(
            popover === "link" || editor.isActive("link")
          )}
        >
          <Link2 className="h-3.5 w-3.5" strokeWidth={2} />
        </button>

        {popover === "color" && (
          <div
            role="dialog"
            aria-label={ES.editor.bubble.color}
            className="absolute top-10 right-0 z-50 w-[236px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-xl"
          >
            <p className="mb-1.5 text-[10.5px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
              {ES.editor.bubble.textColorSection}
            </p>
            <div className="mb-2.5 grid grid-cols-5 gap-1">
              <button
                type="button"
                title={ES.editor.bubble.defaultColor}
                aria-label={`${ES.editor.bubble.textColorSection}: ${ES.editor.bubble.defaultColor}`}
                onClick={() => {
                  editor.chain().focus().unsetColor().run();
                  setPopover(null);
                }}
                className="flex h-7 items-center justify-center rounded-[5px] border border-[var(--border-hairline)] text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                A
              </button>
              {SEMANTIC_COLORS.map((color) => (
                <button
                  key={`text-${color}`}
                  type="button"
                  title={ES.settings.colors[color]}
                  aria-label={`${ES.editor.bubble.textColorSection}: ${ES.settings.colors[color]}`}
                  onClick={() => {
                    editor
                      .chain()
                      .focus()
                      .setColor(`var(--color-${color}-text)`)
                      .run();
                    setPopover(null);
                  }}
                  style={{ color: `var(--color-${color}-text)` }}
                  className="flex h-7 items-center justify-center rounded-[5px] border border-[var(--border-hairline)] text-[12px] font-bold hover:bg-[var(--bg-hover)]"
                >
                  A
                </button>
              ))}
            </div>

            <p className="mb-1.5 text-[10.5px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
              {ES.editor.bubble.highlightSection}
            </p>
            <div className="grid grid-cols-5 gap-1">
              <button
                type="button"
                title={ES.editor.bubble.defaultColor}
                aria-label={`${ES.editor.bubble.highlightSection}: ${ES.editor.bubble.defaultColor}`}
                onClick={() => {
                  editor.chain().focus().unsetHighlight().run();
                  setPopover(null);
                }}
                className="flex h-7 items-center justify-center rounded-[5px] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                ×
              </button>
              {SEMANTIC_COLORS.map((color) => (
                <button
                  key={`hl-${color}`}
                  type="button"
                  title={ES.settings.colors[color]}
                  aria-label={`${ES.editor.bubble.highlightSection}: ${ES.settings.colors[color]}`}
                  onClick={() => {
                    editor
                      .chain()
                      .focus()
                      .setHighlight({ color: `var(--color-${color}-tag-bg)` })
                      .run();
                    setPopover(null);
                  }}
                  style={{ backgroundColor: `var(--color-${color}-tag-bg)` }}
                  className="flex h-7 items-center justify-center rounded-[5px] border border-[var(--border-hairline)] text-[12px] font-semibold text-[var(--text-primary)] hover:opacity-90"
                >
                  A
                </button>
              ))}
            </div>
          </div>
        )}

        {popover === "link" && (
          <div
            role="dialog"
            aria-label={ES.editor.bubble.link}
            className="absolute top-10 right-0 z-50 flex w-[260px] items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 shadow-xl"
          >
            <input
              ref={linkInputRef}
              type="url"
              value={linkDraft}
              placeholder={ES.editor.bubble.linkPlaceholder}
              aria-label={ES.editor.bubble.link}
              onChange={(e) => setLinkDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setPopover(null);
                }
              }}
              className="min-w-0 flex-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)] focus:outline-none"
            />
            <button
              type="button"
              onClick={applyLink}
              className="shrink-0 rounded-[5px] bg-[var(--accent-blue)] px-2 py-1 text-[12px] font-medium text-white hover:opacity-95"
            >
              {ES.editor.bubble.applyLink}
            </button>
            {editor.isActive("link") && (
              <button
                type="button"
                aria-label={ES.editor.bubble.removeLink}
                title={ES.editor.bubble.removeLink}
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setPopover(null);
                }}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[var(--color-red-text)] hover:bg-[var(--color-red-surface-bg)]"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            )}
          </div>
        )}
      </div>
    </BubbleMenu>
  );
}
