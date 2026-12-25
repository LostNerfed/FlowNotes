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
  AppConfig,
  CalendarAlarmEvent,
  CalendarChangeEvent,
  CalendarConfigState,
  CalendarDef,
  CalendarItemDetail,
  CalendarOccurrence,
  RecurrenceSpec,
  VaultSummary,
} from "../../../lib/types";
import { useCalendarStore } from "../../../stores/calendarStore";
import { useTabsStore } from "../../../stores/tabsStore";
import { useThemeStore } from "../../../stores/themeStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  getDesktopPlatform: vi.fn().mockResolvedValue("macos"),
  getAppConfig: vi.fn(),
  updateAppConfig: vi.fn(),
  selectOrCreateVault: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
  saveTags: vi.fn(),
  onVaultChanged: vi.fn(),
  onCalendarChanged: vi.fn(),
  onCalendarAlarmFired: vi.fn(),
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
  openDialog: vi.fn(),
  documentDir: vi.fn(),
  join: vi.fn(),
}));

vi.mock("../../../lib/ipc", () => ({
  api: mocks,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...args: unknown[]) => mocks.openDialog(...args),
}));

vi.mock("@tauri-apps/api/path", () => ({
  documentDir: mocks.documentDir,
  join: mocks.join,
}));

import { App } from "../../../App";
import { SettingsModal } from "../../settings/SettingsModal";
import { ToastContainer } from "../../shell/ToastContainer";
import { CalendarLeftPanel } from "../CalendarLeftPanel";
import { CalendarWorkspace } from "../CalendarWorkspace";
import { QuickCreatePopover } from "../QuickCreatePopover";
import { RecurrenceBuilder } from "../RecurrenceBuilder";
import { RecurrenceScopeModal } from "../RecurrenceScopeModal";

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

const SAMPLE_CAL_CONFIG: CalendarConfigState = {
  version: 1,
  defaultTimezone: "America/Mexico_City",
  displayTimezone: null,
  weekStartsOn: "monday",
  calendars: [PERSONAL_CAL, DOCENCIA_CAL],
};

const SAMPLE_APP_CONFIG: AppConfig = {
  activeVaultPath: "/Users/tester/FlowNotes",
  recentVaults: ["/Users/tester/FlowNotes"],
  theme: "light",
  sidebarCollapsed: false,
  backupRetentionDays: 14,
  backupsDir: null,
};

const SAMPLE_VAULT: VaultSummary = {
  name: "FlowNotes",
  path: "/Users/tester/FlowNotes",
  noteCount: 5,
  needsRebuild: false,
};

const PARENT_EVENT_OCC: CalendarOccurrence = {
  uid: "evt-1@flownotes.local",
  calendarId: "docencia",
  kind: "vevent",
  summary: "Seminario de Física",
  description: "",
  location: "Aula 204",
  url: null,
  occurrenceStart: "2026-12-22T10:00:00",
  start: "2026-12-22T10:00:00",
  end: "2026-12-22T11:30:00",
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
};

