import { create } from "zustand";
import type { TreeNode } from "../lib/types";

export type TabKind = "home" | "note" | "agenda" | "tasks" | "postits" | "graph";

export interface TabItem {
  id: string;
  kind: TabKind;
  title: string;
  closable: boolean;
  noteId?: string;
  relPath?: string;
  icon?: string | null;
}

export interface OpenTabInput {
  kind: TabKind;
  title: string;
  noteId?: string;
  relPath?: string;
  icon?: string | null;
  closable?: boolean;
  inNewTab?: boolean;
}

export type SidePeekState =
  | { kind: "note"; noteId: string; title?: string; relPath?: string }
  | { kind: "calendarItem"; uid: string; occurrenceStart?: string; title?: string };

let tabCounter = 1;

function nextTabId(kind: TabKind): string {
  const id = `tab-${kind}-${tabCounter}`;
  tabCounter += 1;
  return id;
}

export interface ReconciledNoteEntry {
  title: string;
  relPath: string;
  icon: string | null;
}

export function collectTreeNotesById(
  nodes: TreeNode[]
): Map<string, ReconciledNoteEntry> {
  const map = new Map<string, ReconciledNoteEntry>();
  const visit = (items: TreeNode[]) => {
    for (const node of items) {
      if (!node.isFolder && node.id) {
        map.set(node.id, {
          title: node.name,
          relPath: node.relPath,
          icon: node.icon,
        });
      }
      if (node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return map;
}

interface TabsState {
  tabs: TabItem[];
  activeTabId: string | null;
  sidePeek: SidePeekState | null;
  openHome: () => void;
  openTab: (input: OpenTabInput) => string;
  closeTab: (tabId: string) => void;
  activateTab: (tabId: string) => void;
  activateTabByIndex: (index: number) => void;
  updateTabForNoteRename: (
    noteId: string,
    newTitle: string,
    newRelPath: string
  ) => void;
  resetForVaultChange: () => void;
  reconcileTabs: (validNotesById: Map<string, ReconciledNoteEntry>) => void;
  openSidePeek: (
    noteId: string,
    meta?: { title?: string; relPath?: string }
  ) => void;
  openCalendarSidePeek: (
    uid: string,
    meta?: { occurrenceStart?: string; title?: string }
  ) => void;
  closeSidePeek: () => void;
}

export const useTabsStore = create<TabsState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  sidePeek: null,

  openHome() {
    set({ activeTabId: null });
  },

  openTab(input: OpenTabInput): string {
    if (input.kind === "home") {
      get().openHome();
      return "";
    }

    const { tabs } = get();

    if (!input.inNewTab) {
      const existing = tabs.find((tab) =>
        input.kind === "note" && input.noteId
          ? tab.kind === "note" && tab.noteId === input.noteId
          : tab.kind === input.kind
      );
      if (existing) {
        const updatedTabs = tabs.map((tab) =>
          tab.id === existing.id
            ? {
                ...tab,
                title: input.title,
                relPath: input.relPath ?? tab.relPath,
                icon: input.icon !== undefined ? input.icon : tab.icon,
              }
            : tab
        );
        set({ tabs: updatedTabs, activeTabId: existing.id });
        return existing.id;
      }
    }

    let id = nextTabId(input.kind);
    while (tabs.some((t) => t.id === id)) {
      id = nextTabId(input.kind);
    }

    const newTab: TabItem = {
      id,
      kind: input.kind,
      title: input.title,
      closable: input.closable ?? true,
      ...(input.noteId !== undefined ? { noteId: input.noteId } : {}),
      ...(input.relPath !== undefined ? { relPath: input.relPath } : {}),
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
    };

    set({
      tabs: [...tabs, newTab],
      activeTabId: id,
    });
    return id;
  },

  closeTab(tabId: string) {
    const { tabs, activeTabId } = get();
    const index = tabs.findIndex((t) => t.id === tabId);
    if (index === -1) return;

    const target = tabs[index];
    if (!target.closable) return;

    const remaining = tabs.filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      set({
        tabs: [],
        activeTabId: null,
      });
      return;
    }

    if (activeTabId === tabId) {
      const nextIndex = Math.min(index, remaining.length - 1);
      set({
        tabs: remaining,
        activeTabId: remaining[nextIndex].id,
      });
      return;
    }

    set({ tabs: remaining });
  },

  activateTab(tabId: string) {
    if (get().tabs.some((t) => t.id === tabId)) {
      set({ activeTabId: tabId });
    }
  },

  activateTabByIndex(index: number) {
    const target = get().tabs[index];
    if (target) {
      set({ activeTabId: target.id });
    }
  },

  updateTabForNoteRename(noteId: string, newTitle: string, newRelPath: string) {
    const { tabs, sidePeek } = get();
    const nextTabs = tabs.map((tab) =>
      tab.kind === "note" && tab.noteId === noteId
        ? { ...tab, title: newTitle, relPath: newRelPath }
        : tab
    );
    const nextSidePeek =
      sidePeek && sidePeek.kind === "note" && sidePeek.noteId === noteId
        ? { ...sidePeek, title: newTitle, relPath: newRelPath }
        : sidePeek;

    set({
      tabs: nextTabs,
      sidePeek: nextSidePeek,
    });
  },

  resetForVaultChange() {
    set({
      tabs: [],
      activeTabId: null,
      sidePeek: null,
    });
  },

  reconcileTabs(validNotesById: Map<string, ReconciledNoteEntry>) {
    const { tabs, activeTabId, sidePeek } = get();
    const activeIndex = activeTabId
      ? tabs.findIndex((t) => t.id === activeTabId)
      : -1;

    const reconciledTabs: TabItem[] = [];
    for (const tab of tabs) {
      if (tab.kind !== "note") {
        reconciledTabs.push(tab);
        continue;
      }
      if (!tab.noteId) continue;
      const entry = validNotesById.get(tab.noteId);
      if (!entry) continue;
      reconciledTabs.push({
        ...tab,
        title: entry.title,
        relPath: entry.relPath,
        icon: entry.icon,
      });
    }

    let nextActiveId: string | null;
    if (reconciledTabs.length === 0) {
      nextActiveId = null;
    } else if (activeTabId === null) {
      nextActiveId = null;
    } else if (reconciledTabs.some((t) => t.id === activeTabId)) {
      nextActiveId = activeTabId;
    } else {
      nextActiveId =
        reconciledTabs[
          Math.min(Math.max(activeIndex, 0), reconciledTabs.length - 1)
        ].id;
    }

    let nextSidePeek: SidePeekState | null = sidePeek;
    if (sidePeek && sidePeek.kind === "note") {
      const peekEntry = validNotesById.get(sidePeek.noteId);
      nextSidePeek = peekEntry
        ? {
            ...sidePeek,
            title: peekEntry.title,
            relPath: peekEntry.relPath,
          }
        : null;
    }

    set({
      tabs: reconciledTabs,
      activeTabId: nextActiveId,
      sidePeek: nextSidePeek,
    });
  },

  openSidePeek(noteId: string, meta?: { title?: string; relPath?: string }) {
    set({
      sidePeek: {
        kind: "note",
        noteId,
        ...(meta?.title !== undefined ? { title: meta.title } : {}),
        ...(meta?.relPath !== undefined ? { relPath: meta.relPath } : {}),
      },
    });
  },

  openCalendarSidePeek(
    uid: string,
    meta?: { occurrenceStart?: string; title?: string }
  ) {
    set({
      sidePeek: {
        kind: "calendarItem",
        uid,
        ...(meta?.occurrenceStart !== undefined
          ? { occurrenceStart: meta.occurrenceStart }
          : {}),
        ...(meta?.title !== undefined ? { title: meta.title } : {}),
      },
    });
  },

  closeSidePeek() {
    set({ sidePeek: null });
  },
}));
