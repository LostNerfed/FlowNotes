import { Node, mergeAttributes } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { FileText } from "lucide-react";
import { createElement, useMemo, type MouseEvent } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type { TreeNode } from "../../lib/types";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export interface FlatTreeNote {
  id: string;
  title: string;
  relPath: string;
  icon: string | null;
  relStem: string;
  bareStem: string;
}

export interface WikiLinkAttrs {
  target: string;
  alias: string | null;
}

export function normalizeVaultRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
}

export function extractStems(relPath: string): {
  relStem: string;
  bareStem: string;
} {
  const normalized = normalizeVaultRelPath(relPath);
  const relStem = normalized.replace(/\.md$/i, "");
  const lastSlash = relStem.lastIndexOf("/");
  const bareStem = lastSlash === -1 ? relStem : relStem.slice(lastSlash + 1);
  return { relStem, bareStem };
}

export function flattenTreeNotes(nodes: TreeNode[]): FlatTreeNote[] {
  const notes: FlatTreeNote[] = [];
  const visit = (items: TreeNode[]) => {
    for (const node of items) {
      if (!node.isFolder && node.id) {
        const { relStem, bareStem } = extractStems(node.relPath);
        notes.push({
          id: node.id,
          title: node.name,
          relPath: node.relPath,
          icon: node.icon,
          relStem,
          bareStem,
        });
      }
      if (node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return notes;
}

export function countBareStems(
  items: Iterable<{ relPath: string }>
): Map<string, number> {
  const counts = new Map<string, number>();
  const seenRelPaths = new Set<string>();
  for (const item of items) {
    const norm = normalizeVaultRelPath(item.relPath).toLowerCase();
    if (seenRelPaths.has(norm)) continue;
    seenRelPaths.add(norm);
    const { bareStem } = extractStems(item.relPath);
    const key = bareStem.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Computes canonical `target` and `alias` per Decision 1.A:
 * - Duplicate stems across the Vault use `Subcarpeta/Nombre` (`relStem`).
 * - Notes whose sanitized filename stem differs from `title` preserve `alias: title`.
 */
export function buildWikiLinkAttrs(
  note: { relPath: string; title: string },
  bareStemCounts: Map<string, number>
): WikiLinkAttrs {
  const { relStem, bareStem } = extractStems(note.relPath);
  const isDuplicate = (bareStemCounts.get(bareStem.toLowerCase()) ?? 0) > 1;
  const target = isDuplicate ? relStem : bareStem;
  const trimmedTitle = note.title.trim();
  const alias =
    trimmedTitle.length > 0 && bareStem !== trimmedTitle ? trimmedTitle : null;
  return { target, alias };
}

export function stripWikiLinkHeading(rawTarget: string): string {
  const hashIdx = rawTarget.indexOf("#");
  const beforeHeading = hashIdx === -1 ? rawTarget : rawTarget.slice(0, hashIdx);
  return normalizeVaultRelPath(beforeHeading.trim())
    .replace(/\.md$/i, "")
    .trim();
}

export function resolveWikiLinkTarget(
  tree: TreeNode[],
  rawTarget: string
): FlatTreeNote | null {
  const base = stripWikiLinkHeading(rawTarget);
  if (!base) return null;
  const lower = base.toLowerCase();
  const notes = flattenTreeNotes(tree);

  const exactRel = notes.find((n) => n.relStem === base);
  if (exactRel) return exactRel;

  const ciRel = notes.find((n) => n.relStem.toLowerCase() === lower);
  if (ciRel) return ciRel;

  if (!base.includes("/")) {
    const exactBare = notes.find((n) => n.bareStem === base);
    if (exactBare) return exactBare;

    const ciBare = notes.find((n) => n.bareStem.toLowerCase() === lower);
    if (ciBare) return ciBare;

    const exactTitle = notes.find((n) => n.title.trim() === base);
    if (exactTitle) return exactTitle;

    const ciTitle = notes.find((n) => n.title.trim().toLowerCase() === lower);
    if (ciTitle) return ciTitle;
  }

  return null;
}

export function openNoteInTab(
  note: {
    id: string;
    relPath: string;
    title: string;
    icon?: string | null;
  },
  inNewTab: boolean
): void {
  const prevActiveTabId = useTabsStore.getState().activeTabId;
  const nextTabId = useTabsStore.getState().openTab({
    kind: "note",
    noteId: note.id,
    relPath: note.relPath,
    title: note.title || ES.editor.untitled,
    icon: note.icon ?? null,
    inNewTab,
  });

  const ws = useWorkspaceStore.getState();
  if (
    prevActiveTabId === nextTabId &&
    ws.activeNote?.meta.id !== note.id &&
    !ws.isLoading
  ) {
    void ws.openNote(note.id);
  }
}

export function parseWikiLinkCreateTarget(rawTarget: string): {
  folderSegments: string[];
  leafTitle: string;
} | null {
  const base = stripWikiLinkHeading(rawTarget);
  if (!base) return null;
  const segments = base
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "." && s !== "..");
  if (segments.length === 0) return null;
  return {
    folderSegments: segments.slice(0, -1),
    leafTitle: segments[segments.length - 1],
  };
}

export async function ensureFolderPath(
  folderSegments: string[]
): Promise<string> {
  if (folderSegments.length === 0) return "";
  let currentNodes = useWorkspaceStore.getState().tree;
  let currentParentRel = "";

  for (const segment of folderSegments) {
    const segLower = segment.toLowerCase();
    const existing = currentNodes.find(
      (node) => node.isFolder && node.name.toLowerCase() === segLower
    );
    if (existing) {
      currentParentRel = normalizeVaultRelPath(existing.relPath);
      currentNodes = existing.children;
    } else {
      const createdFolder = await api.createFolder(currentParentRel, segment);
      currentParentRel = normalizeVaultRelPath(createdFolder.relPath);
      currentNodes = createdFolder.children ?? [];
    }
  }

  return currentParentRel;
}

export async function openOrCreateWikiLink(
  rawTarget: string,
  inNewTab: boolean
): Promise<void> {
  const parsed = parseWikiLinkCreateTarget(rawTarget);
  if (!parsed) return;

  const tree = useWorkspaceStore.getState().tree;
  const match = resolveWikiLinkTarget(tree, rawTarget);
  if (match) {
    openNoteInTab(match, inNewTab);
    return;
  }

  let createdFolder = false;
  try {
    const parentRel = await ensureFolderPath(parsed.folderSegments);
    createdFolder = parsed.folderSegments.length > 0;
    const created = await useWorkspaceStore
      .getState()
      .createNote(parentRel, parsed.leafTitle);
    if (created) {
      useTabsStore.getState().openTab({
        kind: "note",
        noteId: created.meta.id,
        relPath: created.meta.relPath,
        title: created.meta.title || ES.editor.untitled,
        icon: created.meta.icon,
        inNewTab,
      });
    } else if (createdFolder) {
      await useWorkspaceStore.getState().refreshTree();
    }
  } catch (err) {
    if (createdFolder) {
      void useWorkspaceStore.getState().refreshTree();
    }
    const msg =
      typeof err === "string" && err.trim().length > 0
        ? err
        : err instanceof Error && err.message.trim().length > 0
          ? err.message
          : ES.errors.generic;
    useWorkspaceStore.getState().addToast(msg, "error");
  }
}

function WikiLinkNodeView({ node }: ReactNodeViewProps) {
  const tree = useWorkspaceStore((s) => s.tree);
  const target = typeof node.attrs.target === "string" ? node.attrs.target : "";
  const alias =
    typeof node.attrs.alias === "string" && node.attrs.alias.length > 0
      ? node.attrs.alias
      : null;

  const matchedNote = useMemo(
    () => resolveWikiLinkTarget(tree, target),
    [tree, target]
  );

  const displayLabel = alias || target || ES.editor.wikiLink.untitledTarget;
  const ariaLabel =
    alias && alias !== target
      ? `${ES.editor.wikiLink.openPrefix}: ${alias} (${target})`
      : `${ES.editor.wikiLink.openPrefix}: ${displayLabel}`;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void openOrCreateWikiLink(target, event.metaKey || event.ctrlKey);
  };

  return createElement(
    NodeViewWrapper,
    {
      as: "span",
      "data-type": "wiki-link",
      "data-target": target,
      ...(alias !== null ? { "data-alias": alias } : {}),
      className: "mx-[1px] inline-block align-baseline",
    },
    createElement(
      "button",
      {
        type: "button",
        contentEditable: false,
        "data-stop-pm-event": "true",
        "aria-label": ariaLabel,
        title: target,
        onMouseDown: (e: MouseEvent<HTMLButtonElement>) => e.stopPropagation(),
        onClick: handleClick,
        className:
          "inline-flex cursor-pointer items-center gap-1 rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[0.94em] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-blue)]",
      },
      matchedNote?.icon
        ? createElement(
            "span",
            { className: "text-[0.9em] leading-none", "aria-hidden": "true" },
            matchedNote.icon
          )
        : createElement(FileText, {
            className: "h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]",
            strokeWidth: 1.75,
            "aria-hidden": "true",
          }),
      createElement("span", { className: "truncate" }, displayLabel)
    )
  );
}

/**
 * Interactive inline WikiLink TipTap node (`[[target]]` / `[[target|alias]]`).
 */
export const WikiLinkNode = Node.create({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      target: {
        default: "",
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-target") ?? "",
      },
      alias: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const val = element.getAttribute("data-alias");
          return val && val.length > 0 ? val : null;
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="wiki-link"]' }];
  },

  renderHTML({ HTMLAttributes, node }) {
    const target = String(node.attrs.target ?? "");
    const alias =
      typeof node.attrs.alias === "string" && node.attrs.alias.length > 0
        ? node.attrs.alias
        : null;
    const label = alias ?? target;
    const attrs: Record<string, string> = {
      "data-type": "wiki-link",
      "data-target": target,
      class: "fn-wikilink",
    };
    if (alias !== null) {
      attrs["data-alias"] = alias;
    }
    return ["span", mergeAttributes(HTMLAttributes, attrs), `[[${label}]]`];
  },

  addNodeView() {
    return ReactNodeViewRenderer(WikiLinkNodeView, {
      stopEvent: ({ event }) => {
        const target = event.target;
        if (target instanceof Element) {
          return Boolean(target.closest("[data-stop-pm-event]"));
        }
        return false;
      },
    });
  },
});
