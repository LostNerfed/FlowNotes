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
} from "../../../lib/types";
import { useCalendarStore } from "../../../stores/calendarStore";
import { useTabsStore } from "../../../stores/tabsStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  listCalendars: vi.fn(),
  updateCalendarPreferences: vi.fn(),
  createCalendar: vi.fn(),
  updateCalendar: vi.fn(),
  deleteCalendar: vi.fn(),
  listCalendarOccurrences: vi.fn(),
  listUnscheduledTasks: vi.fn(),
  listOverdueTasks: vi.fn(),
  getCalendarItem: vi.fn(),
  createCalendarItem: vi.fn(),
  updateCalendarItem: vi.fn(),
  toggleTaskCompletion: vi.fn(),
  deleteCalendarItem: vi.fn(),
  importIcs: vi.fn(),
  exportIcs: vi.fn(),
}));

vi.mock("../../../lib/ipc", () => ({
  api: mocks,
}));

import { CalendarListView } from "../CalendarListView";
import { CalendarMonthView } from "../CalendarMonthView";
import { CalendarTasksPanel } from "../CalendarTasksPanel";
import { CalendarTimeGrid } from "../CalendarTimeGrid";
import { CalendarWorkspace } from "../CalendarWorkspace";
import {
  CALENDAR_DRAG_MIME,
  extractDatePart,
  extractTimeMinutes,
  HOUR_HEIGHT_PX,
  layoutOverlappingEvents,
} from "../layoutUtils";

const PERSONAL_CAL: CalendarDef = {
  id: "personal",
  name: "Personal",
  color: "green",
  visible: true,
  isDefault: true,
  description: "",
  sortOrder: 0,
  caldav: null,
};

const DOCENCIA_CAL: CalendarDef = {
  id: "docencia",
  name: "Docencia",
  color: "blue",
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
  calendars: [PERSONAL_CAL, DOCENCIA_CAL],
};

function makeOcc(overrides: Partial<CalendarOccurrence> = {}): CalendarOccurrence {
  return {
    uid: "occ-1@flownotes.local",
    calendarId: "docencia",
    kind: "vevent",
    summary: "Clase de Álgebra",
    description: "",
    location: null,
    url: null,
    occurrenceStart: "2026-12-22T09:00:00",
    start: "2026-12-22T09:00:00",
    end: "2026-12-22T10:00:00",
    due: null,
    allDay: false,
    timezone: "America/Mexico_City",
    status: "CONFIRMED",
    priority: 0,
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
    ...overrides,
  };
}

function makeSummary(
  overrides: Partial<CalendarItemSummary> = {}
): CalendarItemSummary {
  return {
    uid: "task-1@flownotes.local",
    calendarId: "personal",
    kind: "vtodo",
    summary: "Revisar bibliografía",
    dtstart: null,
    dtend: null,
    due: null,
    allDay: false,
    timezone: null,
    status: "NEEDS-ACTION",
    priority: 0,
    isRecurring: false,
    relatedToUid: null,
    sourceNoteId: null,
    categories: [],
    colorOverride: null,
    overdueOccurrenceStart: null,
    missedCount: 0,
    ...overrides,
  };
}

function makeDetail(
  overrides: Partial<CalendarItemDetail> = {}
): CalendarItemDetail {
  return {
    uid: "detail-1@flownotes.local",
    calendarId: "personal",
    kind: "vtodo",
    summary: "Detalle",
    description: "",
    bodyMd: "",
    descConflict: false,
    location: null,
    url: null,
    dtstart: null,
    dtend: null,
    due: null,
    duration: null,
    allDay: false,
    timezone: null,
    status: "NEEDS-ACTION",
    transp: null,
    priority: 0,
    percentComplete: null,
    completedAt: null,
    sequence: 1,
    recurrence: null,
    rdates: [],
    exdates: [],
    relatedToUid: null,
    sourceNoteId: null,
    categories: [],
    colorOverride: null,
    alarms: [],
    overrides: [],
    childTasks: [],
    linkedNotes: [],
    ...overrides,
  };
}