function makeCreatedItem(
  overrides: Partial<CalendarItemDetail> = {}
): CalendarItemDetail {
  return {
    uid: "created-1@flownotes.local",
    calendarId: "personal",
    kind: "vtodo",
    summary: "Preparar diapositivas",
    description: "",
    bodyMd: "",
    descConflict: false,
    location: null,
    url: null,
    dtstart: null,
    dtend: null,
    due: "2026-12-22",
    duration: null,
    allDay: true,
    timezone: null,
    status: "NEEDS-ACTION",
    transp: null,
    priority: 0,
    percentComplete: null,
    completedAt: null,
    sequence: 0,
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

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAppConfig.mockResolvedValue(SAMPLE_APP_CONFIG);
  mocks.selectOrCreateVault.mockResolvedValue(SAMPLE_VAULT);
  mocks.getVaultTree.mockResolvedValue([]);
  mocks.listRecentNotes.mockResolvedValue([]);
  mocks.listFavorites.mockResolvedValue([]);
  mocks.listTags.mockResolvedValue([]);
  mocks.onVaultChanged.mockResolvedValue(() => {});
  mocks.onCalendarChanged.mockResolvedValue(() => {});
  mocks.onCalendarAlarmFired.mockResolvedValue(() => {});
  mocks.listCalendars.mockResolvedValue(SAMPLE_CAL_CONFIG);
  mocks.listCalendarOccurrences.mockResolvedValue([PARENT_EVENT_OCC]);
  mocks.listUnscheduledTasks.mockResolvedValue([]);
  mocks.listOverdueTasks.mockResolvedValue([]);
  mocks.documentDir.mockResolvedValue("/Users/tester/Documents");
  mocks.join.mockImplementation((...parts: string[]) => parts.join("/"));

  useThemeStore.setState({ mode: "light", resolvedTheme: "light" });
  useTabsStore.setState({ tabs: [], activeTabId: null, sidePeek: null });
  useWorkspaceStore.setState({
    vault: SAMPLE_VAULT,
    config: SAMPLE_APP_CONFIG,
    tree: [],
    recents: [],
    favorites: [],
    tags: [],
    activeNote: null,
    isLoading: false,
    isSaving: false,
    isDirty: false,
    externalConflict: false,
    error: null,
    toasts: [],
  });
  useCalendarStore.setState({
    config: SAMPLE_CAL_CONFIG,
    calendars: [PERSONAL_CAL, DOCENCIA_CAL],
    occurrences: [PARENT_EVENT_OCC],
    unscheduledTasks: [],
    overdueTasks: [],
    itemsByUidCache: {},
    activeView: "week",
    anchorDate: "2026-12-22",
    rangeStart: null,
    rangeEnd: null,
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

describe("CalendarWorkspace keyboard shortcuts and shell", () => {
  it("keeps settings in the toolbar and filters in a dismissible popover", () => {
    const onOpenSettings = vi.fn();
    render(<CalendarWorkspace onOpenSettings={onOpenSettings} />);
    const header = screen.getByRole("banner");
    fireEvent.click(within(header).getByRole("button", { name: ES.calendar.leftPanel.preferences }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(within(header).getByRole("button", { name: "Filtrar" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Tesis" } });
    expect(useCalendarStore.getState().query).toBe("Tesis");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("switches views with D/W/M/A, jumps to today with T, navigates with arrows, opens QuickCreate with C, and closes on Escape", async () => {
    render(<CalendarWorkspace onOpenSettings={vi.fn()} />);

    await waitFor(() => {
      expect(mocks.listCalendarOccurrences).toHaveBeenCalled();
    });

    fireEvent.keyDown(window, { key: "d" });
    expect(useCalendarStore.getState().activeView).toBe("day");

    fireEvent.keyDown(window, { key: "W" });
    expect(useCalendarStore.getState().activeView).toBe("week");

    fireEvent.keyDown(window, { key: "m" });
    expect(useCalendarStore.getState().activeView).toBe("month");

    fireEvent.keyDown(window, { key: "a" });
    expect(useCalendarStore.getState().activeView).toBe("list");

    fireEvent.keyDown(window, { key: "d" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(useCalendarStore.getState().anchorDate).toBe("2026-12-23");

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(useCalendarStore.getState().anchorDate).toBe("2026-12-22");

    fireEvent.keyDown(window, { key: "t" });
    expect(useCalendarStore.getState().anchorDate).toBe(getLocalTodayIso());

    fireEvent.keyDown(window, { key: "c" });
    expect(useCalendarStore.getState().quickCreate.isOpen).toBe(true);
    expect(
      screen.getByPlaceholderText(ES.calendar.quickCreate.titlePlaceholder)
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useCalendarStore.getState().quickCreate.isOpen).toBe(false);
  });

  it("ignores single-key shortcuts while input, textarea, select, or contenteditable has focus", async () => {
    render(
      <div>
        <CalendarWorkspace onOpenSettings={vi.fn()} />
        <textarea aria-label="notas" />
        <div role="textbox" contentEditable={true} aria-label="editable" />
      </div>
    );

    fireEvent.click(screen.getByRole("button", { name: ES.calendar.filterButton }));
    const searchInput = screen.getByPlaceholderText(
      ES.calendar.searchPlaceholder
    );
    searchInput.focus();
    fireEvent.keyDown(searchInput, { key: "d" });
    fireEvent.keyDown(searchInput, { key: "c" });
    expect(useCalendarStore.getState().activeView).toBe("week");
    expect(useCalendarStore.getState().quickCreate.isOpen).toBe(false);

    const textarea = screen.getByLabelText("notas");
    textarea.focus();
    fireEvent.keyDown(textarea, { key: "m" });
    fireEvent.keyDown(textarea, { key: "c" });
    expect(useCalendarStore.getState().activeView).toBe("week");
    expect(useCalendarStore.getState().quickCreate.isOpen).toBe(false);

    const editable = screen.getByLabelText("editable");
    editable.focus();
    fireEvent.keyDown(editable, { key: "a" });
    fireEvent.keyDown(editable, { key: "t" });
    expect(useCalendarStore.getState().activeView).toBe("week");
    expect(useCalendarStore.getState().anchorDate).toBe("2026-12-22");
  });
});

describe("RecurrenceBuilder", () => {
  it("builds a weekly RRULE with days L M V and UNTIL end date", () => {
    let current: RecurrenceSpec | null = null;
    const onChange = vi.fn((next: RecurrenceSpec | null) => {
      current = next;
    });

    const { rerender } = render(
      <RecurrenceBuilder
        value={current}
        onChange={onChange}
        anchorDate="2026-12-22"
      />
    );

    const presetSelect = screen.getByLabelText(ES.recurrence.label);
    fireEvent.change(presetSelect, { target: { value: "WEEKLY" } });

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        frequency: "WEEKLY",
        interval: 1,
      })
    );
    rerender(
      <RecurrenceBuilder
        value={current}
        onChange={onChange}
        anchorDate="2026-12-22"
      />
    );

    // Ensure exact days MO (L), TU (M), FR (V) are selected.
    const mondayBtn = screen.getByRole("button", {
      name: ES.recurrence.weekdaysFull.MO,
    });
    const tuesdayBtn = screen.getByRole("button", {
      name: ES.recurrence.weekdaysFull.TU,
    });
    const fridayBtn = screen.getByRole("button", {
      name: ES.recurrence.weekdaysFull.FR,
    });

    if (mondayBtn.getAttribute("aria-pressed") !== "true") {
      fireEvent.click(mondayBtn);
      rerender(
        <RecurrenceBuilder
          value={current}
          onChange={onChange}
          anchorDate="2026-12-22"
        />
      );
    }
    if (tuesdayBtn.getAttribute("aria-pressed") !== "true") {
      fireEvent.click(tuesdayBtn);
      rerender(
        <RecurrenceBuilder
          value={current}
          onChange={onChange}
          anchorDate="2026-12-22"
        />
      );
    }
    if (fridayBtn.getAttribute("aria-pressed") !== "true") {
      fireEvent.click(fridayBtn);
      rerender(
        <RecurrenceBuilder
          value={current}
          onChange={onChange}
          anchorDate="2026-12-22"
        />
      );
    }

    fireEvent.click(screen.getByLabelText(ES.recurrence.endsUntil));
    rerender(
      <RecurrenceBuilder
        value={current}
        onChange={onChange}
        anchorDate="2026-12-22"
      />
    );

    const untilInput = screen.getByDisplayValue(/\d{4}-\d{2}-\d{2}/);
    fireEvent.change(untilInput, { target: { value: "2027-01-31" } });

    expect(current).toEqual({
      frequency: "WEEKLY",
      interval: 1,
      daysOfWeek: ["MO", "TU", "FR"],
      until: "2027-01-31",
      count: null,
      rawRrule: null,
    });
  });

  it("supports the Días hábiles preset", () => {
    const onChange = vi.fn();
    render(
      <RecurrenceBuilder
        value={null}
        onChange={onChange}
        anchorDate="2026-12-22"
      />
    );

    fireEvent.change(screen.getByLabelText(ES.recurrence.label), {
      target: { value: "WORKDAYS" },
    });

    expect(onChange).toHaveBeenCalledWith({
      frequency: "WEEKLY",
      interval: 1,
      daysOfWeek: ["MO", "TU", "WE", "TH", "FR"],
      until: null,
      count: null,
      rawRrule: null,
    });
  });
});

describe("QuickCreatePopover", () => {
  it("creates a VTODO with all-day PT9H alarm preset and relatedToUid", async () => {
    const created = makeCreatedItem({
      relatedToUid: PARENT_EVENT_OCC.uid,
      alarms: [{ trigger: "PT9H", relatedEnd: false, description: null }],
    });
    mocks.createCalendarItem.mockResolvedValue(created);
    const onClose = vi.fn();

    render(
      <QuickCreatePopover
        isOpen={true}
        onClose={onClose}
        initialKind="vevent"
        initialDate="2026-12-22"
      />
    );

    // Switch to Tarea mode
    fireEvent.click(screen.getByRole("button", { name: ES.calendar.newTask }));

    const titleInput = screen.getByPlaceholderText(
      ES.calendar.quickCreate.titlePlaceholder
    );
    fireEvent.change(titleInput, {
      target: { value: "Preparar diapositivas" },
    });

    fireEvent.change(screen.getByRole("textbox", { name: "Ubicación" }), { target: { value: " Sala 4 " } });
    fireEvent.change(screen.getByRole("combobox", { name: "Prioridad" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Más detalles/i }));
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://example.org" } });
    fireEvent.change(screen.getByLabelText("Descripción"), { target: { value: " Material " } });

    // Enable Todo el día
    const allDayCheckbox = screen.getByLabelText(
      ES.calendar.quickCreate.allDayLabel
    );
    fireEvent.click(allDayCheckbox);

    // Choose all-day VALARM preset PT9H (same day 09:00)
    const alarmSelect = screen.getByLabelText(
      ES.calendar.quickCreate.alarmLabel
    );
    expect(within(alarmSelect).getByRole("option", { name: ES.calendar.quickCreate.alarmSameDay9 })).toHaveValue("PT9H");
    expect(within(alarmSelect).getByRole("option", { name: ES.calendar.quickCreate.alarm1DayBefore9 })).toHaveValue("-PT15H");
    expect(within(alarmSelect).getByRole("option", { name: ES.calendar.quickCreate.alarm2DaysBefore9 })).toHaveValue("-PT39H");
    fireEvent.change(alarmSelect, { target: { value: "PT9H" } });

    // Link to parent event
    const relatedSelect = screen.getByLabelText(
      ES.calendar.quickCreate.relatedEventLabel
    );
    fireEvent.change(relatedSelect, { target: { value: PARENT_EVENT_OCC.uid } });

    fireEvent.click(
      screen.getByRole("button", { name: ES.calendar.quickCreate.save })
    );

    await waitFor(() => {
      expect(mocks.createCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          calendarId: "personal",
          kind: "vtodo",
          summary: "Preparar diapositivas",
          location: "Sala 4", priority: 1, bodyMd: "Material", url: "https://example.org",
          allDay: true,
          dtstart: null,
          dtend: null,
          due: "2026-12-22",
          relatedToUid: PARENT_EVENT_OCC.uid,
          alarms: [{ trigger: "PT9H", relatedEnd: false, description: null }],
        })
      );
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("exposes timed VALARM presets and opens Side Peek when clicking Más opciones", async () => {
    const created = makeCreatedItem({
      kind: "vevent",
      summary: "Reunión de laboratorio",
      allDay: false,
      dtstart: "2026-12-22T09:00:00",
      dtend: "2026-12-22T10:00:00",
      due: null,
    });
    mocks.createCalendarItem.mockResolvedValue(created);
    const onClose = vi.fn();

    render(
      <QuickCreatePopover
        isOpen={true}
        onClose={onClose}
        initialDate="2026-12-22"
        initialStartTime="09:00"
        initialEndTime="10:00"
      />
    );

    const alarmSelect = screen.getByLabelText(
      ES.calendar.quickCreate.alarmLabel
    );
    const optionValues = within(alarmSelect)
      .getAllByRole("option")
      .map((o) => (o as HTMLOptionElement).value);
    expect(optionValues).toEqual(["", "-PT15M", "-PT30M", "-PT1H", "-P1D"]);

    fireEvent.change(
      screen.getByPlaceholderText(ES.calendar.quickCreate.titlePlaceholder),
      { target: { value: "Reunión de laboratorio" } }
    );
    fireEvent.click(
      screen.getByRole("button", { name: ES.calendar.quickCreate.moreOptions })
    );

    await waitFor(() => {
      expect(mocks.createCalendarItem).toHaveBeenCalledTimes(1);
    });
    expect(useTabsStore.getState().sidePeek).toEqual({
      kind: "calendarItem",
      uid: created.uid,
      title: created.summary,
    });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("RecurrenceScopeModal", () => {
  it("invokes onSelect with this, following, or all and shows RRULE warning when changed", () => {
    const onSelect = vi.fn();
    const onCancel = vi.fn();

    const { rerender } = render(
      <RecurrenceScopeModal
        isOpen={true}
        mode="edit"
        rruleChanged={true}
        itemTitle="Clase semanal"
        onSelect={onSelect}
        onCancel={onCancel}
      />
    );

    expect(
      screen.getByText(ES.recurrence.scopeModal.rruleChangeWarning)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(new RegExp(ES.recurrence.scopeModal.thisOption)));
    fireEvent.click(screen.getByRole("button", { name: ES.recurrence.scopeModal.confirm }));
    expect(onSelect).toHaveBeenLastCalledWith("this");

    fireEvent.click(screen.getByLabelText(new RegExp(ES.recurrence.scopeModal.followingOption)));
    fireEvent.click(screen.getByRole("button", { name: ES.recurrence.scopeModal.confirm }));
    expect(onSelect).toHaveBeenLastCalledWith("following");

    rerender(
      <RecurrenceScopeModal
        isOpen={true}
        mode="delete"
        rruleChanged={false}
        onSelect={onSelect}
        onCancel={onCancel}
      />
    );
    expect(
      screen.queryByText(ES.recurrence.scopeModal.rruleChangeWarning)
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(new RegExp(ES.recurrence.scopeModal.allOption)));
    fireEvent.click(screen.getByRole("button", { name: ES.recurrence.scopeModal.confirm }));
    expect(onSelect).toHaveBeenLastCalledWith("all");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("CalendarLeftPanel", () => {
  it("toggles calendar visibility, blocks deleting the last calendar, and imports .ics", async () => {
    mocks.updateCalendar.mockResolvedValue({
      ...PERSONAL_CAL,
      visible: false,
    });
    mocks.importIcs.mockResolvedValue({
      imported: 2,
      updated: 0,
      skipped: 0,
      errors: [],
    });

    const { rerender } = render(
      <CalendarLeftPanel />
    );

    // Toggle visibility checkbox
    const personalCheckbox = screen.getByRole("checkbox", { name: "Personal" });
    fireEvent.click(personalCheckbox);
    await waitFor(() => {
      expect(mocks.updateCalendar).toHaveBeenCalledWith({
        id: "personal",
        visible: false,
      });
    });

    // Import .ics via file input
    const icsInput = screen.getByLabelText(
      ES.calendar.leftPanel.importIcs
    ) as HTMLInputElement;
    const sampleIcs =
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:imp-1\r\nSUMMARY:Importado\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    const file = new File([sampleIcs], "clase.ics", {
      type: "text/calendar",
    });
    fireEvent.change(icsInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(mocks.importIcs).toHaveBeenCalledWith("personal", sampleIcs);
    });

    expect(screen.queryByRole("button", { name: ES.calendar.leftPanel.preferences })).toBeNull();

    // Block deleting last remaining calendar
    act(() => {
      useCalendarStore.setState({
        calendars: [PERSONAL_CAL],
        config: { ...SAMPLE_CAL_CONFIG, calendars: [PERSONAL_CAL] },
      });
    });
    rerender(<CalendarLeftPanel />);

    fireEvent.click(
      screen.getByRole("button", {
        name: new RegExp(`${ES.calendar.leftPanel.calendarOptions}.*Personal`),
      })
    );

    const deleteBtn = screen.getByRole("menuitem", {
      name: ES.calendar.leftPanel.delete,
    });
    expect(deleteBtn).toBeDisabled();
    expect(
      screen.getByText(ES.calendar.leftPanel.cannotDeleteLast)
    ).toBeInTheDocument();
  });

  it("opens delete modal for non-last calendar supporting moveTo and trash", async () => {
    mocks.deleteCalendar.mockResolvedValue({
      ...SAMPLE_CAL_CONFIG,
      calendars: [PERSONAL_CAL],
    });

    render(<CalendarLeftPanel />);

    fireEvent.click(
      screen.getByRole("button", {
        name: new RegExp(`${ES.calendar.leftPanel.calendarOptions}.*Docencia`),
      })
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: ES.calendar.leftPanel.delete })
    );

    const dialog = screen.getByRole("dialog", {
      name: ES.calendar.leftPanel.deleteModalTitle,
    });
    fireEvent.click(
      within(dialog).getByLabelText(ES.calendar.leftPanel.deleteMoveOption)
    );
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: ES.calendar.leftPanel.deleteConfirm,
      })
    );

    await waitFor(() => {
      expect(mocks.deleteCalendar).toHaveBeenCalledWith("docencia", {
        mode: "moveTo",
        calendarId: "personal",
      });
    });
  });

  it("exports calendar .ics via api.exportIcs", async () => {
    mocks.exportIcs.mockResolvedValue("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
    const createUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:mock-ics");
    const revokeUrlSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      render(<CalendarLeftPanel />);
      fireEvent.click(
        screen.getByRole("button", {
          name: new RegExp(`${ES.calendar.leftPanel.calendarOptions}.*Personal`),
        })
      );
      fireEvent.click(
        screen.getByRole("menuitem", { name: ES.calendar.leftPanel.exportIcs })
      );

      await waitFor(() => {
        expect(mocks.exportIcs).toHaveBeenCalledWith("personal");
      });
      expect(createUrlSpy).toHaveBeenCalled();
      expect(clickSpy).toHaveBeenCalled();
      expect(revokeUrlSpy).toHaveBeenCalledWith("blob:mock-ics");
    } finally {
      createUrlSpy.mockRestore();
      revokeUrlSpy.mockRestore();
      clickSpy.mockRestore();
    }
  });
});

describe("SettingsModal Calendar preferences", () => {
  it("persists weekStartsOn: sunday and displayTimezone via api.updateCalendarPreferences", async () => {
    mocks.updateCalendarPreferences.mockResolvedValue({
      ...SAMPLE_CAL_CONFIG,
      weekStartsOn: "sunday",
      displayTimezone: "Europe/Madrid",
    });

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const weekSelect = await screen.findByLabelText(
      ES.settings.calendar.weekStartsOnLabel
    );
    const displayTzSelect = screen.getByLabelText(
      ES.settings.calendar.displayTimezoneLabel
    );

    fireEvent.change(weekSelect, { target: { value: "sunday" } });
    fireEvent.change(displayTzSelect, { target: { value: "Europe/Madrid" } });

    fireEvent.click(
      screen.getByRole("button", { name: ES.settings.calendar.saveAction })
    );

    await waitFor(() => {
      expect(mocks.updateCalendarPreferences).toHaveBeenCalledWith({
        weekStartsOn: "sunday",
        defaultTimezone: "America/Mexico_City",
        displayTimezone: "Europe/Madrid",
      });
    });
    expect(useCalendarStore.getState().config?.weekStartsOn).toBe("sunday");
    expect(useCalendarStore.getState().config?.displayTimezone).toBe(
      "Europe/Madrid"
    );
  });
});

describe("App calendar integration and listeners", () => {
  it("renders CalendarWorkspace for agenda tab and wires calendar://changed and calendar://alarm-fired with Ver toast action", async () => {
    let changedHandler: ((event: CalendarChangeEvent) => void) | undefined;
    let alarmHandler: ((event: CalendarAlarmEvent) => void) | undefined;

    mocks.onCalendarChanged.mockImplementation(async (fn) => {
      changedHandler = fn;
      return () => {};
    });
    mocks.onCalendarAlarmFired.mockImplementation(async (fn) => {
      alarmHandler = fn;
      return () => {};
    });

    useTabsStore.setState({
      tabs: [
        {
          id: "tab-agenda-1",
          kind: "agenda",
          title: ES.tabs.calendarTitle,
          closable: true,
        },
      ],
      activeTabId: "tab-agenda-1",
      sidePeek: null,
    });

    render(<App />);

    expect(
      await screen.findByRole("button", { name: ES.calendar.filterButton })
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(changedHandler).toBeDefined();
      expect(alarmHandler).toBeDefined();
    });

    const refreshSpy = vi.spyOn(
      useCalendarStore.getState(),
      "handleCalendarChanged"
    );

    await act(async () => {
      changedHandler?.({
        kind: "modified",
        calendarId: "personal",
        uid: "evt-1@flownotes.local",
        relPath: ".flownotes/calendars/personal/evt-1.ics",
      });
    });

    expect(refreshSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "modified", uid: "evt-1@flownotes.local" })
    );

    act(() => {
      alarmHandler?.({
        uid: "evt-9@flownotes.local",
        occurrenceStart: "2026-12-22T09:00:00",
        summary: "Entrega de proyecto",
        calendarId: "docencia",
      });
    });

    const viewBtn = await screen.findByRole("button", {
      name: ES.calendar.toast.alarmViewAction,
    });
    expect(screen.getByText(/Entrega de proyecto/)).toBeInTheDocument();

    fireEvent.click(viewBtn);
    expect(useTabsStore.getState().sidePeek).toEqual({
      kind: "calendarItem",
      uid: "evt-9@flownotes.local",
      occurrenceStart: "2026-12-22T09:00:00",
      title: "Entrega de proyecto",
    });

    refreshSpy.mockRestore();
  });

  it("ToastContainer renders interactive toast actions cleanly", () => {
    const onAction = vi.fn();
    act(() => {
      useWorkspaceStore.getState().addToast("Aviso de prueba", "info", {
        label: "Ver",
        onClick: onAction,
      });
    });

    render(<ToastContainer />);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
  });
});

describe("Fix Round 1 regressions", () => {
  it("QuickCreatePopover sends dtstart equal to date for recurring all-day VTODO items", async () => {
    const created = makeCreatedItem({
      kind: "vtodo",
      allDay: true,
      dtstart: "2026-12-22",
      due: "2026-12-22",
      recurrence: {
        frequency: "DAILY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: null,
      },
    });
    mocks.createCalendarItem.mockResolvedValue(created);

    render(
      <QuickCreatePopover
        isOpen={true}
        onClose={vi.fn()}
        initialKind="vtodo"
        initialDate="2026-12-22"
        initialAllDay={true}
      />
    );

    fireEvent.change(
      screen.getByPlaceholderText(ES.calendar.quickCreate.titlePlaceholder),
      { target: { value: "Revisión diaria" } }
    );
    fireEvent.change(screen.getByLabelText(ES.recurrence.label), {
      target: { value: "DAILY" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: ES.calendar.quickCreate.save })
    );

    await waitFor(() => {
      expect(mocks.createCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "vtodo",
          allDay: true,
          dtstart: "2026-12-22",
          dtend: null,
          due: "2026-12-22",
          recurrence: {
            frequency: "DAILY",
            interval: 1,
            daysOfWeek: [],
            until: null,
            count: null,
            rawRrule: null,
          },
        })
      );
    });
  });

  it("respects Escape stacking when shortcutsDisabled is active and when QuickCreatePopover opens above CalendarLeftPanel menu", async () => {
    const parentEscape = vi.fn();
    window.addEventListener("keydown", parentEscape);
    try {
      const { rerender } = render(
        <CalendarWorkspace onOpenSettings={vi.fn()} shortcutsDisabled={false} />
      );

      // Open left-panel ••• menu
      fireEvent.click(
        screen.getByRole("button", {
          name: new RegExp(`${ES.calendar.leftPanel.calendarOptions}.*Personal`),
        })
      );
      expect(screen.getByRole("menu")).toBeInTheDocument();

      // Opening QuickCreatePopover closes the left-panel ••• menu and owns Escape
      act(() => {
        useCalendarStore
          .getState()
          .openQuickCreate({ defaultKind: "vevent", date: "2026-12-22" });
      });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      });
      expect(
        screen.getByRole("dialog", { name: ES.calendar.quickCreate.title })
      ).toBeInTheDocument();

      // While a higher-layer shell modal disables shortcuts, Escape must NOT close QuickCreatePopover
      rerender(
        <CalendarWorkspace onOpenSettings={vi.fn()} shortcutsDisabled={true} />
      );
      parentEscape.mockClear();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(useCalendarStore.getState().quickCreate.isOpen).toBe(true);
      expect(parentEscape).toHaveBeenCalledTimes(1);

      // Also verify RecurrenceScopeModal yields Escape when shortcutsDisabled is true
      const onScopeCancel = vi.fn();
      rerender(
        <CalendarWorkspace
          onOpenSettings={vi.fn()}
          shortcutsDisabled={true}
          pendingScopeAction={{
            mode: "edit",
            onSelect: vi.fn(),
            onCancel: onScopeCancel,
          }}
        />
      );
      parentEscape.mockClear();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onScopeCancel).not.toHaveBeenCalled();
      expect(parentEscape).toHaveBeenCalledTimes(1);

      // Once shortcutsDisabled clears, Escape closes QuickCreatePopover normally (without scope modal)
      rerender(
        <CalendarWorkspace onOpenSettings={vi.fn()} shortcutsDisabled={false} />
      );
      fireEvent.keyDown(window, { key: "Escape" });
      expect(useCalendarStore.getState().quickCreate.isOpen).toBe(false);
    } finally {
      window.removeEventListener("keydown", parentEscape);
    }
  });

  it("disables calendar shortcuts in App while SidePeekDrawer is open and lets Escape close SidePeekDrawer", async () => {
    useTabsStore.setState({
      tabs: [
        {
          id: "tab-agenda-1",
          kind: "agenda",
          title: ES.tabs.calendarTitle,
          closable: true,
        },
      ],
      activeTabId: "tab-agenda-1",
      sidePeek: {
        kind: "calendarItem",
        uid: "evt-1@flownotes.local",
        title: "Seminario de Física",
      },
    });

    render(<App />);
    expect(
      await screen.findByRole("button", { name: ES.calendar.filterButton })
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "d" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "c" });

    expect(useCalendarStore.getState().activeView).toBe("week");
    expect(useCalendarStore.getState().anchorDate).toBe("2026-12-22");
    expect(useCalendarStore.getState().quickCreate.isOpen).toBe(false);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useTabsStore.getState().sidePeek).toBeNull();
  });

  it("SettingsModal disables calendar preference controls and Save when api.listCalendars rejects", async () => {
    mocks.listCalendars.mockRejectedValueOnce(new Error("Calendar load failed"));

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    expect(await screen.findByText("Calendar load failed")).toBeInTheDocument();

    const saveBtn = screen.getByRole("button", {
      name: ES.settings.calendar.saveAction,
    });
    const weekSelect = screen.getByLabelText(
      ES.settings.calendar.weekStartsOnLabel
    );
    const defaultTzSelect = screen.getByLabelText(
      ES.settings.calendar.defaultTimezoneLabel
    );
    const displayTzSelect = screen.getByLabelText(
      ES.settings.calendar.displayTimezoneLabel
    );

    expect(saveBtn).toBeDisabled();
    expect(weekSelect).toBeDisabled();
    expect(defaultTzSelect).toBeDisabled();
    expect(displayTzSelect).toBeDisabled();

    fireEvent.click(saveBtn);
    expect(mocks.updateCalendarPreferences).not.toHaveBeenCalled();
  });
});
