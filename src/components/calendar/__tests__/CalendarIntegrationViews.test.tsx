import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";
import type {
  CalendarConfigState,
  CalendarDef,
  CalendarItemDetail,
  CalendarItemSummary,
  CalendarOccurrence,
  CalendarSearchHit,
  NoteDocument,
  NoteMeta,
  SearchHit,
} from "../../../lib/types";
import { useCalendarStore } from "../../../stores/calendarStore";
import { useTabsStore } from "../../../stores/tabsStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  getCalendarItem: vi.fn(),
  createCalendarItem: vi.fn(),
  updateCalendarItem: vi.fn(),
  deleteCalendarItem: vi.fn(),
  toggleTaskCompletion: vi.fn(),
  exportIcs: vi.fn(),
  searchCalendarItems: vi.fn(),
  listCalendars: vi.fn(),
  listCalendarOccurrences: vi.fn(),
  listUnscheduledTasks: vi.fn(),
  listOverdueTasks: vi.fn(),
  searchVault: vi.fn(),
  readNote: vi.fn(),
  saveNote: vi.fn(),
  saveAsset: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
  getBacklinks: vi.fn(),
  getNoteCalendarItems: vi.fn(),
  resolveVaultAssetUrl: vi.fn((src: string) => src),
}));

vi.mock("../../../lib/ipc", () => ({
  api: mocks,
  resolveVaultAssetUrl: mocks.resolveVaultAssetUrl,
}));

import { HomeBaseView } from "../../home/HomeBaseView";
import { CommandPalette } from "../../shell/CommandPalette";
import { SidePeekDrawer } from "../../shell/SidePeekDrawer";
import { CalendarItemSidePeek } from "../CalendarItemSidePeek";
import { detectRecurrencePreset } from "../RecurrenceBuilder";

