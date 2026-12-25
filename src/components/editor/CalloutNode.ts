import { Node, mergeAttributes } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { createElement, useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { SEMANTIC_COLORS, type SemanticColor } from "../../lib/types";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      insertCallout: (attrs?: {
        color?: SemanticColor;
        icon?: string;
      }) => ReturnType;
    };
  }
}

const CALLOUT_EMOJIS = [
  "💡",
  "⚠️",
  "❗",
  "✅",
  "📌",
  "📝",
  "🔥",
  "ℹ️",
  "🎯",
  "🧠",
  "🚀",
  "🔒",
] as const;

const VALID_COLORS = new Set<string>(SEMANTIC_COLORS);

function normalizeCalloutColor(value: unknown): SemanticColor {
  if (typeof value === "string" && VALID_COLORS.has(value)) {
    return value as SemanticColor;
  }
  return "blue";
}

function CalloutNodeView({ node, updateAttributes }: ReactNodeViewProps) {
  const color = normalizeCalloutColor(node.attrs.color);
  const icon =
    typeof node.attrs.icon === "string" && node.attrs.icon.trim().length > 0
      ? node.attrs.icon
      : "💡";

  const [menuOpen, setMenuOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as globalThis.Node | null;
      if (popoverRef.current && target && !popoverRef.current.contains(target)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  return createElement(
    NodeViewWrapper,
    {
      as: "div",
      "data-type": "callout",
      "data-color": color,
      style: { backgroundColor: `var(--color-${color}-surface-bg)` },
      className:
        "fn-callout relative my-2 flex items-start gap-3 rounded-[8px] px-4 py-3 transition-colors",
    },
    createElement(
      "div",
      {
        ref: popoverRef,
        contentEditable: false,
        "data-stop-pm-event": "true",
        className: "relative shrink-0",
      },
      createElement(
        "button",
        {
          type: "button",
          "data-stop-pm-event": "true",
          "aria-label": ES.editor.calloutIconLabel,
          "aria-expanded": menuOpen,
          title: ES.editor.calloutIconLabel,
          onClick: () => setMenuOpen((prev) => !prev),
          className:
            "flex h-7 w-7 items-center justify-center rounded-[5px] text-[18px] leading-none transition-colors hover:bg-[var(--bg-hover)]",
        },
        icon
      ),
      menuOpen &&
        createElement(
          "div",
          {
            role: "dialog",
            "aria-label": ES.editor.calloutIconLabel,
            "data-stop-pm-event": "true",
            className:
              "absolute top-8 left-0 z-40 w-[236px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-xl",
          },
          createElement(
            "p",
            {
              className:
                "mb-1.5 text-[10.5px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase",
            },
            ES.editor.calloutEmojiLabel
          ),
          createElement(
            "div",
            { className: "mb-2.5 grid grid-cols-6 gap-1" },
            CALLOUT_EMOJIS.map((emoji) =>
              createElement(
                "button",
                {
                  key: emoji,
                  type: "button",
                  "data-stop-pm-event": "true",
                  onClick: () => {
                    updateAttributes({ icon: emoji });
                    setMenuOpen(false);
                  },
                  className: `flex h-7 w-7 items-center justify-center rounded-[5px] text-[16px] transition-colors hover:bg-[var(--bg-hover)] ${
                    emoji === icon ? "bg-[var(--bg-hover)] ring-1 ring-[var(--border-hairline)]" : ""
                  }`,
                },
                emoji
              )
            )
          ),
          createElement(
            "p",
            {
              className:
                "mb-1.5 text-[10.5px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase",
            },
            ES.editor.calloutColorLabel
          ),
          createElement(
            "div",
            { className: "grid grid-cols-9 gap-1" },
            SEMANTIC_COLORS.map((swatch) => {
              const selected = swatch === color;
              return createElement("button", {
                key: swatch,
                type: "button",
                "data-stop-pm-event": "true",
                "aria-label": ES.settings.colors[swatch],
                title: ES.settings.colors[swatch],
                onClick: () => {
                  updateAttributes({ color: swatch });
                  setMenuOpen(false);
                },
                style: {
                  backgroundColor: `var(--color-${swatch}-tag-bg)`,
                  borderColor: selected
                    ? `var(--color-${swatch}-text)`
                    : "var(--border-hairline)",
                },
                className: `h-5 w-5 rounded-full border transition-transform hover:scale-110 ${
                  selected ? "ring-1 ring-offset-1 ring-[var(--text-primary)]" : ""
                }`,
              });
            })
          )
        )
    ),
    createElement(NodeViewContent, {
      as: "div",
      className: "min-w-0 flex-1 text-[15px] leading-relaxed text-[var(--text-primary)]",
    })
  );
}

export const CalloutNode = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      color: {
        default: "blue",
        parseHTML: (element: HTMLElement) =>
          normalizeCalloutColor(element.getAttribute("data-color")),
        renderHTML: (attributes: { color?: string }) => ({
          "data-color": normalizeCalloutColor(attributes.color),
        }),
      },
      icon: {
        default: "💡",
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-icon") || "💡",
        renderHTML: (attributes: { icon?: string }) => ({
          "data-icon": attributes.icon || "💡",
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "callout" }), 0];
  },

  addCommands() {
    return {
      insertCallout:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: {
              color: normalizeCalloutColor(attrs?.color),
              icon: attrs?.icon ?? "💡",
            },
            content: [{ type: "paragraph" }],
          }),
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalloutNodeView, {
      stopEvent: ({ event }) => {
        const target = event.target;
        if (target instanceof HTMLElement) {
          return Boolean(target.closest("[data-stop-pm-event]"));
        }
        return false;
      },
    });
  },
});