function createMockDataTransfer() {
  const store = new Map<string, string>();
  return {
    dropEffect: "move",
    effectAllowed: "all",
    get types() {
      return [...store.keys()];
    },
    setData: (type: string, value: string) => {
      store.set(type, value);
    },
    getData: (type: string) => store.get(type) ?? "",
    clearData: (type?: string) => {
      if (type) store.delete(type);
      else store.clear();
    },
  };
}

function assertNoOverlaps(
  blocks: ReturnType<typeof layoutOverlappingEvents>
) {
  for (let i = 0; i < blocks.length; i += 1) {
    for (let j = i + 1; j < blocks.length; j += 1) {
      const a = blocks[i];
      const b = blocks[j];
      const timeOverlap =
        a.startMinutes < b.endMinutes && b.startMinutes < a.endMinutes;
      if (!timeOverlap) continue;
      const aRight = a.leftPercent + a.widthPercent;
      const bRight = b.leftPercent + b.widthPercent;
      const horizOverlap = a.leftPercent < bRight - 1e-6 && b.leftPercent < aRight - 1e-6;
      expect(horizOverlap).toBe(false);
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listCalendars.mockResolvedValue(CAL_CONFIG);
  mocks.listCalendarOccurrences.mockResolvedValue([]);
  mocks.listUnscheduledTasks.mockResolvedValue([]);
  mocks.listOverdueTasks.mockResolvedValue([]);
  mocks.updateCalendarItem.mockResolvedValue(makeDetail());
  mocks.createCalendarItem.mockResolvedValue(makeDetail());
  mocks.toggleTaskCompletion.mockResolvedValue({
    item: makeDetail({ status: "COMPLETED" }),
    notePatch: null,
    nextOccurrenceStart: null,
  });

  useTabsStore.setState({ tabs: [], activeTabId: null, sidePeek: null });
  useWorkspaceStore.setState({ toasts: [], error: null });
  useCalendarStore.setState({
    config: CAL_CONFIG,
    calendars: [PERSONAL_CAL, DOCENCIA_CAL],
    occurrences: [],
    unscheduledTasks: [],
    overdueTasks: [],
    itemsByUidCache: {},
    activeView: "week",
    anchorDate: "2026-12-22",
    rangeStart: "2026-12-21",
    rangeEnd: "2026-12-27",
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
  cleanup();
});

describe("layoutOverlappingEvents", () => {
  it("packs 3 mutually overlapping events into 3 non-overlapping columns", () => {
    const result = layoutOverlappingEvents([
      { id: "c", startMinutes: 540, endMinutes: 660 },
      { id: "a", startMinutes: 540, endMinutes: 600 },
      { id: "b", startMinutes: 570, endMinutes: 630 },
    ]);

    expect(result).toHaveLength(3);
    for (const block of result) {
      expect(block.totalColumns).toBe(3);
      expect(block.widthPercent).toBeCloseTo(100 / 3, 5);
    }
    assertNoOverlaps(result);
    // Deterministic ordering: longest first when start times match
    const byId = new Map(result.map((b) => [b.id, b]));
    expect(byId.get("c")?.column).toBe(0);
    expect(byId.get("a")?.column).toBe(1);
    expect(byId.get("b")?.column).toBe(2);
  });

  it("reuses columns across non-overlapping members of a connected cluster (2 columns for 3 chained events)", () => {
    const result = layoutOverlappingEvents([
      { id: "e1", startMinutes: 600, endMinutes: 660 },
      { id: "e2", startMinutes: 630, endMinutes: 720 },
      { id: "e3", startMinutes: 690, endMinutes: 750 },
    ]);

    const byId = new Map(result.map((b) => [b.id, b]));
    expect(byId.get("e1")?.totalColumns).toBe(2);
    expect(byId.get("e2")?.totalColumns).toBe(2);
    expect(byId.get("e3")?.totalColumns).toBe(2);
    expect(byId.get("e1")?.column).toBe(0);
    expect(byId.get("e2")?.column).toBe(1);
    expect(byId.get("e3")?.column).toBe(0);
    assertNoOverlaps(result);
  });
});

describe("CalendarTimeGrid", () => {
  it("distinguishes VEVENT (3px bar), isolated VTODO (checkbox), and recurring VTODO (Repeat icon) and auto-scrolls to 07:00", () => {
    const vevent = makeOcc({
      uid: "evt-1",
      kind: "vevent",
      calendarId: "docencia",
      summary: "Cálculo I",
      start: "2026-12-22T08:00:00",
      end: "2026-12-22T10:00:00",
      isRecurring: false,
    });
    const isolatedTask = makeOcc({
      uid: "todo-iso",
      kind: "vtodo",
      calendarId: "personal",
      summary: "Entregar informe",
      start: "2026-12-22T11:00:00",
      end: "2026-12-22T12:00:00",
      due: "2026-12-25",
      relatedToUid: "evt-1",
      isRecurring: false,
    });
    const recurringTask = makeOcc({
      uid: "todo-rec",
      kind: "vtodo",
      calendarId: "personal",
      summary: "Publicar guía",
      occurrenceStart: "2026-12-22T14:00:00",
      start: "2026-12-22T14:00:00",
      end: "2026-12-22T15:00:00",
      due: null,
      isRecurring: true,
    });

    render(
      <CalendarTimeGrid
        mode="week"
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[vevent, isolatedTask, recurringTask]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const scrollContainer = screen.getByTestId("time-grid-scroll");
    expect(scrollContainer.scrollTop).toBe(7 * HOUR_HEIGHT_PX);

    // VEVENT has 3px left border bar in calendar accent color
    const eventCard = screen.getByTestId("calendar-block-evt-1");
    expect(eventCard.style.borderLeftWidth).toBe("3px");
    expect(eventCard.style.borderLeftColor).toContain("--color-blue-text");

    // Distinct DUE badge appears in the all-day/due tray for isolatedTask (due 2026-12-25)
    const dueMarker = screen.getByTestId("due-marker-todo-iso");
    expect(dueMarker).toHaveTextContent(ES.calendar.timeGrid.dueBadge);
    expect(dueMarker).toHaveTextContent("Entregar informe");

    // Isolated VTODO has interactive checkbox and related badge
    const isoCheckbox = screen.getByRole("checkbox", {
      name: /Entregar informe/,
    });
    fireEvent.click(isoCheckbox);
    expect(mocks.toggleTaskCompletion).toHaveBeenCalledWith(
      "todo-iso",
      isolatedTask.occurrenceStart,
      true
    );
    expect(
      within(screen.getByTestId("calendar-block-todo-iso")).getByLabelText(
        ES.sidePeek.calendar.parentEventLabel
      )
    ).toBeInTheDocument();

    // Recurring VTODO has Repeat icon AND completes only current occurrence
    const recBlock = screen.getByTestId("calendar-block-todo-rec");
    expect(
      within(recBlock).getByLabelText(ES.calendar.timeGrid.recurringLabel)
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Publicar guía/ })
    );
    expect(mocks.toggleTaskCompletion).toHaveBeenCalledWith(
      "todo-rec",
      "2026-12-22T14:00:00",
      true
    );
  });

  it("opens QuickCreatePopover when clicking an empty slot", () => {
    const onOpenQuickCreate = vi.fn();
    render(
      <CalendarTimeGrid
        mode="day"
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={onOpenQuickCreate}
      />
    );

    const slot = screen.getByTestId("time-slot-2026-12-22-10");
    fireEvent.click(slot);

    expect(onOpenQuickCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultKind: "vevent",
        date: "2026-12-22",
        startTime: "10:00",
        endTime: "11:00",
        allDay: false,
      }),
      expect.anything()
    );
  });

  it("time-blocks a dropped task with distinct DUE by setting dtstart + PT60M duration while preserving due", async () => {
    const taskWithDue = makeSummary({
      uid: "todo-due@flownotes.local",
      calendarId: "personal",
      summary: "Preparar examen",
      dtstart: null,
      due: "2026-12-25",
      allDay: true,
    });

    render(
      <div>
        <CalendarTasksPanel onRequestScopeAction={vi.fn()} />
        <CalendarTimeGrid
          mode="week"
          anchorDate="2026-12-22"
          weekStartsOn="monday"
          occurrences={[]}
          calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
          onRequestScopeAction={vi.fn()}
          onOpenQuickCreate={vi.fn()}
        />
      </div>
    );

    act(() => {
      useCalendarStore.setState({ unscheduledTasks: [], overdueTasks: [taskWithDue] });
    });

    const taskCard = await screen.findByTestId(
      "tasks-panel-item-todo-due@flownotes.local"
    );
    const dt = createMockDataTransfer();
    fireEvent.dragStart(taskCard, { dataTransfer: dt });
    expect(dt.getData(CALENDAR_DRAG_MIME)).toContain("todo-due@flownotes.local");

    const targetSlot = screen.getByTestId("time-slot-2026-12-22-14");
    fireEvent.dragOver(targetSlot, { dataTransfer: dt });
    fireEvent.drop(targetSlot, { dataTransfer: dt });

    await waitFor(() => {
      expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          uid: "todo-due@flownotes.local",
          dtstart: "2026-12-22T14:00:00",
          duration: "PT60M",
          allDay: false,
          due: "2026-12-25",
        })
      );
    });
  });

  it("opens RecurrenceScopeModal instead of calling updateItem directly when moving a recurring occurrence", () => {
    const recurringEvent = makeOcc({
      uid: "evt-rec",
      kind: "vevent",
      summary: "Seminario semanal",
      occurrenceStart: "2026-12-22T09:00:00",
      start: "2026-12-22T09:00:00",
      end: "2026-12-22T10:30:00",
      isRecurring: true,
    });
    const onRequestScopeAction = vi.fn();

    render(
      <CalendarTimeGrid
        mode="week"
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[recurringEvent]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={onRequestScopeAction}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const card = screen.getByTestId("calendar-block-evt-rec");
    const dt = createMockDataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dt });

    const targetSlot = screen.getByTestId("time-slot-2026-12-23-11");
    fireEvent.drop(targetSlot, { dataTransfer: dt });

    expect(mocks.updateCalendarItem).not.toHaveBeenCalled();
    expect(onRequestScopeAction).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "edit",
        itemTitle: "Seminario semanal",
      })
    );

    // Invoking the scope callback persists with scope + occurrenceStart
    const action = onRequestScopeAction.mock.calls[0][0];
    action.onSelect("this");
    expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "evt-rec",
        scope: "this",
        occurrenceStart: "2026-12-22T09:00:00",
        dtstart: "2026-12-23T11:00:00",
        dtend: "2026-12-23T12:30:00",
      })
    );
  });
});