function installDomGeometryMocks() {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (!document.elementFromPoint) {
    document.elementFromPoint = () => null;
  }
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const DOCENCIA_CAL: CalendarDef = {
  id: "docencia",
  name: "Docencia",
  color: "blue",
  visible: true,
  isDefault: true,
  description: "",
  sortOrder: 0,
  caldav: null,
};

const PERSONAL_CAL: CalendarDef = {
  id: "personal",
  name: "Personal",
  color: "green",
  visible: true,
  isDefault: false,
  description: "",
  sortOrder: 1,
  caldav: null,
};

const CAL_CONFIG: CalendarConfigState = {
  version: 1,
  defaultTimezone: "America/Mexico_City",
  displayTimezone: null,
  weekStartsOn: "monday",
  calendars: [DOCENCIA_CAL, PERSONAL_CAL],
};

const SAMPLE_NOTE_META: NoteMeta = {
  id: "note-origin-1",
  relPath: "Docencia/Clase 01.md",
  title: "Clase 01",
  icon: "📘",
  cover: null,
  tags: [],
  favorite: true,
  fullWidth: false,
  fontStyle: "sans",
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T00:00:00Z",
};

const SAMPLE_NOTE_DOC: NoteDocument = {
  meta: SAMPLE_NOTE_META,
  body: "Contenido de la nota",
};

function makeDetail(
  overrides: Partial<CalendarItemDetail> = {}
): CalendarItemDetail {
  return {
    uid: "item-1@flownotes.local",
    calendarId: "docencia",
    kind: "vevent",
    summary: "Seminario de Investigación",
    description: "Resumen",
    bodyMd: "Apuntes iniciales",
    descConflict: false,
    location: "Aula 204",
    url: "https://example.edu/seminario",
    dtstart: "2026-12-22T10:00:00",
    dtend: "2026-12-22T11:30:00",
    due: null,
    duration: null,
    allDay: false,
    timezone: "America/Mexico_City",
    status: "CONFIRMED",
    transp: "OPAQUE",
    priority: 0,
    percentComplete: null,
    completedAt: null,
    sequence: 1,
    recurrence: null,
    rdates: [],
    exdates: [],
    relatedToUid: null,
    sourceNoteId: "note-origin-1",
    categories: ["Docencia"],
    colorOverride: null,
    alarms: [{ trigger: "-PT15M", relatedEnd: false, description: null }],
    overrides: [],
    childTasks: [],
    linkedNotes: [
      {
        noteId: "note-origin-1",
        relPath: "Docencia/Clase 01.md",
        title: "Clase 01",
        role: "source",
      },
      {
        noteId: "note-ref-2",
        relPath: "Referencias/Plan.md",
        title: "Plan Anual",
        role: "mention",
      },
    ],
    ...overrides,
  };
}

function makeTaskSummary(
  overrides: Partial<CalendarItemSummary> = {}
): CalendarItemSummary {
  return {
    uid: "task-child-1@flownotes.local",
    calendarId: "docencia",
    kind: "vtodo",
    summary: "Preparar diapositivas",
    dtstart: null,
    dtend: null,
    due: "2026-12-22",
    allDay: true,
    timezone: null,
    status: "NEEDS-ACTION",
    priority: 5,
    isRecurring: false,
    relatedToUid: "item-1@flownotes.local",
    sourceNoteId: null,
    categories: [],
    colorOverride: null,
    overdueOccurrenceStart: null,
    missedCount: 0,
    ...overrides,
  };
}

beforeEach(() => {
  installDomGeometryMocks();
  vi.clearAllMocks();
  mocks.listCalendars.mockResolvedValue(CAL_CONFIG);
  mocks.listCalendarOccurrences.mockResolvedValue([]);
  mocks.listUnscheduledTasks.mockResolvedValue([]);
  mocks.listOverdueTasks.mockResolvedValue([]);
  mocks.getVaultTree.mockResolvedValue([]);
  mocks.listRecentNotes.mockResolvedValue([SAMPLE_NOTE_META]);
  mocks.listFavorites.mockResolvedValue([SAMPLE_NOTE_META]);
  mocks.listTags.mockResolvedValue([
    { id: "t1", name: "Docencia", color: "blue" },
    { id: "t2", name: "Urgente", color: "red" },
  ]);
  mocks.readNote.mockResolvedValue(SAMPLE_NOTE_DOC);
  mocks.getBacklinks.mockResolvedValue([]);
  mocks.getNoteCalendarItems.mockResolvedValue({
    noteId: "note-origin-1",
    tasks: [],
    events: [],
    linked: [],
  });
  mocks.exportIcs.mockResolvedValue("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
  mocks.searchCalendarItems.mockResolvedValue([]);
  mocks.searchVault.mockResolvedValue([]);
  mocks.deleteCalendarItem.mockResolvedValue(undefined);

  useWorkspaceStore.setState({
    vault: {
      name: "Mi Vault",
      path: "/tmp/vault",
      noteCount: 2,
      needsRebuild: false,
    },
    tree: [],
    recents: [SAMPLE_NOTE_META],
    favorites: [SAMPLE_NOTE_META],
    tags: [
      { id: "t1", name: "Docencia", color: "blue" },
      { id: "t2", name: "Urgente", color: "red" },
    ],
    activeNote: null,
    isLoading: false,
    isSaving: false,
    isDirty: false,
    externalConflict: false,
    error: null,
    toasts: [],
  });
  useTabsStore.setState({
    tabs: [],
    activeTabId: null,
    sidePeek: null,
  });
  useCalendarStore.setState({
    config: CAL_CONFIG,
    calendars: [DOCENCIA_CAL, PERSONAL_CAL],
    occurrences: [],
    unscheduledTasks: [],
    overdueTasks: [],
    itemsByUidCache: {},
    activeView: "week",
    anchorDate: "2026-12-22",
    rangeStart: null,
    rangeEnd: null,
    listExtraDays: 0,
    query: "",
    kindFilter: "all",
    hideCompleted: false,
    quickCreate: { isOpen: false },
    isLoading: false,
    error: null,
    vaultEpoch: 0,
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("detectRecurrencePreset with rawRrule from Rust parser", () => {
  it("maps simple Rust-parsed rawRrule strings back to presets and keeps unsupported tokens CUSTOM", () => {
    expect(
      detectRecurrencePreset({
        frequency: "DAILY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: "FREQ=DAILY",
      })
    ).toBe("DAILY");

    expect(
      detectRecurrencePreset({
        frequency: "WEEKLY",
        interval: 1,
        daysOfWeek: ["MO", "TU", "WE", "TH", "FR"],
        until: null,
        count: null,
        rawRrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      })
    ).toBe("WORKDAYS");

    expect(
      detectRecurrencePreset({
        frequency: "MONTHLY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: "FREQ=MONTHLY;BYMONTHDAY=15",
      })
    ).toBe("CUSTOM");

    expect(
      detectRecurrencePreset({
        frequency: "WEEKLY",
        interval: 1,
        daysOfWeek: ["MO"],
        until: null,
        count: null,
        rawRrule: "FREQ=WEEKLY;BYDAY=MO;WKST=SU",
      })
    ).toBe("CUSTOM");
  });
});

describe("CalendarItemSidePeek", () => {
  it("editing a later VTODO occurrence title leaves its dates and rule untouched", async () => {
    const recurring = makeDetail({
      kind: "vtodo", status: "NEEDS-ACTION", allDay: true,
      dtstart: "2026-12-01", due: "2026-12-02", dtend: null,
      recurrence: { frequency: "WEEKLY", interval: 1, count: null, until: null, daysOfWeek: [], rawRrule: null },
    });
    mocks.getCalendarItem.mockResolvedValue(recurring);
    mocks.updateCalendarItem.mockResolvedValue(recurring);
    render(<CalendarItemSidePeek uid={recurring.uid} occurrenceStart="2026-12-08" onClose={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText(ES.sidePeek.calendar.titlePlaceholder), { target: { value: "Tutoría" } });
    fireEvent.click(screen.getByRole("button", { name: ES.common.save }));
    const dialog = await screen.findByRole("dialog", { name: ES.recurrence.scopeModal.editTitle });
    fireEvent.click(within(dialog).getByRole("button", { name: ES.recurrence.scopeModal.confirm }));
    await waitFor(() => expect(mocks.updateCalendarItem).toHaveBeenCalledWith({
      uid: recurring.uid, summary: "Tutoría", scope: "this", occurrenceStart: "2026-12-08",
    }));
  });

  it("renders DUE, optional DTSTART, and duration for VTODO, keeping dtend: null on save", async () => {
    const taskDetail = makeDetail({
      uid: "vtodo-1@flownotes.local",
      kind: "vtodo",
      summary: "Revisar exámenes",
      due: "2026-12-23T18:00:00",
      dtstart: "2026-12-23T16:00:00",
      dtend: null,
      duration: "PT60M",
      status: "NEEDS-ACTION",
      childTasks: [],
    });
    mocks.getCalendarItem.mockResolvedValue(taskDetail);
    mocks.updateCalendarItem.mockResolvedValue({
      ...taskDetail,
      duration: "PT45M",
      dtend: null,
    });

    render(
      <CalendarItemSidePeek uid="vtodo-1@flownotes.local" onClose={vi.fn()} />
    );

    const dueDateInput = await screen.findByLabelText(
      `${ES.sidePeek.calendar.dueLabel} (fecha)`
    );
    expect(dueDateInput).toHaveValue("2026-12-23");

    const startDateInput = screen.getByLabelText(
      `${ES.sidePeek.calendar.scheduledStartLabel} (fecha)`
    );
    expect(startDateInput).toHaveValue("2026-12-23");

    const durationInput = screen.getByLabelText(
      ES.sidePeek.calendar.durationLabel
    );
    expect(durationInput).toHaveValue(60);

    fireEvent.change(durationInput, { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: ES.common.save }));

    await waitFor(() => {
      expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          uid: "vtodo-1@flownotes.local",
          dtend: null,
          duration: "PT45M",
          due: "2026-12-23T18:00:00",
          dtstart: "2026-12-23T16:00:00",
        })
      );
    });
  });

  it("lists child tasks in VEVENT mode, toggles completion, adds a child task with relatedToUid, and renders linked notes with Origen badge", async () => {
    const child = makeTaskSummary();
    const createdChild = makeDetail({
      uid: "task-child-2@flownotes.local",
      kind: "vtodo",
      summary: "Imprimir lista",
      relatedToUid: "item-1@flownotes.local",
      due: null,
      dtstart: null,
      dtend: null,
      allDay: true,
      status: "NEEDS-ACTION",
      childTasks: [],
      linkedNotes: [],
    });
    const eventDetail = makeDetail({
      descConflict: true,
      childTasks: [child],
    });
    mocks.getCalendarItem.mockResolvedValue(eventDetail);
    mocks.createCalendarItem.mockResolvedValue(createdChild);
    mocks.toggleTaskCompletion.mockResolvedValue({
      item: { ...createdChild, uid: child.uid, status: "COMPLETED" },
      notePatch: null,
      nextOccurrenceStart: null,
    });

    render(
      <CalendarItemSidePeek uid="item-1@flownotes.local" onClose={vi.fn()} />
    );

    expect(
      await screen.findByText(ES.sidePeek.calendar.childTasksTitle)
    ).toBeInTheDocument();
    expect(
      screen.getByText(ES.sidePeek.calendar.descConflictNotice)
    ).toBeInTheDocument();
    expect(screen.getByText("Preparar diapositivas")).toBeInTheDocument();

    // Linked notes highlight origin
    expect(
      screen.getByText(ES.sidePeek.calendar.linkedNotesTitle)
    ).toBeInTheDocument();
    expect(
      screen.getByText(ES.sidePeek.calendar.sourceNoteBadge)
    ).toBeInTheDocument();

    // Click origin note opens note tab
    fireEvent.click(screen.getByRole("button", { name: /Clase 01/i }));
    expect(useTabsStore.getState().tabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "note",
          noteId: "note-origin-1",
        }),
      ])
    );

    // Toggle existing child task checkbox
    const childCheckbox = screen.getByRole("checkbox", {
      name: /Preparar diapositivas/i,
    });
    fireEvent.click(childCheckbox);
    await waitFor(() => {
      expect(mocks.toggleTaskCompletion).toHaveBeenCalledWith(
        child.uid,
        null,
        true
      );
    });

    // Inline add child task
    const addInput = screen.getByPlaceholderText(
      ES.sidePeek.calendar.childTaskPlaceholder
    );
    fireEvent.change(addInput, { target: { value: "Imprimir lista" } });
    fireEvent.click(
      screen.getByRole("button", { name: ES.sidePeek.calendar.addChildTask })
    );

    await waitFor(() => {
      expect(mocks.createCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          calendarId: "docencia",
          kind: "vtodo",
          summary: "Imprimir lista",
          relatedToUid: "item-1@flownotes.local",
        })
      );
    });
  });

  it("opens RecurrenceScopeModal with rruleChanged warning when saving changes on a recurring item, and debounces bodyMd without calling saveNote", async () => {
    const recurringDetail = makeDetail({
      uid: "rec-1@flownotes.local",
      recurrence: {
        frequency: "DAILY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: "FREQ=DAILY",
      },
    });
    mocks.getCalendarItem.mockResolvedValue(recurringDetail);
    mocks.updateCalendarItem.mockResolvedValue(recurringDetail);

    const { container } = render(
      <CalendarItemSidePeek
        uid="rec-1@flownotes.local"
        occurrenceStart="2026-12-22T10:00:00"
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    // No PageHeader or BacklinksPanel in bodyOnly mode
    expect(
      screen.queryByLabelText(ES.editor.titleLabel)
    ).not.toBeInTheDocument();
    expect(screen.queryByText(ES.editor.backlinks)).not.toBeInTheDocument();

    // Rust FREQ=DAILY rawRrule should render as preset DAILY ("Cada día"), not CUSTOM
    const presetSelect = screen.getByLabelText(ES.recurrence.label);
    expect(presetSelect).toHaveValue("DAILY");

    // Edit bodyMd -> debounced 400ms updateCalendarItem({ bodyMd }) without calling saveNote
    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;
    vi.useFakeTimers();

    await act(async () => {
      editor.commands.insertContent(" + nota extra");
    });
    expect(mocks.updateCalendarItem).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(420);
      await Promise.resolve();
    });

    expect(mocks.saveNote).not.toHaveBeenCalled();
    expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "rec-1@flownotes.local",
        bodyMd: expect.stringContaining("+ nota extra"),
      })
    );

    vi.useRealTimers();
    mocks.updateCalendarItem.mockClear();

    // Change recurrence frequency -> save triggers RecurrenceScopeModal with rruleChangeWarning
    fireEvent.change(presetSelect, { target: { value: "WEEKLY" } });
    fireEvent.click(screen.getByRole("button", { name: ES.common.save }));

    const scopeDialog = await screen.findByRole("dialog", {
      name: ES.recurrence.scopeModal.editTitle,
    });
    expect(
      within(scopeDialog).getByText(
        ES.recurrence.scopeModal.rruleChangeWarning
      )
    ).toBeInTheDocument();

    fireEvent.click(
      within(scopeDialog).getByRole("radio", {
        name: new RegExp(ES.recurrence.scopeModal.followingOption),
      })
    );
    fireEvent.click(
      within(scopeDialog).getByRole("button", {
        name: ES.recurrence.scopeModal.confirm,
      })
    );

    await waitFor(() => {
      expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          uid: "rec-1@flownotes.local",
          scope: "following",
          occurrenceStart: "2026-12-22T10:00:00",
          recurrence: expect.objectContaining({ frequency: "WEEKLY" }),
        })
      );
    });
  });

  it("dispatches SidePeekDrawer calendarItem and lets nested RecurrenceScopeModal win Escape", async () => {
    const recurringDetail = makeDetail({
      uid: "rec-esc@flownotes.local",
      recurrence: {
        frequency: "DAILY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: "FREQ=DAILY",
      },
    });
    mocks.getCalendarItem.mockResolvedValue(recurringDetail);
    useTabsStore
      .getState()
      .openCalendarSidePeek("rec-esc@flownotes.local", { title: "Reunión" });

    render(<SidePeekDrawer />);

    expect(
      await screen.findByDisplayValue("Seminario de Investigación")
    ).toBeInTheDocument();

    // Open delete scope modal
    fireEvent.click(
      screen.getByRole("button", { name: ES.sidePeek.calendar.deleteItem })
    );
    expect(
      await screen.findByRole("dialog", {
        name: ES.recurrence.scopeModal.deleteTitle,
      })
    ).toBeInTheDocument();

    // First Escape closes modal only, SidePeekDrawer stays open
    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", {
        name: ES.recurrence.scopeModal.deleteTitle,
      })
    ).not.toBeInTheDocument();
    expect(useTabsStore.getState().sidePeek).not.toBeNull();

    // Second Escape closes SidePeekDrawer
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useTabsStore.getState().sidePeek).toBeNull();
  });

  it("exports .ics and deletes recurring item via RecurrenceScopeModal closing Side Peek", async () => {
    const createObjectURL = vi.fn(() => "blob:mock-ics");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    const recurringDetail = makeDetail({
      uid: "rec-del@flownotes.local",
      recurrence: {
        frequency: "WEEKLY",
        interval: 1,
        daysOfWeek: ["MO"],
        until: null,
        count: null,
        rawRrule: "FREQ=WEEKLY;BYDAY=MO",
      },
    });
    mocks.getCalendarItem.mockResolvedValue(recurringDetail);
    const onClose = vi.fn();

    render(
      <CalendarItemSidePeek
        uid="rec-del@flownotes.local"
        occurrenceStart="2026-12-22T10:00:00"
        onClose={onClose}
      />
    );

    await screen.findByDisplayValue("Seminario de Investigación");

    fireEvent.click(
      screen.getByRole("button", { name: ES.sidePeek.calendar.exportIcs })
    );
    await waitFor(() => {
      expect(mocks.exportIcs).toHaveBeenCalledWith(
        undefined,
        "rec-del@flownotes.local"
      );
      expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(
      screen.getByRole("button", { name: ES.sidePeek.calendar.deleteItem })
    );
    const dialog = await screen.findByRole("dialog", {
      name: ES.recurrence.scopeModal.deleteTitle,
    });
    fireEvent.click(
      within(dialog).getByRole("radio", {
        name: new RegExp(ES.recurrence.scopeModal.allOption),
      })
    );
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: ES.recurrence.scopeModal.confirm,
      })
    );

    await waitFor(() => {
      expect(mocks.deleteCalendarItem).toHaveBeenCalledWith(
        "rec-del@flownotes.local",
        "all",
        "2026-12-22T10:00:00"
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    clickSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("flushes dirty debounced bodyMd strictly to item A when switching Side Peek to item B", async () => {
    const detailA = makeDetail({
      uid: "switch-a@flownotes.local",
      summary: "Evento A",
      bodyMd: "Texto A",
    });
    const detailB = makeDetail({
      uid: "switch-b@flownotes.local",
      summary: "Evento B",
      bodyMd: "Texto B",
    });
    mocks.getCalendarItem.mockImplementation(async (id: string) =>
      id === detailA.uid ? detailA : detailB
    );
    mocks.updateCalendarItem.mockResolvedValue(detailA);

    const { container, rerender } = render(
      <CalendarItemSidePeek uid={detailA.uid} onClose={vi.fn()} />
    );

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    vi.useFakeTimers();
    await act(async () => {
      editor.commands.insertContent(" + dirtyA");
    });
    expect(mocks.updateCalendarItem).not.toHaveBeenCalled();

    // Immediately switch to item B before the 400ms debounce timer fires
    await act(async () => {
      rerender(<CalendarItemSidePeek uid={detailB.uid} onClose={vi.fn()} />);
      await Promise.resolve();
    });

    expect(mocks.updateCalendarItem).toHaveBeenCalledTimes(1);
    expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "switch-a@flownotes.local",
        bodyMd: expect.stringContaining("+ dirtyA"),
      })
    );
  });

  it("disables kind conversion when linked notes or child tasks exist and rolls back on failed deleteItem during conversion", async () => {
    const linkedDetail = makeDetail({
      uid: "linked-kind@flownotes.local",
      childTasks: [makeTaskSummary()],
    });
    mocks.getCalendarItem.mockResolvedValueOnce(linkedDetail);

    const view1 = render(
      <CalendarItemSidePeek uid={linkedDetail.uid} onClose={vi.fn()} />
    );

    expect(
      await screen.findByText(ES.sidePeek.calendar.kindLockedHint)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: ES.sidePeek.calendar.taskTitle })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: ES.sidePeek.calendar.eventTitle })
    ).toBeDisabled();
    view1.unmount();

    // Unlinked item allows conversion, sends latest bodyMd, and rolls back created item if old delete fails
    const plainDetail = makeDetail({
      uid: "plain-kind@flownotes.local",
      kind: "vevent",
      sourceNoteId: null,
      linkedNotes: [],
      childTasks: [],
      bodyMd: "Base",
    });
    const convertedCreated = makeDetail({
      uid: "converted-new@flownotes.local",
      kind: "vtodo",
      sourceNoteId: null,
      linkedNotes: [],
      childTasks: [],
    });
    mocks.getCalendarItem.mockResolvedValueOnce(plainDetail);
    mocks.createCalendarItem.mockResolvedValueOnce(convertedCreated);
    mocks.deleteCalendarItem
      .mockRejectedValueOnce(new Error("disk busy"))
      .mockResolvedValueOnce(undefined);

    useTabsStore
      .getState()
      .openCalendarSidePeek(plainDetail.uid, { title: plainDetail.summary });

    const { container } = render(
      <CalendarItemSidePeek uid={plainDetail.uid} onClose={vi.fn()} />
    );

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const taskBtn = screen.getByRole("button", {
      name: ES.sidePeek.calendar.taskTitle,
    });
    expect(taskBtn).not.toBeDisabled();

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;
    await act(async () => {
      editor.commands.insertContent(" + convert-body");
    });

    fireEvent.click(taskBtn);
    fireEvent.click(screen.getByRole("button", { name: ES.common.save }));

    await waitFor(() => {
      expect(mocks.createCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "vtodo",
          bodyMd: expect.stringContaining("+ convert-body"),
        })
      );
      expect(mocks.deleteCalendarItem).toHaveBeenNthCalledWith(
        1,
        "plain-kind@flownotes.local",
        undefined,
        undefined
      );
      expect(mocks.deleteCalendarItem).toHaveBeenNthCalledWith(
        2,
        "converted-new@flownotes.local",
        undefined,
        undefined
      );
    });

    // Side Peek stays on the original UID and shows an error toast instead of saveSuccess
    expect(useTabsStore.getState().sidePeek).toEqual(
      expect.objectContaining({ uid: "plain-kind@flownotes.local" })
    );
    expect(useWorkspaceStore.getState().toasts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: ES.sidePeek.calendar.kindConvertDeleteError,
          variant: "error",
        }),
      ])
    );
    expect(useWorkspaceStore.getState().toasts).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: ES.sidePeek.calendar.saveSuccess }),
      ])
    );
  });

  it("cancels pending debounced bodyMd flush before delete so deleted UID is never updated", async () => {
    const detail = makeDetail({
      uid: "del-race@flownotes.local",
      recurrence: null,
      bodyMd: "Original",
    });
    mocks.getCalendarItem.mockResolvedValue(detail);
    mocks.deleteCalendarItem.mockResolvedValue(undefined);
    const onClose = vi.fn();

    const { container, unmount } = render(
      <CalendarItemSidePeek uid={detail.uid} onClose={onClose} />
    );

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    vi.useFakeTimers();
    await act(async () => {
      editor.commands.insertContent(" + doomed-edit");
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: ES.sidePeek.calendar.deleteItem })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.deleteCalendarItem).toHaveBeenCalledWith(
      "del-race@flownotes.local",
      undefined,
      undefined
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    // Unmount and advance past 400ms debounce window
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });

    expect(mocks.updateCalendarItem).not.toHaveBeenCalled();
  });

  it("includes latest typed bodyMd on structural/descConflict save within 400ms without firing a duplicate timer save", async () => {
    const conflictDetail = makeDetail({
      uid: "conflict-save@flownotes.local",
      descConflict: true,
      bodyMd: "Inicial",
    });
    mocks.getCalendarItem.mockResolvedValue(conflictDetail);
    mocks.updateCalendarItem.mockImplementation(async (input) => ({
      ...conflictDetail,
      bodyMd: input.bodyMd ?? conflictDetail.bodyMd,
      summary: input.summary ?? conflictDetail.summary,
      descConflict: false,
    }));

    const { container } = render(
      <CalendarItemSidePeek uid={conflictDetail.uid} onClose={vi.fn()} />
    );

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.change(
        screen.getByLabelText(ES.sidePeek.calendar.titlePlaceholder),
        { target: { value: "Título Nuevo" } }
      );
      editor.commands.insertContent(" + reciente");
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ES.common.save }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.updateCalendarItem).toHaveBeenCalledTimes(1);
    expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "conflict-save@flownotes.local",
        summary: "Título Nuevo",
        bodyMd: expect.stringContaining("+ reciente"),
      })
    );

    // Timer must have been cancelled so no second duplicate update fires
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });
    expect(mocks.updateCalendarItem).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".ProseMirror")?.textContent).toContain(
      "+ reciente"
    );
  });

  it("updates Side Peek to the new split series UID when scope='following' returns a different updated.uid", async () => {
    const recurringDetail = makeDetail({
      uid: "series-old@flownotes.local",
      recurrence: {
        frequency: "WEEKLY",
        interval: 1,
        daysOfWeek: ["TU"],
        until: null,
        count: null,
        rawRrule: "FREQ=WEEKLY;BYDAY=TU",
      },
    });
    const splitDetail = makeDetail({
      uid: "series-new@flownotes.local",
      summary: "Seminario Dividido",
      dtstart: "2026-12-29T10:00:00",
      recurrence: recurringDetail.recurrence,
    });
    mocks.getCalendarItem.mockImplementation(async (id: string) =>
      id === splitDetail.uid ? splitDetail : recurringDetail
    );
    mocks.updateCalendarItem.mockResolvedValue(splitDetail);

    useTabsStore.getState().openCalendarSidePeek(recurringDetail.uid, {
      title: recurringDetail.summary,
      occurrenceStart: "2026-12-29T10:00:00",
    });

    render(
      <CalendarItemSidePeek
        uid={recurringDetail.uid}
        occurrenceStart="2026-12-29T10:00:00"
        onClose={vi.fn()}
      />
    );

    const titleInput = await screen.findByDisplayValue(
      "Seminario de Investigación"
    );
    fireEvent.change(titleInput, { target: { value: "Seminario Dividido" } });
    fireEvent.click(screen.getByRole("button", { name: ES.common.save }));

    const dialog = await screen.findByRole("dialog", {
      name: ES.recurrence.scopeModal.editTitle,
    });
    fireEvent.click(
      within(dialog).getByRole("radio", {
        name: new RegExp(ES.recurrence.scopeModal.followingOption),
      })
    );
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: ES.recurrence.scopeModal.confirm,
      })
    );

    await waitFor(() => {
      expect(useTabsStore.getState().sidePeek).toEqual({
        kind: "calendarItem",
        uid: "series-new@flownotes.local",
        title: "Seminario Dividido",
        occurrenceStart: "2026-12-29T10:00:00",
      });
    });
  });

  it("portals RecurrenceScopeModal into document.body outside SidePeekDrawer's transformed section", async () => {
    const recurringDetail = makeDetail({
      uid: "portal-check@flownotes.local",
      recurrence: {
        frequency: "DAILY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: "FREQ=DAILY",
      },
    });
    mocks.getCalendarItem.mockResolvedValue(recurringDetail);
    useTabsStore
      .getState()
      .openCalendarSidePeek(recurringDetail.uid, { title: "Reunión" });

    const { container } = render(<SidePeekDrawer />);
    await screen.findByDisplayValue("Seminario de Investigación");

    fireEvent.click(
      screen.getByRole("button", { name: ES.sidePeek.calendar.deleteItem })
    );

    const scopeDialog = await screen.findByRole("dialog", {
      name: ES.recurrence.scopeModal.deleteTitle,
    });
    const drawerSection = container.querySelector("section");
    expect(drawerSection).not.toBeNull();
    expect(drawerSection!.contains(scopeDialog)).toBe(false);
    expect(scopeDialog.parentElement).toBe(document.body);

    // Clicking the modal backdrop cancels ONLY the modal; SidePeek stays open
    fireEvent.click(scopeDialog);
    expect(
      screen.queryByRole("dialog", {
        name: ES.recurrence.scopeModal.deleteTitle,
      })
    ).not.toBeInTheDocument();
    expect(useTabsStore.getState().sidePeek).not.toBeNull();
  });

  it("preserves in-flight body autosave during descConflict save and kind conversion", async () => {
    let resolveAutosave!: (val: CalendarItemDetail) => void;
    const conflictDetail = makeDetail({
      uid: "inflight-conflict@flownotes.local",
      descConflict: true,
      bodyMd: "Inicial",
    });
    mocks.getCalendarItem.mockResolvedValueOnce(conflictDetail);
    mocks.updateCalendarItem
      .mockImplementationOnce(
        () =>
          new Promise<CalendarItemDetail>((resolve) => {
            resolveAutosave = resolve;
          })
      )
      .mockImplementationOnce(async (input) => ({
        ...conflictDetail,
        bodyMd: input.bodyMd ?? conflictDetail.bodyMd,
        descConflict: false,
      }));

    const view1 = render(
      <CalendarItemSidePeek uid={conflictDetail.uid} onClose={vi.fn()} />
    );
    await waitFor(() => {
      expect(view1.container.querySelector(".ProseMirror")).toBeInTheDocument();
    });
    const editor1 = (
      view1.container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    vi.useFakeTimers();
    await act(async () => {
      editor1.commands.insertContent(" + en vuelo");
    });
    await act(async () => {
      vi.advanceTimersByTime(420);
      await Promise.resolve();
    });
    expect(mocks.updateCalendarItem).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ES.common.save }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.updateCalendarItem).toHaveBeenCalledTimes(2);
    expect(mocks.updateCalendarItem).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        uid: "inflight-conflict@flownotes.local",
        bodyMd: expect.stringContaining("+ en vuelo"),
      })
    );
    await act(async () => {
      resolveAutosave({
        ...conflictDetail,
        bodyMd: "Inicial + en vuelo",
        descConflict: false,
      });
      await Promise.resolve();
    });
    view1.unmount();

    // Kind conversion while an autosave IPC is still in flight must forward the in-flight bodyMd.
    vi.useRealTimers();
    mocks.updateCalendarItem.mockReset();
    let resolveConvertAutosave!: (val: CalendarItemDetail) => void;
    const plainDetail = makeDetail({
      uid: "inflight-convert@flownotes.local",
      kind: "vevent",
      sourceNoteId: null,
      linkedNotes: [],
      childTasks: [],
      bodyMd: "Base",
    });
    mocks.getCalendarItem.mockResolvedValueOnce(plainDetail);
    mocks.updateCalendarItem.mockImplementationOnce(
      () =>
        new Promise<CalendarItemDetail>((resolve) => {
          resolveConvertAutosave = resolve;
        })
    );
    mocks.createCalendarItem.mockResolvedValueOnce(
      makeDetail({
        uid: "inflight-converted@flownotes.local",
        kind: "vtodo",
        sourceNoteId: null,
        linkedNotes: [],
        childTasks: [],
        bodyMd: "Base + convert-inflight",
      })
    );

    const view2 = render(
      <CalendarItemSidePeek uid={plainDetail.uid} onClose={vi.fn()} />
    );
    await waitFor(() => {
      expect(view2.container.querySelector(".ProseMirror")).toBeInTheDocument();
    });
    const editor2 = (
      view2.container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    vi.useFakeTimers();
    await act(async () => {
      editor2.commands.insertContent(" + convert-inflight");
    });
    await act(async () => {
      vi.advanceTimersByTime(420);
      await Promise.resolve();
    });
    expect(mocks.updateCalendarItem).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: ES.sidePeek.calendar.taskTitle })
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ES.common.save }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.createCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "vtodo",
        bodyMd: expect.stringContaining("+ convert-inflight"),
      })
    );
    await act(async () => {
      resolveConvertAutosave({
        ...plainDetail,
        bodyMd: "Base + convert-inflight",
      });
      await Promise.resolve();
    });
  });
});

