import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CalendarConfigState,
  CalendarItemDetail,
  CalendarItemSummary,
  CalendarOccurrence,
  TaskCompletionResult,
} from "../../lib/types";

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
  searchCalendarItems: vi.fn(),
  getNoteCalendarItems: vi.fn(),
}));

vi.mock("../../lib/ipc", () => ({
  api: mocks,
}));

import {
  filterCalendarOccurrences,
  filterCalendarSummaries,
  useCalendarStore,
} from "../calendarStore";
import { useWorkspaceStore } from "../workspaceStore";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SAMPLE_CONFIG: CalendarConfigState = {
  version: 1,
  defaultTimezone: "America/Guatemala",
  displayTimezone: "America/Guatemala",
  weekStartsOn: "monday",
  calendars: [
    {
      id: "docencia",
      name: "Docencia",
      color: "blue",
      visible: true,
      isDefault: true,
      description: "Clases y evaluaciones",
      sortOrder: 0,
      caldav: null,
    },
    {
      id: "personal",
      name: "Personal",
      color: "green",
      visible: false,
      isDefault: false,
      description: "",
      sortOrder: 1,
      caldav: null,
    },
  ],
};

function makeOccurrence(
  overrides: Partial<CalendarOccurrence> = {}
): CalendarOccurrence {
  return {
    uid: "evt-1@flownotes.local",
    calendarId: "docencia",
    kind: "vevent",
    summary: "Clase de Cálculo",
    description: "Derivadas parciales",
    location: "Aula 204",
    url: null,
    occurrenceStart: "2026-12-22T09:00:00-06:00",
    start: "2026-12-22T09:00:00-06:00",
    end: "2026-12-22T10:30:00-06:00",
    due: null,
    allDay: false,
    timezone: "America/Guatemala",
    status: "CONFIRMED",
    priority: 0,
    percentComplete: null,
    isRecurring: false,
    isOverride: false,
    relatedToUid: null,
    sourceNoteId: null,
    categories: ["matemática"],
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
    uid: "todo-1@flownotes.local",
    calendarId: "docencia",
    kind: "vtodo",
    summary: "Calificar laboratorio",
    dtstart: null,
    dtend: null,
    due: null,
    allDay: false,
    timezone: "America/Guatemala",
    status: "NEEDS-ACTION",
    priority: 2,
    isRecurring: false,
    relatedToUid: null,
    sourceNoteId: "note-01",
    categories: ["docencia"],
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
    uid: "todo-rec@flownotes.local",
    calendarId: "docencia",
    kind: "vtodo",
    summary: "Revisar entregas semanales",
    description: "",
    bodyMd: "Revisar sección A",
    descConflict: false,
    location: null,
    url: null,
    dtstart: null,
    dtend: null,
    due: "2026-12-22",
    duration: null,
    allDay: true,
    timezone: "America/Guatemala",
    status: "NEEDS-ACTION",
    transp: null,
    priority: 1,
    percentComplete: null,
    completedAt: null,
    sequence: 1,
    recurrence: {
      frequency: "WEEKLY",
      interval: 1,
      daysOfWeek: ["TU"],
      until: null,
      count: null,
      rawRrule: null,
    },
    rdates: [],
    exdates: [],
    relatedToUid: null,
    sourceNoteId: "note-01",
    categories: ["docencia"],
    colorOverride: null,
    alarms: [],
    overrides: [],
    childTasks: [],
    linkedNotes: [],
    ...overrides,
  };
}