describe("CalendarMonthView", () => {
  it("respects weekStartsOn sunday vs monday and renders multi-day continuous bar", () => {
    const multiDay = makeOcc({
      uid: "evt-multi",
      summary: "Congreso Anual",
      allDay: true,
      start: "2026-12-22",
      end: "2026-12-25",
    });

    const { rerender } = render(
      <CalendarMonthView
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[multiDay]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const mondayHeaders = screen
      .getAllByTestId("month-weekday-header")
      .map((el) => el.textContent);
    expect(mondayHeaders[0]).toMatch(/lun/i);
    expect(mondayHeaders[6]).toMatch(/dom/i);

    const bar = screen.getByTestId("month-span-evt-multi");
    expect(bar).toHaveTextContent("Congreso Anual");
    expect(bar).toHaveAttribute("data-span-days", "3");

    rerender(
      <CalendarMonthView
        anchorDate="2026-12-22"
        weekStartsOn="sunday"
        occurrences={[multiDay]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const sundayHeaders = screen
      .getAllByTestId("month-weekday-header")
      .map((el) => el.textContent);
    expect(sundayHeaders[0]).toMatch(/dom/i);
    expect(sundayHeaders[6]).toMatch(/sáb/i);
  });

  it("shows +N más button and opens day popover with all items, and double-click creates on that day", () => {
    const onOpenQuickCreate = vi.fn();
    const items = [1, 2, 3, 4, 5].map((i) =>
      makeOcc({
        uid: `evt-${i}`,
        summary: `Reunión ${i}`,
        start: `2026-12-22T0${i + 7}:00:00`,
        end: `2026-12-22T0${i + 8}:00:00`,
      })
    );

    render(
      <CalendarMonthView
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={items}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={onOpenQuickCreate}
      />
    );

    const moreBtn = screen.getByRole("button", {
      name: ES.calendar.monthView.moreCount(2),
    });
    fireEvent.click(moreBtn);

    const dialog = screen.getByRole("dialog", {
      name: ES.calendar.monthView.dayEventsTitle,
    });
    for (let i = 1; i <= 5; i += 1) {
      expect(within(dialog).getByText(`Reunión ${i}`)).toBeInTheDocument();
    }

    const dayCell = screen.getByTestId("month-day-2026-12-24");
    fireEvent.doubleClick(dayCell);
    expect(onOpenQuickCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        date: "2026-12-24",
        allDay: true,
      }),
      expect.anything()
    );
  });
});

describe("CalendarListView", () => {
  it("shows +2 atrasadas badge for collapsed recurring VTODO, excludes VEVENT from overdue, and loads 30 more days", async () => {
    const overdueRecurring = makeSummary({
      uid: "todo-rec-overdue",
      summary: "Publicar guía semanal",
      isRecurring: true,
      due: "2026-12-10",
      overdueOccurrenceStart: "2026-12-10",
      missedCount: 2,
    });
    const scheduledEvent = makeOcc({
      uid: "evt-upcoming",
      kind: "vevent",
      summary: "Defensa de tesis",
      start: "2026-12-24T10:00:00",
      end: "2026-12-24T11:30:00",
    });

    const onLoadMoreDays = vi.fn();

    render(
      <CalendarListView
        anchorDate="2026-12-22"
        rangeStart="2026-12-22"
        rangeEnd="2027-01-20"
        occurrences={[scheduledEvent]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        overdueTasks={[overdueRecurring]}
        onLoadMoreDays={onLoadMoreDays}
      />
    );

    const overdueSection = screen.getByTestId("list-overdue-section");
    expect(
      within(overdueSection).getByText("Publicar guía semanal")
    ).toBeInTheDocument();
    expect(
      within(overdueSection).getByText(ES.calendar.tasksPanel.missedBadge(2))
    ).toBeInTheDocument();
    expect(
      within(overdueSection).queryByText("Defensa de tesis")
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: ES.calendar.listView.loadMoreDays })
    );
    expect(onLoadMoreDays).toHaveBeenCalledTimes(1);
  });

  it("extends CalendarWorkspace list range by 30 days when clicking Cargar 30 días más", async () => {
    useCalendarStore.setState({
      activeView: "list",
      anchorDate: "2026-12-22",
      listExtraDays: 0,
    });

    render(<CalendarWorkspace onOpenSettings={vi.fn()} />);

    await waitFor(() => {
      expect(mocks.listCalendarOccurrences).toHaveBeenCalledWith(
        "2026-12-22",
        "2027-01-20",
        undefined
      );
    });

    mocks.listCalendarOccurrences.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: ES.calendar.listView.loadMoreDays })
    );

    await waitFor(() => {
      expect(mocks.listCalendarOccurrences).toHaveBeenCalledWith(
        "2026-12-22",
        "2027-02-19",
        undefined
      );
    });
  });
});