describe("HomeBaseView live agenda and pending tasks", () => {
  it("renders today/7-day occurrences and pending tasks, toggles checkbox, opens Side Peek, and navigates to Calendar", async () => {
    const today = getLocalTodayIso();
    const todayOcc: CalendarOccurrence = {
      uid: "home-task-1@flownotes.local",
      calendarId: "docencia",
      kind: "vtodo",
      summary: "Calificar tarea 3",
      description: "",
      location: null,
      url: null,
      occurrenceStart: `${today}T10:00:00`,
      start: `${today}T10:00:00`,
      end: null,
      due: `${today}T10:00:00`,
      allDay: false,
      timezone: "America/Mexico_City",
      status: "NEEDS-ACTION",
      priority: 1,
      percentComplete: null,
      isRecurring: false,
      isOverride: false,
      relatedToUid: null,
      sourceNoteId: null,
      categories: [],
      colorOverride: null,
      transp: null,
      completedAt: null,
      alarms: [],
    };
    const unscheduled: CalendarItemSummary = makeTaskSummary({
      uid: "home-unsched-1@flownotes.local",
      summary: "Ordenar bibliografía",
      due: null,
      relatedToUid: null,
    });

    mocks.listCalendarOccurrences.mockResolvedValue([todayOcc]);
    mocks.listUnscheduledTasks.mockResolvedValue([unscheduled]);
    mocks.listOverdueTasks.mockResolvedValue([]);
    mocks.toggleTaskCompletion.mockResolvedValue({
      item: makeDetail({
        uid: todayOcc.uid,
        kind: "vtodo",
        summary: todayOcc.summary,
        status: "COMPLETED",
      }),
      notePatch: null,
      nextOccurrenceStart: null,
    });

    const onOpenCalendar = vi.fn();
    const onOpenQuickCreate = vi.fn();

    render(
      <HomeBaseView
        vaultName="Mi Vault"
        recents={[SAMPLE_NOTE_META]}
        favorites={[SAMPLE_NOTE_META]}
        onCreateNote={vi.fn()}
        onOpenNote={vi.fn()}
        onOpenCalendar={onOpenCalendar}
        onOpenQuickCreate={onOpenQuickCreate}
      />
    );

    expect(
      await screen.findByText(ES.calendar.home.sectionTitle)
    ).toBeInTheDocument();
    expect(
      screen.getByText(ES.calendar.home.pendingTasksTitle)
    ).toBeInTheDocument();
    expect(await screen.findByText("Calificar tarea 3")).toBeInTheDocument();
    expect(screen.getByText("Ordenar bibliografía")).toBeInTheDocument();
    // Favorites / recents intact
    expect(screen.getAllByText("Clase 01").length).toBeGreaterThan(0);

    // Toggle task checkbox
    const checkbox = screen.getByRole("checkbox", {
      name: /Calificar tarea 3/i,
    });
    fireEvent.click(checkbox);
    await waitFor(() => {
      expect(mocks.toggleTaskCompletion).toHaveBeenCalledWith(
        todayOcc.uid,
        todayOcc.occurrenceStart,
        true
      );
    });

    // Click item opens Side Peek
    fireEvent.click(screen.getByText("Ordenar bibliografía"));
    expect(useTabsStore.getState().sidePeek).toEqual({
      kind: "calendarItem",
      uid: unscheduled.uid,
      title: unscheduled.summary,
    });

    // Click "+ Evento / Tarea"
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(ES.calendar.home.newEventOrTask, "i") })
    );
    expect(onOpenQuickCreate).toHaveBeenCalledTimes(1);

    // Click "Ver calendario →"
    fireEvent.click(
      screen.getByRole("button", { name: ES.calendar.home.viewCalendar })
    );
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);
  });
});