describe("calendarStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listCalendarOccurrences.mockResolvedValue([]);
    mocks.listUnscheduledTasks.mockResolvedValue([]);
    mocks.listOverdueTasks.mockResolvedValue([]);
    useWorkspaceStore.setState({ toasts: [], error: null });
    useCalendarStore.getState().resetForVaultChange();
  });

  it("loads calendars, window occurrences, unscheduled and overdue tasks, and populates itemsByUidCache", async () => {
    const occ = makeOccurrence();
    const unscheduled = makeSummary({ uid: "todo-unsched@fn", summary: "Leer capítulo 4" });
    const overdue = makeSummary({
      uid: "todo-overdue@fn",
      summary: "Subir notas",
      due: "2026-12-20",
      allDay: true,
      overdueOccurrenceStart: "2026-12-20",
      missedCount: 2,
    });

    mocks.listCalendars.mockResolvedValue(SAMPLE_CONFIG);
    mocks.listCalendarOccurrences.mockResolvedValue([occ]);
    mocks.listUnscheduledTasks.mockResolvedValue([unscheduled]);
    mocks.listOverdueTasks.mockResolvedValue([overdue]);

    await useCalendarStore
      .getState()
      .loadCalendarWindow("2026-12-21T00:00:00Z", "2026-12-28T00:00:00Z", {
        nowIso: "2026-12-22T15:00:00Z",
      });

    const state = useCalendarStore.getState();
    expect(state.config).toEqual(SAMPLE_CONFIG);
    expect(state.calendars).toHaveLength(2);
    expect(state.occurrences).toEqual([occ]);
    expect(state.unscheduledTasks).toEqual([unscheduled]);
    expect(state.overdueTasks).toEqual([overdue]);
    expect(state.itemsByUidCache["evt-1@flownotes.local"]?.summary).toBe(
      "Clase de Cálculo"
    );
    expect(state.itemsByUidCache["todo-unsched@fn"]?.summary).toBe(
      "Leer capítulo 4"
    );
    expect(state.itemsByUidCache["todo-overdue@fn"]?.missedCount).toBe(2);
    expect(mocks.listOverdueTasks).toHaveBeenCalledWith(
      "2026-12-22T15:00:00Z",
      undefined,
      undefined
    );
  });

  it("filters occurrences and summaries by calendar.visible, query (accent-insensitive), kindFilter, and hideCompleted", () => {
    const visibleEvent = makeOccurrence({
      uid: "e-vis",
      calendarId: "docencia",
      kind: "vevent",
      summary: "Clase de Cálculo",
    });
    const hiddenEvent = makeOccurrence({
      uid: "e-hid",
      calendarId: "personal",
      kind: "vevent",
      summary: "Cita médica",
    });
    const pendingTask = makeOccurrence({
      uid: "t-open",
      calendarId: "docencia",
      kind: "vtodo",
      summary: "Preparar rúbrica",
      status: "NEEDS-ACTION",
    });
    const doneTask = makeOccurrence({
      uid: "t-done",
      calendarId: "docencia",
      kind: "vtodo",
      summary: "Enviar guía",
      status: "COMPLETED",
    });
    const all = [visibleEvent, hiddenEvent, pendingTask, doneTask];

    expect(
      filterCalendarOccurrences(all, SAMPLE_CONFIG.calendars, {
        query: "",
        kindFilter: "all",
        hideCompleted: false,
      }).map((x) => x.uid)
    ).toEqual(["e-vis", "t-open", "t-done"]);

    expect(
      filterCalendarOccurrences(all, SAMPLE_CONFIG.calendars, {
        query: "calculo",
        kindFilter: "all",
        hideCompleted: false,
      }).map((x) => x.uid)
    ).toEqual(["e-vis"]);

    expect(
      filterCalendarOccurrences(all, SAMPLE_CONFIG.calendars, {
        query: "",
        kindFilter: "vtodo",
        hideCompleted: true,
      }).map((x) => x.uid)
    ).toEqual(["t-open"]);

    const summaries = [
      makeSummary({ uid: "s-vis", calendarId: "docencia", summary: "Revisión final" }),
      makeSummary({ uid: "s-hid", calendarId: "personal", summary: "Comprar café" }),
      makeSummary({
        uid: "s-done",
        calendarId: "docencia",
        summary: "Entregada",
        status: "COMPLETED",
      }),
    ];
    expect(
      filterCalendarSummaries(summaries, SAMPLE_CONFIG.calendars, {
        query: "revision",
        kindFilter: "vtodo",
        hideCompleted: true,
      }).map((x) => x.uid)
    ).toEqual(["s-vis"]);
  });

  it("toggleTaskCompletion shows a toast with the exact next occurrence date for recurring tasks and updates itemsByUidCache", async () => {
    const updatedItem = makeDetail({
      uid: "todo-rec@flownotes.local",
      summary: "Revisar entregas semanales",
      due: "2026-12-22",
      allDay: true,
      status: "NEEDS-ACTION",
    });
    const completionResult: TaskCompletionResult = {
      item: updatedItem,
      notePatch: null,
      nextOccurrenceStart: "2026-12-29",
    };

    mocks.toggleTaskCompletion.mockResolvedValueOnce(completionResult);

    const res = await useCalendarStore
      .getState()
      .toggleTaskCompletion("todo-rec@flownotes.local", "2026-12-22", true);

    expect(res).toEqual(completionResult);
    expect(mocks.toggleTaskCompletion).toHaveBeenCalledWith(
      "todo-rec@flownotes.local",
      "2026-12-22",
      true
    );
    expect(
      useCalendarStore.getState().itemsByUidCache["todo-rec@flownotes.local"]
        ?.summary
    ).toBe("Revisar entregas semanales");

    const toasts = useWorkspaceStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].variant).toBe("success");
    // Must format bare YYYY-MM-DD without shifting backwards in UTC-6 zones.
    expect(toasts[0].message).toContain("29");
    expect(toasts[0].message).toMatch(/dic/i);
    expect(toasts[0].message).toContain("2026");

    // Non-recurring completion updates cache without next-occurrence toast.
    useWorkspaceStore.setState({ toasts: [] });
    const singleItem = makeDetail({
      uid: "todo-single@fn",
      recurrence: null,
      status: "COMPLETED",
    });
    mocks.toggleTaskCompletion.mockResolvedValueOnce({
      item: singleItem,
      notePatch: null,
      nextOccurrenceStart: null,
    } satisfies TaskCompletionResult);

    await useCalendarStore
      .getState()
      .toggleTaskCompletion("todo-single@fn", null, true);
    expect(
      useCalendarStore.getState().itemsByUidCache["todo-single@fn"]?.status
    ).toBe("COMPLETED");
    expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
  });

  it("deleteCalendar stores returned CalendarConfigState and deleteItem(all) evicts uid from cache and lists", async () => {
    useCalendarStore.setState({
      config: SAMPLE_CONFIG,
      calendars: SAMPLE_CONFIG.calendars,
      occurrences: [makeOccurrence({ uid: "evt-del" })],
      unscheduledTasks: [makeSummary({ uid: "evt-del" })],
      overdueTasks: [makeSummary({ uid: "evt-del" })],
      itemsByUidCache: {
        "evt-del": {
          uid: "evt-del",
          calendarId: "docencia",
          kind: "vevent",
          summary: "Borrar",
          dtstart: null,
          dtend: null,
          due: null,
          allDay: false,
          timezone: null,
          status: "CONFIRMED",
          priority: 0,
          isRecurring: false,
          relatedToUid: null,
          sourceNoteId: null,
          categories: [],
          colorOverride: null,
        },
      },
    });

    const afterDelete: CalendarConfigState = {
      ...SAMPLE_CONFIG,
      calendars: [SAMPLE_CONFIG.calendars[0]],
    };
    mocks.deleteCalendar.mockResolvedValueOnce(afterDelete);
    const updatedCfg = await useCalendarStore
      .getState()
      .deleteCalendar("personal", { mode: "trash" });
    expect(updatedCfg).toEqual(afterDelete);
    expect(useCalendarStore.getState().calendars).toHaveLength(1);

    mocks.deleteCalendarItem.mockResolvedValueOnce(undefined);
    const deleted = await useCalendarStore.getState().deleteItem("evt-del", "all");
    expect(deleted).toBe(true);
    expect(useCalendarStore.getState().itemsByUidCache["evt-del"]).toBeUndefined();
    expect(useCalendarStore.getState().occurrences).toHaveLength(0);
    expect(useCalendarStore.getState().unscheduledTasks).toHaveLength(0);
    expect(useCalendarStore.getState().overdueTasks).toHaveLength(0);
  });

  it("resetForVaultChange clears caches and ignores stale async responses from the prior Vault", async () => {
    const dCalendars = deferred<CalendarConfigState>();
    const dOccurrences = deferred<CalendarOccurrence[]>();
    const dUnscheduled = deferred<CalendarItemSummary[]>();
    const dOverdue = deferred<CalendarItemSummary[]>();
    const dToggle = deferred<TaskCompletionResult>();

    mocks.listCalendars.mockReturnValueOnce(dCalendars.promise);
    mocks.listCalendarOccurrences.mockReturnValueOnce(dOccurrences.promise);
    mocks.listUnscheduledTasks.mockReturnValueOnce(dUnscheduled.promise);
    mocks.listOverdueTasks.mockReturnValueOnce(dOverdue.promise);
    mocks.toggleTaskCompletion.mockReturnValueOnce(dToggle.promise);

    useCalendarStore.setState({
      query: "calculo",
      kindFilter: "vtodo",
      hideCompleted: true,
      quickCreate: { isOpen: true, defaultKind: "vtodo" },
    });

    const loadPromise = useCalendarStore
      .getState()
      .loadCalendarWindow("2026-12-21T00:00:00Z", "2026-12-28T00:00:00Z");
    const togglePromise = useCalendarStore
      .getState()
      .toggleTaskCompletion("old-task@fn", "2026-12-22", true);

    useCalendarStore.getState().resetForVaultChange();

    const cleared = useCalendarStore.getState();
    expect(cleared.config).toBeNull();
    expect(cleared.calendars).toEqual([]);
    expect(cleared.occurrences).toEqual([]);
    expect(cleared.unscheduledTasks).toEqual([]);
    expect(cleared.overdueTasks).toEqual([]);
    expect(cleared.itemsByUidCache).toEqual({});
    expect(cleared.query).toBe("");
    expect(cleared.kindFilter).toBe("all");
    expect(cleared.hideCompleted).toBe(false);
    expect(cleared.quickCreate.isOpen).toBe(false);
    expect(cleared.isLoading).toBe(false);

    // Stale responses from old Vault resolve later and MUST be ignored.
    dCalendars.resolve(SAMPLE_CONFIG);
    dOccurrences.resolve([makeOccurrence({ uid: "stale-occ" })]);
    dUnscheduled.resolve([makeSummary({ uid: "stale-unsched" })]);
    dOverdue.resolve([makeSummary({ uid: "stale-overdue" })]);
    dToggle.resolve({
      item: makeDetail({ uid: "stale-toggle" }),
      notePatch: null,
      nextOccurrenceStart: "2026-12-29",
    });

    await Promise.all([loadPromise, togglePromise]);

    const after = useCalendarStore.getState();
    expect(after.config).toBeNull();
    expect(after.calendars).toEqual([]);
    expect(after.occurrences).toEqual([]);
    expect(after.unscheduledTasks).toEqual([]);
    expect(after.overdueTasks).toEqual([]);
    expect(after.itemsByUidCache).toEqual({});
    expect(useWorkspaceStore.getState().toasts).toHaveLength(0);
  });

  it("refreshes cached dtstart/dtend for moved non-recurring occurrences while preserving recurring series metadata", async () => {
    useCalendarStore.getState().primeItemsCache([
      makeDetail({
        uid: "evt-single@fn",
        kind: "vevent",
        summary: "Reunión",
        dtstart: "2026-12-22T09:00:00Z",
        dtend: "2026-12-22T10:00:00Z",
        due: null,
        allDay: false,
        status: "CONFIRMED",
        recurrence: null,
      }),
      makeDetail({
        uid: "todo-series@fn",
        summary: "Hábito diario",
        dtstart: "2026-12-01",
        due: "2026-12-01",
        status: "NEEDS-ACTION",
      }),
    ]);

    mocks.listCalendarOccurrences.mockResolvedValueOnce([
      makeOccurrence({
        uid: "evt-single@fn",
        summary: "Reunión movida",
        start: "2026-12-23T14:00:00Z",
        end: "2026-12-23T15:00:00Z",
        isRecurring: false,
      }),
      makeOccurrence({
        uid: "todo-series@fn",
        kind: "vtodo",
        summary: "Hábito diario",
        start: "2026-12-22",
        end: null,
        due: "2026-12-22",
        allDay: true,
        status: "COMPLETED",
        isRecurring: true,
      }),
    ]);

    await useCalendarStore
      .getState()
      .loadOccurrences("2026-12-21T00:00:00Z", "2026-12-28T00:00:00Z");

    const cache = useCalendarStore.getState().itemsByUidCache;
    expect(cache["evt-single@fn"]?.dtstart).toBe("2026-12-23T14:00:00Z");
    expect(cache["evt-single@fn"]?.summary).toBe("Reunión movida");
    expect(cache["todo-series@fn"]?.dtstart).toBe("2026-12-01");
    expect(cache["todo-series@fn"]?.status).toBe("NEEDS-ACTION");
  });

  it("deleteCalendar evicts trashed calendar items and remaps moved items in itemsByUidCache (and calendarsUpdated evicts removed calendars)", async () => {
    useCalendarStore.setState({
      config: SAMPLE_CONFIG,
      calendars: SAMPLE_CONFIG.calendars,
    });
    useCalendarStore.getState().primeItemsCache([
      makeSummary({ uid: "pers-1", calendarId: "personal", summary: "Cita 1" }),
      makeSummary({ uid: "pers-2", calendarId: "personal", summary: "Cita 2" }),
      makeSummary({ uid: "doc-1", calendarId: "docencia", summary: "Clase 1" }),
    ]);

    const afterDelete: CalendarConfigState = {
      ...SAMPLE_CONFIG,
      calendars: [SAMPLE_CONFIG.calendars[0]],
    };
    mocks.deleteCalendar.mockResolvedValueOnce(afterDelete);
    await useCalendarStore
      .getState()
      .deleteCalendar("personal", { mode: "trash" });

    let cache = useCalendarStore.getState().itemsByUidCache;
    expect(cache["pers-1"]).toBeUndefined();
    expect(cache["pers-2"]).toBeUndefined();
    expect(cache["doc-1"]?.calendarId).toBe("docencia");

    // mode: "moveTo" remaps calendarId in cache immediately.
    useCalendarStore.setState({
      config: SAMPLE_CONFIG,
      calendars: SAMPLE_CONFIG.calendars,
    });
    useCalendarStore.getState().primeItemsCache([
      makeSummary({ uid: "pers-move", calendarId: "personal", summary: "Mover" }),
    ]);
    mocks.deleteCalendar.mockResolvedValueOnce(afterDelete);
    await useCalendarStore
      .getState()
      .deleteCalendar("personal", { mode: "moveTo", calendarId: "docencia" });

    cache = useCalendarStore.getState().itemsByUidCache;
    expect(cache["pers-move"]?.calendarId).toBe("docencia");
    expect(cache["doc-1"]?.calendarId).toBe("docencia");

    // External calendarsUpdated removing "personal" evicts stale entries from cache.
    useCalendarStore.setState({
      config: SAMPLE_CONFIG,
      calendars: SAMPLE_CONFIG.calendars,
    });
    useCalendarStore.getState().primeItemsCache([
      makeSummary({ uid: "pers-ext", calendarId: "personal", summary: "Externa" }),
    ]);
    mocks.listCalendars.mockResolvedValueOnce(afterDelete);
    await useCalendarStore.getState().handleCalendarChanged({
      kind: "calendarsUpdated",
      calendarId: "",
      uid: null,
      relPath: ".flownotes/calendars/calendars.json",
    });

    cache = useCalendarStore.getState().itemsByUidCache;
    expect(cache["pers-ext"]).toBeUndefined();
    expect(cache["doc-1"]?.calendarId).toBe("docencia");
  });

  it("ignores single-instance overrides over master recurring cache entries and clears stale overdue fields on detail/occurrence updates", async () => {
    const masterDetail = makeDetail({
      uid: "series-ov@fn",
      kind: "vevent",
      summary: "Seminario semanal",
      description: "Descripción maestra",
      location: "Sala A",
      url: "https://example.com/master",
      priority: 3,
      categories: ["maestro"],
      colorOverride: "blue",
      percentComplete: 0,
      completedAt: null,
      alarms: [{ trigger: "-PT15M", relatedEnd: false, description: "Aviso maestro" }],
      dtstart: "2026-12-01T10:00:00Z",
      status: "CONFIRMED",
    });
    useCalendarStore.getState().primeItemsCache([
      masterDetail,
      makeSummary({
        uid: "overdue-fix@fn",
        summary: "Entrega atrasada",
        due: "2026-12-20",
        allDay: true,
        overdueOccurrenceStart: "2026-12-20",
        missedCount: 3,
      }),
      makeSummary({
        uid: "overdue-occ@fn",
        summary: "Otra atrasada",
        due: "2026-12-19",
        allDay: true,
        overdueOccurrenceStart: "2026-12-19",
        missedCount: 2,
      }),
    ]);

    mocks.listCalendarOccurrences.mockResolvedValueOnce([
      // Override for an existing master must NOT clobber master metadata.
      makeOccurrence({
        uid: "series-ov@fn",
        kind: "vevent",
        summary: "Sesión especial (movida)",
        description: "Solo hoy",
        location: "Auditorio",
        url: "https://example.com/override",
        priority: 1,
        categories: ["especial"],
        colorOverride: "red",
        percentComplete: 100,
        completedAt: "2026-12-22T12:00:00Z",
        alarms: [{ trigger: "-PT5M", relatedEnd: false, description: "Aviso hoy" }],
        start: "2026-12-22T15:00:00Z",
        status: "CANCELLED",
        isRecurring: true,
        isOverride: true,
      }),
      // Override for an unseen UID seeds the cache normally.
      makeOccurrence({
        uid: "unseen-ov@fn",
        kind: "vevent",
        summary: "Solo override",
        isRecurring: true,
        isOverride: true,
      }),
      // Non-overdue occurrence clears stale overdue fields.
      makeOccurrence({
        uid: "overdue-occ@fn",
        kind: "vtodo",
        summary: "Otra atrasada reprogramada",
        start: "2026-12-28",
        end: null,
        due: "2026-12-28",
        allDay: true,
        status: "NEEDS-ACTION",
        isRecurring: false,
      }),
    ]);

    await useCalendarStore
      .getState()
      .loadOccurrences("2026-12-21T00:00:00Z", "2026-12-29T00:00:00Z");

    let cache = useCalendarStore.getState().itemsByUidCache;
    expect(cache["series-ov@fn"]?.summary).toBe("Seminario semanal");
    expect(cache["series-ov@fn"]?.description).toBe("Descripción maestra");
    expect(cache["series-ov@fn"]?.location).toBe("Sala A");
    expect(cache["series-ov@fn"]?.url).toBe("https://example.com/master");
    expect(cache["series-ov@fn"]?.priority).toBe(3);
    expect(cache["series-ov@fn"]?.categories).toEqual(["maestro"]);
    expect(cache["series-ov@fn"]?.colorOverride).toBe("blue");
    expect(cache["series-ov@fn"]?.percentComplete).toBe(0);
    expect(cache["series-ov@fn"]?.completedAt).toBeNull();
    expect(cache["series-ov@fn"]?.alarms).toEqual([
      { trigger: "-PT15M", relatedEnd: false, description: "Aviso maestro" },
    ]);
    expect(cache["series-ov@fn"]?.status).toBe("CONFIRMED");
    expect(cache["unseen-ov@fn"]?.summary).toBe("Solo override");
    expect(cache["overdue-occ@fn"]?.overdueOccurrenceStart).toBeUndefined();
    expect(cache["overdue-occ@fn"]?.missedCount).toBeUndefined();

    // Detail update (e.g. getItem / toggleTaskCompletion) clears stale overdue fields.
    mocks.getCalendarItem.mockResolvedValueOnce(
      makeDetail({
        uid: "overdue-fix@fn",
        summary: "Entrega atrasada",
        recurrence: null,
        status: "COMPLETED",
      })
    );
    await useCalendarStore.getState().getItem("overdue-fix@fn");

    cache = useCalendarStore.getState().itemsByUidCache;
    expect(cache["overdue-fix@fn"]?.status).toBe("COMPLETED");
    expect(cache["overdue-fix@fn"]?.overdueOccurrenceStart).toBeUndefined();
    expect(cache["overdue-fix@fn"]?.missedCount).toBeUndefined();

    // In loadCalendarWindow, freshly fetched overdue metadata survives even if occurrences resolve later.
    const dOcc = deferred<CalendarOccurrence[]>();
    mocks.listCalendars.mockResolvedValueOnce(SAMPLE_CONFIG);
    mocks.listCalendarOccurrences.mockReturnValueOnce(dOcc.promise);
    mocks.listUnscheduledTasks.mockResolvedValueOnce([]);
    mocks.listOverdueTasks.mockResolvedValueOnce([
      makeSummary({
        uid: "race-overdue@fn",
        summary: "Tarea vencida",
        due: "2026-12-20",
        allDay: true,
        overdueOccurrenceStart: "2026-12-20",
        missedCount: 4,
      }),
    ]);

    const winPromise = useCalendarStore
      .getState()
      .loadCalendarWindow("2026-12-20T00:00:00Z", "2026-12-28T00:00:00Z");
    await Promise.resolve();
    dOcc.resolve([
      makeOccurrence({
        uid: "race-overdue@fn",
        kind: "vtodo",
        summary: "Tarea vencida",
        start: "2026-12-20",
        end: null,
        due: "2026-12-20",
        allDay: true,
        status: "NEEDS-ACTION",
        isRecurring: false,
      }),
    ]);
    await winPromise;

    cache = useCalendarStore.getState().itemsByUidCache;
    expect(cache["race-overdue@fn"]?.overdueOccurrenceStart).toBe("2026-12-20");
    expect(cache["race-overdue@fn"]?.missedCount).toBe(4);
  });

  it("skips stale freshOverdue re-merge when a newer loadSideTasks supersedes it", async () => {
    const dOccOld = deferred<CalendarOccurrence[]>();
    const dUnschedNew = deferred<CalendarItemSummary[]>();
    const dOverdueNew = deferred<CalendarItemSummary[]>();

    mocks.listCalendars.mockResolvedValueOnce(SAMPLE_CONFIG);
    mocks.listCalendarOccurrences.mockReturnValueOnce(dOccOld.promise);
    mocks.listUnscheduledTasks.mockResolvedValueOnce([]);
    mocks.listOverdueTasks.mockResolvedValueOnce([
      makeSummary({
        uid: "stale-overdue-race@fn",
        summary: "Vencida vieja",
        due: "2026-12-20",
        allDay: true,
        overdueOccurrenceStart: "2026-12-20",
        missedCount: 5,
      }),
    ]);

    const oldWinPromise = useCalendarStore
      .getState()
      .loadCalendarWindow("2026-12-20T00:00:00Z", "2026-12-28T00:00:00Z");

    // Let the first loadSideTasks resolve with missedCount: 5 while dOccOld is still pending.
    await Promise.resolve();
    await Promise.resolve();
    expect(
      useCalendarStore.getState().itemsByUidCache["stale-overdue-race@fn"]
        ?.missedCount
    ).toBe(5);

    // Start a newer loadSideTasks that updates missedCount to 1.
    mocks.listUnscheduledTasks.mockReturnValueOnce(dUnschedNew.promise);
    mocks.listOverdueTasks.mockReturnValueOnce(dOverdueNew.promise);
    const newerSidePromise = useCalendarStore.getState().loadSideTasks();
    dUnschedNew.resolve([]);
    dOverdueNew.resolve([
      makeSummary({
        uid: "stale-overdue-race@fn",
        summary: "Vencida nueva",
        due: "2026-12-21",
        allDay: true,
        overdueOccurrenceStart: "2026-12-21",
        missedCount: 1,
      }),
    ]);
    await newerSidePromise;

    // Now resolve the old loadOccurrences; old freshOverdue (missedCount: 5) must NOT clobber newer state (missedCount: 1).
    dOccOld.resolve([]);
    await oldWinPromise;

    const entry =
      useCalendarStore.getState().itemsByUidCache["stale-overdue-race@fn"];
    expect(entry?.missedCount).toBe(1);
    expect(entry?.overdueOccurrenceStart).toBe("2026-12-21");
    expect(entry?.summary).toBe("Vencida nueva");
  });

  it("evicts itemsByUidCache on deleteItem with 'this'/'following' for non-recurring items while preserving recurring items", async () => {
    useCalendarStore.getState().primeItemsCache([
      makeSummary({ uid: "single-this@fn", isRecurring: false }),
      makeSummary({ uid: "single-follow@fn", isRecurring: false }),
      makeSummary({ uid: "rec-this@fn", isRecurring: true }),
    ]);
    mocks.deleteCalendarItem.mockResolvedValue(undefined);

    const ok1 = await useCalendarStore
      .getState()
      .deleteItem("single-this@fn", "this", "2026-12-22");
    expect(ok1).toBe(true);
    expect(
      useCalendarStore.getState().itemsByUidCache["single-this@fn"]
    ).toBeUndefined();

    const ok2 = await useCalendarStore
      .getState()
      .deleteItem("single-follow@fn", "following", "2026-12-22");
    expect(ok2).toBe(true);
    expect(
      useCalendarStore.getState().itemsByUidCache["single-follow@fn"]
    ).toBeUndefined();

    const ok3 = await useCalendarStore
      .getState()
      .deleteItem("rec-this@fn", "this", "2026-12-22");
    expect(ok3).toBe(true);
    expect(
      useCalendarStore.getState().itemsByUidCache["rec-this@fn"]
    ).toBeDefined();
  });
});