describe("CalendarTasksPanel", () => {
  it("creates an unscheduled VTODO from the quick input and toggles task completion", async () => {
    const unscheduled = makeSummary({
      uid: "todo-uns",
      summary: "Leer paper de CalDAV",
      dtstart: null,
      due: null,
      status: "NEEDS-ACTION",
    });
    mocks.listUnscheduledTasks.mockResolvedValue([unscheduled]);
    mocks.createCalendarItem.mockResolvedValue(
      makeDetail({
        uid: "todo-new",
        summary: "Escribir resumen",
        dtstart: null,
        due: null,
      })
    );
    useCalendarStore.setState({
      unscheduledTasks: [unscheduled],
      overdueTasks: [],
    });

    render(<CalendarTasksPanel onRequestScopeAction={vi.fn()} />);

    const quickInput = screen.getByPlaceholderText(
      ES.calendar.tasksPanel.quickAddPlaceholder
    );
    fireEvent.change(quickInput, { target: { value: "Escribir resumen" } });
    fireEvent.submit(quickInput.closest("form")!);

    await waitFor(() => {
      expect(mocks.createCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          calendarId: "personal",
          kind: "vtodo",
          summary: "Escribir resumen",
          dtstart: null,
          dtend: null,
          due: null,
        })
      );
    });
    expect(quickInput).toHaveValue("");

    const checkbox = screen.getByRole("checkbox", {
      name: /Leer paper de CalDAV/,
    });
    fireEvent.click(checkbox);
    await waitFor(() => {
      expect(mocks.toggleTaskCompletion).toHaveBeenCalledWith(
        "todo-uns",
        null,
        true
      );
    });

    // Clicking the card body opens Side Peek
    fireEvent.click(screen.getByText("Leer paper de CalDAV"));
    expect(useTabsStore.getState().sidePeek).toEqual({
      kind: "calendarItem",
      uid: "todo-uns",
      title: "Leer paper de CalDAV",
    });
  });
});