describe("CommandPalette calendar search", () => {
  it("queries searchCalendarItems(query, 10) in parallel with searchVault(query, 20), renders Calendario section, and opens Side Peek on Enter", async () => {
    vi.useFakeTimers();
    const noteHits: SearchHit[] = [
      {
        noteId: "n-1",
        relPath: "Notas/Seminario.md",
        title: "Notas del Seminario",
        icon: "📝",
        excerpt: "Apuntes",
      },
    ];
    const calHits: CalendarSearchHit[] = [
      {
        uid: "cal-hit-1@flownotes.local",
        calendarId: "docencia",
        kind: "vevent",
        summary: "Seminario Viernes",
        excerpt: "Aula 204",
        dtstart: "2026-12-25T11:00:00",
        due: null,
        allDay: false,
        status: "CONFIRMED",
        isRecurring: false,
        colorOverride: null,
      },
    ];
    mocks.searchVault.mockResolvedValue(noteHits);
    mocks.searchCalendarItems.mockResolvedValue(calHits);

    const onClose = vi.fn();
    render(<CommandPalette isOpen={true} onClose={onClose} />);

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.change(input, { target: { value: "seminario" } });

    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.searchVault).toHaveBeenCalledWith("seminario", 20);
    expect(mocks.searchCalendarItems).toHaveBeenCalledWith("seminario", 10);
    expect(
      screen.getByText(ES.calendar.search.sectionHeader)
    ).toBeInTheDocument();
    expect(screen.getByText("Seminario Viernes")).toBeInTheDocument();
    expect(screen.getByText("Docencia")).toBeInTheDocument();

    // Move past the 1 note hit to the calendar hit and press Enter
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(useTabsStore.getState().sidePeek).toEqual({
      kind: "calendarItem",
      uid: "cal-hit-1@flownotes.local",
      title: "Seminario Viernes",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("discards stale in-flight calendar search responses when query changes", async () => {
    vi.useFakeTimers();
    let resolveFirstCal!: (hits: CalendarSearchHit[]) => void;
    mocks.searchVault.mockResolvedValue([]);
    mocks.searchCalendarItems
      .mockImplementationOnce(
        () =>
          new Promise<CalendarSearchHit[]>((resolve) => {
            resolveFirstCal = resolve;
          })
      )
      .mockResolvedValueOnce([]);

    render(<CommandPalette isOpen={true} onClose={vi.fn()} />);

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.change(input, { target: { value: "viejo" } });
    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
    });

    fireEvent.change(input, { target: { value: "nuevo" } });
    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
    });

    await act(async () => {
      resolveFirstCal([
        {
          uid: "stale-uid",
          calendarId: "docencia",
          kind: "vevent",
          summary: "Resultado Obsoleto",
          excerpt: "",
          dtstart: "2026-12-25T09:00:00",
          due: null,
          allDay: false,
          status: "CONFIRMED",
          isRecurring: false,
          colorOverride: null,
        },
      ]);
      await Promise.resolve();
    });

    expect(screen.queryByText("Resultado Obsoleto")).not.toBeInTheDocument();
  });
});
