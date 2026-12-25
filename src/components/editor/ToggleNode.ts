import { Node, mergeAttributes } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { createElement, type ChangeEvent, type KeyboardEvent } from "react";
import { ES } from "../../i18n/es";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    toggle: {
      insertToggle: (attrs?: { summary?: string; open?: boolean }) => ReturnType;
    };
  }
}

function ToggleNodeView({
  node,
  updateAttributes,
  editor,
  getPos,
}: ReactNodeViewProps) {
  const isOpen = Boolean(node.attrs.open);
  const summary = typeof node.attrs.summary === "string" ? node.attrs.summary : "";

  const handleToggleOpen = () => {
    updateAttributes({ open: !isOpen });
  };

  const handleSummaryChange = (event: ChangeEvent<HTMLInputElement>) => {
    updateAttributes({ summary: event.target.value });
  };

  const handleSummaryKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.metaKey || event.ctrlKey) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (!isOpen) {
        updateAttributes({ open: true });
      }
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos === "number") {
        window.requestAnimationFrame(() => {
          editor.commands.focus(pos + 2);
        });
      }
      return;
    }
    event.stopPropagation();
  };

  return createElement(
    NodeViewWrapper,
    {
      as: "div",
      "data-type": "toggle",
      "data-open": String(isOpen),
      className: "fn-toggle my-1.5 rounded-[6px] py-0.5",
    },
    createElement(
      "div",
      { className: "flex items-center gap-1" },
      createElement(
        "button",
        {
          type: "button",
          contentEditable: false,
          "data-stop-pm-event": "true",
          "aria-expanded": isOpen,
          "aria-label": isOpen
            ? ES.editor.toggleCollapse
            : ES.editor.toggleExpand,
          onMouseDown: (e: MouseEvent) => e.stopPropagation(),
          onClick: handleToggleOpen,
          className:
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[13px] leading-none text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
        },
        isOpen ? "▾" : "▸"
      ),
      createElement("input", {
        type: "text",
        contentEditable: false,
        "data-stop-pm-event": "true",
        value: summary,
        placeholder: ES.editor.togglePlaceholder,
        "aria-label": ES.editor.togglePlaceholder,
        onMouseDown: (e: MouseEvent) => e.stopPropagation(),
        onChange: handleSummaryChange,
        onKeyDown: handleSummaryKeyDown,
        className:
          "min-w-0 flex-1 bg-transparent py-0.5 text-[15px] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none",
      })
    ),
    createElement(NodeViewContent, {
      as: "div",
      className: isOpen ? "mt-1 pl-7" : "hidden",
    })
  );
}

export const ToggleNode = Node.create({
  name: "toggle",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      summary: {
        default: "",
        parseHTML: (element: HTMLElement) =>
          element.querySelector("summary")?.textContent ??
          element.getAttribute("data-summary") ??
          "",
        renderHTML: (attributes: { summary?: string }) => ({
          "data-summary": attributes.summary ?? "",
        }),
      },
      open: {
        default: true,
        parseHTML: (element: HTMLElement) =>
          element.hasAttribute("open") ||
          element.getAttribute("data-open") === "true",
        renderHTML: (attributes: { open?: boolean }) =>
          attributes.open
            ? { open: "open", "data-open": "true" }
            : { "data-open": "false" },
      },
    };
  },

  parseHTML() {
    return [{ tag: "details" }];
  },

  renderHTML({ HTMLAttributes, node }) {
    return [
      "details",
      mergeAttributes(HTMLAttributes),
      ["summary", {}, String(node.attrs.summary ?? "")],
      ["div", { "data-toggle-content": "" }, 0],
    ];
  },

  addCommands() {
    return {
      insertToggle:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: {
              summary: attrs?.summary ?? "",
              open: attrs?.open ?? true,
            },
            content: [{ type: "paragraph" }],
          }),
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ToggleNodeView, {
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