describe("Resize and cross-day drag rules", () => {
  it("resizes bottom edge of timed VTODO snapping to 15m and preserving due", () => {
    const task = makeOcc({
      uid: "todo-resize",
      kind: "vtodo",
      calendarId: "personal",
      summary: "Redactar guía",
      start: "2026-12-22T09:00:00",
      end: "2026-12-22T10:00:00",
      due: "2026-12-26",
      allDay: false,
    });

    render(
      <CalendarTimeGrid
        mode="day"
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[task]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const card = screen.getByTestId("calendar-block-todo-resize");
    const handle = within(card).getByLabelText(
      ES.calendar.timeGrid.resizeHandle
    );
    fireEvent.mouseDown(handle, { clientY: 100 });
    // +36px => +45m at 48px/h (rounds cleanly to 45m -> PT105M)
    fireEvent.mouseMove(window, { clientY: 136 });
    fireEvent.mouseUp(window);

    expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "todo-resize",
        dtstart: "2026-12-22T09:00:00",
        dtend: null,
        duration: "PT105M",
        allDay: false,
        due: "2026-12-26",
      })
    );
  });

  it("moves all-day VTODO due (and matching dtstart) on cross-day drag in Month view", () => {
    const allDayTask = makeOcc({
      uid: "todo-month-drag",
      kind: "vtodo",
      calendarId: "personal",
      summary: "Publicar rúbrica",
      start: "2026-12-22",
      end: null,
      due: "2026-12-22",
      allDay: true,
    });

    render(
      <CalendarMonthView
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[allDayTask]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const bar = screen.getByTestId("month-span-todo-month-drag");
    const dt = createMockDataTransfer();
    fireEvent.dragStart(bar, { dataTransfer: dt });

    const targetCell = screen.getByTestId("month-day-2026-12-25");
    fireEvent.drop(targetCell, { dataTransfer: dt });

    expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "todo-month-drag",
        due: "2026-12-25",
        dtstart: "2026-12-25",
        dtend: null,
        duration: null,
        allDay: true,
      })
    );
  });
});

