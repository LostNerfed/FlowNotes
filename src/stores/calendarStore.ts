import { create } from "zustand";
import { ES } from "../i18n/es";
import { api } from "../lib/ipc";
import type {
  AlarmDef,
  CalendarChangeEvent,
  CalendarConfigState,
  CalendarDef,
  CalendarItemDetail,
  CalendarItemKind,
  CalendarItemSummary,
  CalendarOccurrence,
  CreateCalendarInput,
  CreateCalendarItemInput,
  DeleteCalendarTarget,
  ImportIcsResult,
  RecurrenceScope,
  RecurrenceSpec,
  TaskCompletionResult,
  TaskListItem,
  UpdateCalendarInput,
  UpdateCalendarItemInput,
  UpdateCalendarPreferencesInput,
} from "../lib/types";
import { useWorkspaceStore } from "./workspaceStore";

export type CalendarViewMode = "day" | "week" | "month" | "list";
export type CalendarKindFilter = "all" | CalendarItemKind;

export interface CalendarFilters {
  query: string;
  kindFilter: CalendarKindFilter;
  hideCompleted: boolean;
}

export interface QuickCreateState {
  isOpen: boolean;
  defaultKind?: CalendarItemKind;
  date?: string;
  startTime?: string;
  endTime?: string;
  allDay?: boolean;
  relatedToUid?: string | null;
  sourceNoteId?: string | null;
}

export interface CachedCalendarItem {
  uid: string;
  calendarId: string;
  kind: CalendarItemKind;
  summary: string;
  dtstart: string | null;
  dtend: string | null;
  due: string | null;
  allDay: boolean;
  timezone: string | null;
  status: string;
  priority: number;
  isRecurring: boolean;
  relatedToUid: string | null;
  sourceNoteId: string | null;
  categories: string[];
  colorOverride: string | null;
  overdueOccurrenceStart?: string | null;
  missedCount?: number;
  description?: string;
  bodyMd?: string;
  location?: string | null;
  url?: string | null;
  duration?: string | null;
  percentComplete?: number | null;
  completedAt?: string | null;
  recurrence?: RecurrenceSpec | null;
  alarms?: AlarmDef[];
  childTaskCount?: number;
}

export type CacheableCalendarItem =
  | CalendarItemDetail
  | CalendarItemSummary
  | CalendarOccurrence;

let occurrencesSeq = 0;
let allTasksSeq = 0;
let sideTasksSeq = 0;

