import { beforeEach, describe, expect, it } from "vitest";
import { useTabsStore } from "../tabsStore";

describe("tabsStore", () => {
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [],
      activeTabId: null,
      sidePeek: null,
    });
  });

  it("starts with no tabs and activeTabId null (Inicio view)", () => {
    const state = useTabsStore.getState();
    expect(state.tabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.sidePeek).toBeNull();
  });

  it("reuses an existing tab for note and agenda unless inNewTab is true, and openHome sets activeTabId null", () => {
    const store = useTabsStore.getState();

    const firstNoteId = store.openTab({
      kind: "note",
      noteId: "01NOTE_A",
      relPath: "Curso/Clase 1.md",
      title: "Clase 1",
    });
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    expect(useTabsStore.getState().activeTabId).toBe(firstNoteId);

    store.openHome();
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    expect(useTabsStore.getState().activeTabId).toBeNull();

    const reusedNoteId = store.openTab({
      kind: "note",
      noteId: "01NOTE_A",
      relPath: "Curso/Clase 1.md",
      title: "Clase 1",
    });
    expect(reusedNoteId).toBe(firstNoteId);
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    expect(useTabsStore.getState().activeTabId).toBe(firstNoteId);

    const duplicatedNoteId = store.openTab({
      kind: "note",
      noteId: "01NOTE_A",
      relPath: "Curso/Clase 1.md",
      title: "Clase 1",
      inNewTab: true,
    });
    expect(duplicatedNoteId).not.toBe(firstNoteId);
    expect(useTabsStore.getState().tabs).toHaveLength(2);
    expect(useTabsStore.getState().activeTabId).toBe(duplicatedNoteId);

    const agendaId = store.openTab({
      kind: "agenda",
      title: "Calendario",
    });
    expect(useTabsStore.getState().tabs).toHaveLength(3);
    expect(useTabsStore.getState().activeTabId).toBe(agendaId);

    store.openHome();
    expect(useTabsStore.getState().activeTabId).toBeNull();

    const reusedAgendaId = store.openTab({
      kind: "agenda",
      title: "Calendario",
    });
    expect(reusedAgendaId).toBe(agendaId);
    expect(useTabsStore.getState().tabs).toHaveLength(3);
    expect(useTabsStore.getState().activeTabId).toBe(agendaId);

    const newAgendaId = store.openTab({
      kind: "agenda",
      title: "Calendario",
      inNewTab: true,
    });
    expect(newAgendaId).not.toBe(agendaId);
    expect(useTabsStore.getState().tabs).toHaveLength(4);
    expect(useTabsStore.getState().activeTabId).toBe(newAgendaId);

    const homeResult = store.openTab({ kind: "home", title: "Inicio" });
    expect(homeResult).toBe("");
    expect(useTabsStore.getState().tabs).toHaveLength(4);
    expect(useTabsStore.getState().activeTabId).toBeNull();
  });

  it("leaves tabs empty and activeTabId null when closing the last open tab", () => {
    const store = useTabsStore.getState();

    const noteTabId = store.openTab({
      kind: "note",
      noteId: "01NOTE_ONLY",
      relPath: "Nota.md",
      title: "Nota",
    });
    store.closeTab(noteTabId);
    expect(useTabsStore.getState().tabs).toEqual([]);
    expect(useTabsStore.getState().activeTabId).toBeNull();
  });

  it("activates tabs by id and by index cleanly", () => {
    const store = useTabsStore.getState();
    const id1 = store.openTab({
      kind: "note",
      noteId: "01A",
      relPath: "A.md",
      title: "A",
    });
    const id2 = store.openTab({
      kind: "note",
      noteId: "01B",
      relPath: "B.md",
      title: "B",
    });

    store.activateTabByIndex(0);
    expect(useTabsStore.getState().activeTabId).toBe(id1);

    store.activateTabByIndex(1);
    expect(useTabsStore.getState().activeTabId).toBe(id2);

    store.activateTabByIndex(99);
    expect(useTabsStore.getState().activeTabId).toBe(id2);

    store.activateTab(id1);
    expect(useTabsStore.getState().activeTabId).toBe(id1);
  });

  it("supports discriminated note and calendarItem sidePeek and only renames note sidePeek", () => {
    const store = useTabsStore.getState();

    const firstId = store.openTab({
      kind: "note",
      noteId: "01NOTE_R",
      relPath: "Old.md",
      title: "Old",
    });
    const secondId = store.openTab({
      kind: "note",
      noteId: "01NOTE_R",
      relPath: "Old.md",
      title: "Old",
      inNewTab: true,
    });
    store.openSidePeek("01NOTE_R", { title: "Old", relPath: "Old.md" });

    store.updateTabForNoteRename("01NOTE_R", "New Title", "Folder/New Title.md");

    let state = useTabsStore.getState();
    expect(state.tabs.find((t) => t.id === firstId)).toMatchObject({
      title: "New Title",
      relPath: "Folder/New Title.md",
    });
    expect(state.tabs.find((t) => t.id === secondId)).toMatchObject({
      title: "New Title",
      relPath: "Folder/New Title.md",
    });
    expect(state.sidePeek).toEqual({
      kind: "note",
      noteId: "01NOTE_R",
      title: "New Title",
      relPath: "Folder/New Title.md",
    });

    store.openCalendarSidePeek("uid-1", { title: "Examen" });
    expect(useTabsStore.getState().sidePeek).toEqual({
      kind: "calendarItem",
      uid: "uid-1",
      title: "Examen",
    });

    store.updateTabForNoteRename("01NOTE_R", "Renamed Again", "New.md");
    state = useTabsStore.getState();
    expect(state.sidePeek).toEqual({
      kind: "calendarItem",
      uid: "uid-1",
      title: "Examen",
    });

    store.closeSidePeek();
    expect(useTabsStore.getState().sidePeek).toBeNull();
  });

  it("resetForVaultChange and reconcileTabs leave activeTabId null when no tabs remain", () => {
    const store = useTabsStore.getState();
    store.openTab({
      kind: "note",
      noteId: "01GONE",
      relPath: "Gone.md",
      title: "Gone",
    });
    store.openCalendarSidePeek("uid-cal", {
      occurrenceStart: "2026-12-22T10:00:00Z",
      title: "Clase",
    });

    store.reconcileTabs(new Map());
    expect(useTabsStore.getState().tabs).toEqual([]);
    expect(useTabsStore.getState().activeTabId).toBeNull();

    store.openTab({
      kind: "note",
      noteId: "01OLD",
      relPath: "Old.md",
      title: "Old",
    });
    store.resetForVaultChange();
    expect(useTabsStore.getState().tabs).toEqual([]);
    expect(useTabsStore.getState().activeTabId).toBeNull();
    expect(useTabsStore.getState().sidePeek).toBeNull();
  });
});