describe("Fix Round 1 regressions", () => {
  it("preserves duration and clears dtend when dragging a timed VTODO from Tasks panel to TimeGrid or Month", async () => {
    const upcomingTimed = makeOcc({
      uid: "todo-timed-panel",
      kind: "vtodo",
      calendarId: "personal",
      summary: "Laboratorio 3",
      occurrenceStart: "2026-12-24T10:00:00",
      start: "2026-12-24T10:00:00",
      end: "2026-12-24T11:30:00",
      due: "2026-12-26",
      allDay: false,
    });
    const overdueTimed = makeSummary({
      uid: "todo-overdue-timed",
      calendarId: "personal",
      summary: "Calificar quiz",
      dtstart: "2026-12-20T08:00:00",
      dtend: "2026-12-20T08:45:00",
      due: "2026-12-20T08:45:00",
      allDay: false,
      overdueOccurrenceStart: "2026-12-20T08:00:00",
    });

    useCalendarStore.setState({
      occurrences: [upcomingTimed],
      overdueTasks: [overdueTimed],
    });

    render(
      <div>
        <CalendarTasksPanel onRequestScopeAction={vi.fn()} />
        <CalendarTimeGrid
          mode="week"
          anchorDate="2026-12-22"
          weekStartsOn="monday"
          occurrences={[upcomingTimed]}
          calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
          onRequestScopeAction={vi.fn()}
          onOpenQuickCreate={vi.fn()}
        />
        <CalendarMonthView
          anchorDate="2026-12-22"
          weekStartsOn="monday"
          occurrences={[upcomingTimed]}
          calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
          onRequestScopeAction={vi.fn()}
          onOpenQuickCreate={vi.fn()}
        />
      </div>
    );

    // 1. Upcoming timed VTODO -> TimeGrid keeps 90m duration and clears dtend
    const upcomingCard = screen.getByTestId(
      "tasks-panel-item-todo-timed-panel"
    );
    const dt1 = createMockDataTransfer();
    fireEvent.dragStart(upcomingCard, { dataTransfer: dt1 });
    fireEvent.drop(screen.getByTestId("time-slot-2026-12-22-15"), {
      dataTransfer: dt1,
    });

    expect(mocks.updateCalendarItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        uid: "todo-timed-panel",
        dtstart: "2026-12-22T15:00:00",
        dtend: null,
        duration: "PT90M",
        allDay: false,
        due: "2026-12-26",
      })
    );

    // 2. Upcoming timed VTODO -> Month keeps it timed (allDay: false, 10:00, PT90M, dtend: null)
    const dt2 = createMockDataTransfer();
    fireEvent.dragStart(upcomingCard, { dataTransfer: dt2 });
    fireEvent.drop(screen.getByTestId("month-day-2026-12-25"), {
      dataTransfer: dt2,
    });

    expect(mocks.updateCalendarItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        uid: "todo-timed-panel",
        dtstart: "2026-12-25T10:00:00",
        dtend: null,
        duration: "PT90M",
        allDay: false,
        due: "2026-12-26",
      })
    );

    // 3. Overdue timed VTODO -> TimeGrid preserves 45m duration and clears dtend
    const overdueCard = screen.getByTestId(
      "tasks-panel-item-todo-overdue-timed"
    );
    const dt3 = createMockDataTransfer();
    fireEvent.dragStart(overdueCard, { dataTransfer: dt3 });
    fireEvent.drop(screen.getByTestId("time-slot-2026-12-23-09"), {
      dataTransfer: dt3,
    });

    expect(mocks.updateCalendarItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        uid: "todo-overdue-timed",
        dtstart: "2026-12-23T09:00:00",
        dtend: null,
        duration: "PT45M",
        allDay: false,
        due: "2026-12-20T08:45:00",
      })
    );

    await waitFor(() => {
      expect(mocks.listUnscheduledTasks).toHaveBeenCalledTimes(3);
    });
  });

  it("clears duration and dtend and normalizes dtstart to date-only when dropping a timed VTODO on the all-day tray", () => {
    const timedTask = makeOcc({
      uid: "todo-to-allday",
      kind: "vtodo",
      calendarId: "personal",
      summary: "Preparar entrega",
      start: "2026-12-22T09:00:00",
      end: "2026-12-22T10:00:00",
      due: "2026-12-25",
      allDay: false,
    });

    render(
      <CalendarTimeGrid
        mode="week"
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[timedTask]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const card = screen.getByTestId("calendar-block-todo-to-allday");
    const dt = createMockDataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dt });

    fireEvent.drop(screen.getByTestId("all-day-col-2026-12-24"), {
      dataTransfer: dt,
    });

    expect(mocks.updateCalendarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "todo-to-allday",
        due: "2026-12-24",
        dtstart: "2026-12-22",
        dtend: null,
        duration: null,
        allDay: true,
      })
    );
  });

  it("keeps literal UTC date and time parts for Z-suffixed timestamps", () => {
    expect(extractDatePart("2026-12-23T01:30:00Z")).toBe("2026-12-23");
    expect(extractTimeMinutes("2026-12-23T01:30:00Z")).toBe(90);

    const utcEvent = makeOcc({
      uid: "evt-utc",
      kind: "vevent",
      summary: "Sync UTC",
      occurrenceStart: "2026-12-23T01:30:00Z",
      start: "2026-12-23T01:30:00Z",
      end: "2026-12-23T02:30:00Z",
      timezone: "UTC",
    });

    render(
      <CalendarTimeGrid
        mode="day"
        anchorDate="2026-12-23"
        weekStartsOn="monday"
        occurrences={[utcEvent]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const block = screen.getByTestId("calendar-block-evt-utc");
    expect(block).toHaveTextContent("Sync UTC");
    expect(block).toHaveTextContent("01:30 – 02:30");
  });

  it("renders DUE marker badge on the due day in Month view and treats 1-day exclusive DTEND as span 1", () => {
    const timedWithDue = makeOcc({
      uid: "todo-month-due",
      kind: "vtodo",
      calendarId: "personal",
      summary: "Enviar informe final",
      start: "2026-12-22T09:00:00",
      end: "2026-12-22T10:00:00",
      due: "2026-12-25",
      allDay: false,
    });
    const oneDayAllDay = makeOcc({
      uid: "evt-one-day",
      kind: "vevent",
      calendarId: "docencia",
      summary: "Feriado",
      start: "2026-12-22",
      end: "2026-12-23",
      allDay: true,
    });

    render(
      <CalendarMonthView
        anchorDate="2026-12-22"
        weekStartsOn="monday"
        occurrences={[timedWithDue, oneDayAllDay]}
        calendars={[PERSONAL_CAL, DOCENCIA_CAL]}
        onRequestScopeAction={vi.fn()}
        onOpenQuickCreate={vi.fn()}
      />
    );

    const dueDayCell = screen.getByTestId("month-day-2026-12-25");
    const dueMarker = within(dueDayCell).getByTestId(
      "month-due-marker-todo-month-due"
    );
    expect(dueMarker).toHaveTextContent(ES.calendar.timeGrid.dueBadge);
    expect(dueMarker).toHaveTextContent("Enviar informe final");

    const oneDayBar = screen.getByTestId("month-span-evt-one-day");
    expect(oneDayBar).toHaveAttribute("data-span-days", "1");
  });
});