function formatError(err: unknown): string {
  if (/stale_content|stale revision|content.changed/i.test(typeof err === "string" ? err : err instanceof Error ? err.message : "")) return ES.sync.staleContent;
  if (typeof err === "string" && err.trim().length > 0) return err;
  if (err instanceof Error && err.message.trim().length > 0) return err.message;
  return ES.errors.generic;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftAnchorDate(
  dateIso: string,
  view: CalendarViewMode,
  direction: -1 | 1
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  const dt = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date();

  if (view === "day") {
    dt.setDate(dt.getDate() + direction);
  } else if (view === "week") {
    dt.setDate(dt.getDate() + direction * 7);
  } else if (view === "month") {
    const targetMonth = dt.getMonth() + direction;
    const origDay = dt.getDate();
    dt.setDate(1);
    dt.setMonth(targetMonth);
    const maxDay = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate();
    dt.setDate(Math.min(origDay, maxDay));
  } else {
    dt.setDate(dt.getDate() + direction * 30);
  }

  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Formats an RFC 5545/ISO date or datetime in Spanish without shifting bare
 * `YYYY-MM-DD` strings backwards in negative UTC offset timezones.
 */
export function formatOccurrenceDate(raw: string): string {
  const trimmed = raw.trim();
  const bareDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (bareDate) {
    const dt = new Date(
      Number(bareDate[1]),
      Number(bareDate[2]) - 1,
      Number(bareDate[3])
    );
    return new Intl.DateTimeFormat("es", { dateStyle: "medium" }).format(dt);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return trimmed;
  }
  return new Intl.DateTimeFormat("es", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

function normalizeSearchText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function isCompletedTask(kind: CalendarItemKind, status: string): boolean {
  return kind === "vtodo" && status.toUpperCase() === "COMPLETED";
}

function matchesQuery(
  queryNorm: string,
  fields: Array<string | null | undefined>
): boolean {
  if (!queryNorm) return true;
  return fields.some(
    (field) => field && normalizeSearchText(field).includes(queryNorm)
  );
}

function buildVisibilityMap(calendars: CalendarDef[]): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const cal of calendars) {
    map.set(cal.id, cal.visible);
  }
  return map;
}

export function filterCalendarOccurrences(
  occurrences: CalendarOccurrence[],
  calendars: CalendarDef[],
  filters: CalendarFilters
): CalendarOccurrence[] {
  const visibility = buildVisibilityMap(calendars);
  const queryNorm = normalizeSearchText(filters.query);

  return occurrences.filter((occ) => {
    if (visibility.get(occ.calendarId) === false) return false;
    if (filters.kindFilter !== "all" && occ.kind !== filters.kindFilter) {
      return false;
    }
    if (filters.hideCompleted && isCompletedTask(occ.kind, occ.status)) {
      return false;
    }
    return matchesQuery(queryNorm, [
      occ.summary,
      occ.description,
      occ.location,
      ...occ.categories,
    ]);
  });
}

export function filterCalendarSummaries(
  items: CalendarItemSummary[],
  calendars: CalendarDef[],
  filters: CalendarFilters
): CalendarItemSummary[] {
  const visibility = buildVisibilityMap(calendars);
  const queryNorm = normalizeSearchText(filters.query);

  return items.filter((item) => {
    if (visibility.get(item.calendarId) === false) return false;
    if (filters.kindFilter !== "all" && item.kind !== filters.kindFilter) {
      return false;
    }
    if (filters.hideCompleted && isCompletedTask(item.kind, item.status)) {
      return false;
    }
    return matchesQuery(queryNorm, [item.summary, ...item.categories]);
  });
}

function isDetailItem(
  item: CacheableCalendarItem
): item is CalendarItemDetail {
  return "childTasks" in item;
}

function isOccurrenceItem(
  item: CacheableCalendarItem
): item is CalendarOccurrence {
  return "occurrenceStart" in item;
}

function mergeCachedItem(
  existing: CachedCalendarItem | undefined,
  item: CacheableCalendarItem
): CachedCalendarItem {
  if (isDetailItem(item)) {
    const {
      overdueOccurrenceStart: _prevOverdue,
      missedCount: _prevMissed,
      ...base
    } = existing ?? {};
    return {
      ...base,
      uid: item.uid,
      calendarId: item.calendarId,
      kind: item.kind,
      summary: item.summary,
      dtstart: item.dtstart,
      dtend: item.dtend,
      due: item.due,
      allDay: item.allDay,
      timezone: item.timezone,
      status: item.status,
      priority: item.priority,
      isRecurring: item.recurrence !== null || item.rdates.length > 0,
      relatedToUid: item.relatedToUid,
      sourceNoteId: item.sourceNoteId,
      categories: item.categories,
      colorOverride: item.colorOverride,
      description: item.description,
      bodyMd: item.bodyMd,
      location: item.location,
      url: item.url,
      duration: item.duration,
      percentComplete: item.percentComplete,
      completedAt: item.completedAt,
      recurrence: item.recurrence,
      alarms: item.alarms,
      childTaskCount: item.childTasks.length,
    };
  }

  if (isOccurrenceItem(item)) {
    // Do not let single-instance RECURRENCE-ID overrides clobber master series metadata.
    if (existing?.isRecurring && item.isRecurring && item.isOverride) {
      return existing;
    }
    const keepSeriesMeta = Boolean(existing?.isRecurring && item.isRecurring);
    const {
      overdueOccurrenceStart: _prevOverdue,
      missedCount: _prevMissed,
      ...base
    } = existing ?? {};
    return {
      ...base,
      uid: item.uid,
      calendarId: item.calendarId,
      kind: item.kind,
      summary: item.summary,
      dtstart: keepSeriesMeta ? existing?.dtstart ?? item.start : item.start,
      dtend: keepSeriesMeta ? existing?.dtend ?? item.end : item.end,
      due: item.due ?? (keepSeriesMeta ? existing?.due ?? null : null),
      allDay: item.allDay,
      timezone: item.timezone,
      status: keepSeriesMeta ? existing!.status : item.status,
      priority: item.priority,
      isRecurring: item.isRecurring,
      relatedToUid: item.relatedToUid,
      sourceNoteId: item.sourceNoteId,
      categories: item.categories,
      colorOverride: item.colorOverride,
      description: item.description,
      location: item.location,
      url: item.url,
      percentComplete: item.percentComplete,
      completedAt: item.completedAt,
      alarms: item.alarms,
    };
  }

  return {
    ...existing,
    uid: item.uid,
    calendarId: item.calendarId,
    kind: item.kind,
    summary: item.summary,
    dtstart: item.dtstart,
    dtend: item.dtend,
    due: item.due,
    allDay: item.allDay,
    timezone: item.timezone,
    status: item.status,
    priority: item.priority,
    isRecurring: item.isRecurring,
    relatedToUid: item.relatedToUid,
    sourceNoteId: item.sourceNoteId,
    categories: item.categories,
    colorOverride: item.colorOverride,
    overdueOccurrenceStart: item.overdueOccurrenceStart,
    missedCount: item.missedCount,
  };
}

function reconcileCacheForDeletedCalendar(
  cache: Record<string, CachedCalendarItem>,
  calendarId: string,
  target: DeleteCalendarTarget
): Record<string, CachedCalendarItem> {
  let changed = false;
  const next: Record<string, CachedCalendarItem> = {};
  for (const [uid, entry] of Object.entries(cache)) {
    if (entry.calendarId !== calendarId) {
      next[uid] = entry;
      continue;
    }
    changed = true;
    if (target.mode === "moveTo") {
      next[uid] = { ...entry, calendarId: target.calendarId };
    }
  }
  return changed ? next : cache;
}

function evictCalendarsFromCache(
  cache: Record<string, CachedCalendarItem>,
  removedCalendarIds: Set<string>
): Record<string, CachedCalendarItem> {
  if (removedCalendarIds.size === 0) return cache;
  let changed = false;
  const next: Record<string, CachedCalendarItem> = {};
  for (const [uid, entry] of Object.entries(cache)) {
    if (removedCalendarIds.has(entry.calendarId)) {
      changed = true;
    } else {
      next[uid] = entry;
    }
  }
  return changed ? next : cache;
}

function mergeItemsIntoCache(
  cache: Record<string, CachedCalendarItem>,
  items: CacheableCalendarItem[]
): Record<string, CachedCalendarItem> {
  if (items.length === 0) return cache;
  const next = { ...cache };
  for (const item of items) {
    next[item.uid] = mergeCachedItem(next[item.uid], item);
  }
  return next;
}

const DEFAULT_QUICK_CREATE: QuickCreateState = { isOpen: false };

interface CalendarState {
  config: CalendarConfigState | null;
  calendars: CalendarDef[];
  allTasks: TaskListItem[];
  taskCatalogActive: boolean;
  taskCatalogError: string | null;
  refreshAllTasks: () => Promise<void>;
  occurrences: CalendarOccurrence[];
  unscheduledTasks: CalendarItemSummary[];
  overdueTasks: CalendarItemSummary[];
  itemsByUidCache: Record<string, CachedCalendarItem>;
  activeView: CalendarViewMode;
  anchorDate: string;
  rangeStart: string | null;
  rangeEnd: string | null;
  listExtraDays: number;
  query: string;
  kindFilter: CalendarKindFilter;
  hideCompleted: boolean;
  quickCreate: QuickCreateState;
  isLoading: boolean;
  error: string | null;
  vaultEpoch: number;

  setActiveView: (view: CalendarViewMode) => void;
  setAnchorDate: (dateIso: string) => void;
  navigateAnchor: (direction: -1 | 1) => void;
  goToToday: () => void;
  loadMoreListDays: () => void;
  setQuery: (query: string) => void;
  setKindFilter: (kindFilter: CalendarKindFilter) => void;
  setHideCompleted: (hideCompleted: boolean) => void;
  openQuickCreate: (initial?: Partial<Omit<QuickCreateState, "isOpen">>) => void;
  closeQuickCreate: () => void;
  primeItemsCache: (items: CacheableCalendarItem[]) => void;
  clearError: () => void;
  resetForVaultChange: () => void;

  loadCalendars: () => Promise<CalendarConfigState | null>;
  updatePreferences: (
    input: UpdateCalendarPreferencesInput
  ) => Promise<CalendarConfigState | null>;
  createCalendar: (input: CreateCalendarInput) => Promise<CalendarDef | null>;
  updateCalendar: (input: UpdateCalendarInput) => Promise<CalendarDef | null>;
  deleteCalendar: (
    calendarId: string,
    target: DeleteCalendarTarget
  ) => Promise<CalendarConfigState | null>;
  loadOccurrences: (
    rangeStart: string,
    rangeEnd: string,
    calendarIds?: string[]
  ) => Promise<CalendarOccurrence[]>;
  loadSideTasks: (
    nowIso?: string,
    calendarIds?: string[]
  ) => Promise<{ overdueTasks: CalendarItemSummary[]; seq: number } | null>;
  loadCalendarWindow: (
    rangeStart: string,
    rangeEnd: string,
    options?: { nowIso?: string; calendarIds?: string[] }
  ) => Promise<void>;
  refreshLoadedWindow: () => Promise<void>;
  getItem: (uid: string) => Promise<CalendarItemDetail | null>;
  createItem: (
    input: CreateCalendarItemInput
  ) => Promise<CalendarItemDetail | null>;
  updateItem: (
    input: UpdateCalendarItemInput
  ) => Promise<CalendarItemDetail | null>;
  toggleTaskCompletion: (
    uid: string,
    occurrenceStart: string | null | undefined,
    completed: boolean,
    expectedContentHash?: string
  ) => Promise<TaskCompletionResult | null>;
  deleteItem: (
    uid: string,
    scope?: RecurrenceScope,
    occurrenceStart?: string | null,
    expectedContentHash?: string
  ) => Promise<boolean>;
  importIcs: (
    calendarId: string,
    icsContent: string
  ) => Promise<ImportIcsResult | null>;
  handleCalendarChanged: (event: CalendarChangeEvent) => Promise<void>;
}

export const useCalendarStore = create<CalendarState>((set, get) => ({
  config: null,
  calendars: [],
  occurrences: [],
  allTasks: [],
  taskCatalogActive: false,
  taskCatalogError: null,
  unscheduledTasks: [],
  overdueTasks: [],
  itemsByUidCache: {},
  activeView: "week",
  anchorDate: getLocalTodayIso(),
  rangeStart: null,
  rangeEnd: null,
  listExtraDays: 0,
  query: "",
  kindFilter: "all",
  hideCompleted: false,
  quickCreate: DEFAULT_QUICK_CREATE,
  isLoading: false,
  error: null,
  vaultEpoch: 0,

  setActiveView(view: CalendarViewMode) {
    set({ activeView: view });
  },

  setAnchorDate(dateIso: string) {
    set({ anchorDate: dateIso, listExtraDays: 0 });
  },

  navigateAnchor(direction: -1 | 1) {
    const { anchorDate, activeView } = get();
    set({
      anchorDate: shiftAnchorDate(anchorDate, activeView, direction),
      listExtraDays: 0,
    });
  },

  goToToday() {
    set({ anchorDate: getLocalTodayIso(), listExtraDays: 0 });
  },

  loadMoreListDays() {
    set((state) => ({ listExtraDays: state.listExtraDays + 30 }));
  },

  setQuery(query: string) {
    set({ query });
  },

  setKindFilter(kindFilter: CalendarKindFilter) {
    set({ kindFilter });
  },

  setHideCompleted(hideCompleted: boolean) {
    set({ hideCompleted });
  },

  openQuickCreate(initial?: Partial<Omit<QuickCreateState, "isOpen">>) {
    set({ quickCreate: { isOpen: true, ...initial } });
  },

  closeQuickCreate() {
    set({ quickCreate: DEFAULT_QUICK_CREATE });
  },

  primeItemsCache(items: CacheableCalendarItem[]) {
    if (items.length === 0) return;
    set((state) => ({
      itemsByUidCache: mergeItemsIntoCache(state.itemsByUidCache, items),
    }));
  },

  clearError() {
    set({ error: null });
  },

  resetForVaultChange() {
    occurrencesSeq += 1;
    sideTasksSeq += 1;
    set((state) => ({
      config: null,
      calendars: [],
      occurrences: [],
      allTasks: [],
      taskCatalogActive: false,
      taskCatalogError: null,
      unscheduledTasks: [],
      overdueTasks: [],
      itemsByUidCache: {},
      rangeStart: null,
      rangeEnd: null,
      listExtraDays: 0,
      query: "",
      kindFilter: "all",
      hideCompleted: false,
      quickCreate: DEFAULT_QUICK_CREATE,
      isLoading: false,
      error: null,
      vaultEpoch: state.vaultEpoch + 1,
    }));
  },

  async loadCalendars(): Promise<CalendarConfigState | null> {
    const epoch = get().vaultEpoch;
    try {
      const config = await api.listCalendars();
      if (epoch !== get().vaultEpoch) return null;
      set({ config, calendars: config.calendars, error: null });
      return config;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async updatePreferences(
    input: UpdateCalendarPreferencesInput
  ): Promise<CalendarConfigState | null> {
    const epoch = get().vaultEpoch;
    try {
      const config = await api.updateCalendarPreferences(input);
      if (epoch !== get().vaultEpoch) return null;
      set({ config, calendars: config.calendars, error: null });
      useWorkspaceStore
        .getState()
        .addToast(ES.settings.calendar.savedToast, "success");
      return config;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async createCalendar(
    input: CreateCalendarInput
  ): Promise<CalendarDef | null> {
    const epoch = get().vaultEpoch;
    try {
      const created = await api.createCalendar(input);
      if (epoch !== get().vaultEpoch) return null;
      set((state) => {
        const calendars = [...state.calendars, created].sort(
          (a, b) => a.sortOrder - b.sortOrder
        );
        return {
          calendars,
          config: state.config ? { ...state.config, calendars } : state.config,
          error: null,
        };
      });
      useWorkspaceStore
        .getState()
        .addToast(ES.calendar.toast.calendarCreated, "success");
      return created;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async updateCalendar(
    input: UpdateCalendarInput
  ): Promise<CalendarDef | null> {
    const epoch = get().vaultEpoch;
    try {
      const updated = await api.updateCalendar(input);
      if (epoch !== get().vaultEpoch) return null;
      set((state) => {
        const calendars = state.calendars
          .map((cal) => {
            if (cal.id === updated.id) return updated;
            if (updated.isDefault && cal.isDefault) {
              return { ...cal, isDefault: false };
            }
            return cal;
          })
          .sort((a, b) => a.sortOrder - b.sortOrder);
        return {
          calendars,
          config: state.config ? { ...state.config, calendars } : state.config,
          error: null,
        };
      });
      return updated;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async deleteCalendar(
    calendarId: string,
    target: DeleteCalendarTarget
  ): Promise<CalendarConfigState | null> {
    const epoch = get().vaultEpoch;
    try {
      const config = await api.deleteCalendar(calendarId, target);
      if (epoch !== get().vaultEpoch) return null;
      set((state) => ({
        config,
        calendars: config.calendars,
        itemsByUidCache: reconcileCacheForDeletedCalendar(
          state.itemsByUidCache,
          calendarId,
          target
        ),
        ...(target.mode === "trash"
          ? {
              occurrences: state.occurrences.filter(
                (o) => o.calendarId !== calendarId
              ),
              unscheduledTasks: state.unscheduledTasks.filter(
                (t) => t.calendarId !== calendarId
              ),
              overdueTasks: state.overdueTasks.filter(
                (t) => t.calendarId !== calendarId
              ),
            }
          : {
              occurrences: state.occurrences.map((o) =>
                o.calendarId === calendarId
                  ? { ...o, calendarId: target.calendarId }
                  : o
              ),
              unscheduledTasks: state.unscheduledTasks.map((t) =>
                t.calendarId === calendarId
                  ? { ...t, calendarId: target.calendarId }
                  : t
              ),
              overdueTasks: state.overdueTasks.map((t) =>
                t.calendarId === calendarId
                  ? { ...t, calendarId: target.calendarId }
                  : t
              ),
            }),
        error: null,
      }));
      useWorkspaceStore
        .getState()
        .addToast(ES.calendar.toast.calendarDeleted, "success");
      await get().refreshLoadedWindow();
      return config;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async loadOccurrences(
    rangeStart: string,
    rangeEnd: string,
    calendarIds?: string[]
  ): Promise<CalendarOccurrence[]> {
    const epoch = get().vaultEpoch;
    const seq = ++occurrencesSeq;
    set({ rangeStart, rangeEnd, error: null });
    try {
      const occurrences = await api.listCalendarOccurrences(
        rangeStart,
        rangeEnd,
        calendarIds
      );
      if (epoch !== get().vaultEpoch || seq !== occurrencesSeq) {
        return get().occurrences;
      }
      set((state) => ({
        occurrences,
        itemsByUidCache: mergeItemsIntoCache(state.itemsByUidCache, occurrences),
      }));
      return occurrences;
    } catch (err) {
      if (epoch === get().vaultEpoch && seq === occurrencesSeq) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return get().occurrences;
    }
  },

  async loadSideTasks(
    nowIso?: string,
    calendarIds?: string[]
  ): Promise<{ overdueTasks: CalendarItemSummary[]; seq: number } | null> {
    const epoch = get().vaultEpoch;
    const seq = ++sideTasksSeq;
    const effectiveNow = nowIso ?? new Date().toISOString();
    try {
      const [unscheduledTasks, overdueTasks] = await Promise.all([
        api.listUnscheduledTasks(calendarIds),
        api.listOverdueTasks(effectiveNow, calendarIds, undefined),
      ]);
      if (epoch !== get().vaultEpoch || seq !== sideTasksSeq) return null;
      set((state) => ({
        unscheduledTasks,
        overdueTasks,
        itemsByUidCache: mergeItemsIntoCache(state.itemsByUidCache, [
          ...unscheduledTasks,
          ...overdueTasks,
        ]),
      }));
      return { overdueTasks, seq };
    } catch (err) {
      if (epoch === get().vaultEpoch && seq === sideTasksSeq) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async loadCalendarWindow(
    rangeStart: string,
    rangeEnd: string,
    options?: { nowIso?: string; calendarIds?: string[] }
  ): Promise<void> {
    const epoch = get().vaultEpoch;
    set({ isLoading: true, error: null });
    try {
      const [, , freshOverdue] = await Promise.all([
        get().loadCalendars(),
        get().loadOccurrences(rangeStart, rangeEnd, options?.calendarIds),
        get().loadSideTasks(options?.nowIso, options?.calendarIds),
      ]);
      // Re-apply freshly fetched overdue summaries in case loadOccurrences resolved after loadSideTasks.
      if (
        epoch === get().vaultEpoch &&
        freshOverdue &&
        sideTasksSeq === freshOverdue.seq &&
        freshOverdue.overdueTasks.length > 0
      ) {
        set((state) => ({
          itemsByUidCache: mergeItemsIntoCache(
            state.itemsByUidCache,
            freshOverdue.overdueTasks
          ),
        }));
      }
    } finally {
      if (epoch === get().vaultEpoch) {
        set({ isLoading: false });
      }
    }
  },

  async refreshAllTasks() {
    const epoch = get().vaultEpoch;
    const seq = ++allTasksSeq;
    try {
      const allTasks = await api.listAllTasks(new Date().toISOString());
      if (epoch === get().vaultEpoch && seq === allTasksSeq) set({ allTasks, taskCatalogError: null });
    } catch (err) {
      if (epoch === get().vaultEpoch && seq === allTasksSeq) set({ taskCatalogError: formatError(err) });
    }
  },

  async refreshLoadedWindow(): Promise<void> {
    const epoch = get().vaultEpoch;
    const { rangeStart, rangeEnd } = get();
    const sidePromise = get().loadSideTasks();
    const occPromise =
      rangeStart && rangeEnd
        ? get().loadOccurrences(rangeStart, rangeEnd)
        : Promise.resolve(null);
    const [freshOverdue] = await Promise.all([sidePromise, occPromise, get().taskCatalogActive && get().refreshAllTasks()]);
    if (
      epoch === get().vaultEpoch &&
      freshOverdue &&
      sideTasksSeq === freshOverdue.seq &&
      freshOverdue.overdueTasks.length > 0
    ) {
      set((state) => ({
        itemsByUidCache: mergeItemsIntoCache(
          state.itemsByUidCache,
          freshOverdue.overdueTasks
        ),
      }));
    }
  },

  async getItem(uid: string): Promise<CalendarItemDetail | null> {
    const epoch = get().vaultEpoch;
    try {
      const detail = await api.getCalendarItem(uid);
      if (epoch !== get().vaultEpoch) return null;
      set((state) => ({
        itemsByUidCache: mergeItemsIntoCache(state.itemsByUidCache, [
          detail,
          ...detail.childTasks,
        ]),
        error: null,
      }));
      return detail;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async createItem(
    input: CreateCalendarItemInput
  ): Promise<CalendarItemDetail | null> {
    const epoch = get().vaultEpoch;
    try {
      const created = await api.createCalendarItem(input);
      if (epoch !== get().vaultEpoch) return null;
      set((state) => ({
        itemsByUidCache: mergeItemsIntoCache(state.itemsByUidCache, [created]),
        error: null,
      }));
      await get().refreshLoadedWindow();
      return created;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async updateItem(
    input: UpdateCalendarItemInput
  ): Promise<CalendarItemDetail | null> {
    const epoch = get().vaultEpoch;
    try {
      const updated = await api.updateCalendarItem(input);
      if (epoch !== get().vaultEpoch) return null;
      set((state) => ({
        itemsByUidCache: mergeItemsIntoCache(state.itemsByUidCache, [
          updated,
          ...updated.childTasks,
        ]),
        error: null,
      }));
      await get().refreshLoadedWindow();
      return updated;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async toggleTaskCompletion(
    uid: string,
    occurrenceStart: string | null | undefined,
    completed: boolean,
    expectedContentHash?: string
  ): Promise<TaskCompletionResult | null> {
    const epoch = get().vaultEpoch;
    try {
      const result = await api.toggleTaskCompletion(
        uid,
        occurrenceStart ?? null,
        completed,
        ...(expectedContentHash ? [expectedContentHash] : []),
      );
      if (epoch !== get().vaultEpoch) return null;
      set((state) => ({
        itemsByUidCache: mergeItemsIntoCache(state.itemsByUidCache, [
          result.item,
        ]),
        error: null,
      }));
      if (completed && result.nextOccurrenceStart) {
        const formatted = formatOccurrenceDate(result.nextOccurrenceStart);
        useWorkspaceStore
          .getState()
          .addToast(
            ES.calendar.toast.taskCompletedNextOccurrence(formatted),
            "success"
          );
      }
      await get().refreshLoadedWindow();
      return result;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async deleteItem(
    uid: string,
    scope?: RecurrenceScope,
    occurrenceStart?: string | null,
    expectedContentHash?: string
  ): Promise<boolean> {
    const epoch = get().vaultEpoch;
    try {
      const shouldEvictNonRecurring = !get().itemsByUidCache[uid]?.isRecurring;
      await api.deleteCalendarItem(uid, scope, occurrenceStart, ...(expectedContentHash ? [expectedContentHash] : []));
      if (epoch !== get().vaultEpoch) return false;
      if (!scope || scope === "all") {
        set((state) => {
          const nextCache = { ...state.itemsByUidCache };
          delete nextCache[uid];
          return {
            itemsByUidCache: nextCache,
            occurrences: state.occurrences.filter((o) => o.uid !== uid),
            unscheduledTasks: state.unscheduledTasks.filter((t) => t.uid !== uid),
            overdueTasks: state.overdueTasks.filter((t) => t.uid !== uid),
            error: null,
          };
        });
      } else {
        if (shouldEvictNonRecurring || !get().itemsByUidCache[uid]?.isRecurring) {
          set((state) => {
            const nextCache = { ...state.itemsByUidCache };
            delete nextCache[uid];
            return { itemsByUidCache: nextCache };
          });
        }
      }
      await get().refreshLoadedWindow();
      return true;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return false;
    }
  },

  async importIcs(
    calendarId: string,
    icsContent: string
  ): Promise<ImportIcsResult | null> {
    const epoch = get().vaultEpoch;
    try {
      const result = await api.importIcs(calendarId, icsContent);
      if (epoch !== get().vaultEpoch) return null;
      useWorkspaceStore
        .getState()
        .addToast(
          ES.calendar.toast.icsImported(
            result.imported,
            result.updated,
            result.skipped
          ),
          result.errors.length > 0 ? "warning" : "success"
        );
      await get().refreshLoadedWindow();
      return result;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
        useWorkspaceStore.getState().addToast(message, "error");
      }
      return null;
    }
  },

  async handleCalendarChanged(event: CalendarChangeEvent): Promise<void> {
    const epoch = get().vaultEpoch;
    if (event.kind === "calendarsUpdated") {
      const prevIds = new Set(get().calendars.map((c) => c.id));
      const updatedConfig = await get().loadCalendars();
      if (epoch !== get().vaultEpoch) return;
      if (updatedConfig) {
        const nextIds = new Set(updatedConfig.calendars.map((c) => c.id));
        const removedIds = new Set(
          [...prevIds].filter((id) => !nextIds.has(id))
        );
        if (removedIds.size > 0) {
          set((state) => ({
            itemsByUidCache: evictCalendarsFromCache(
              state.itemsByUidCache,
              removedIds
            ),
          }));
        }
      }
    } else if (event.kind === "removed" && event.uid) {
      const removedUid = event.uid;
      set((state) => {
        if (!(removedUid in state.itemsByUidCache)) return {};
        const nextCache = { ...state.itemsByUidCache };
        delete nextCache[removedUid];
        return { itemsByUidCache: nextCache };
      });
    }
    await get().refreshLoadedWindow();
  },
}));
