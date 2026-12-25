import {
  ChevronDown,
  ChevronRight,
  GripVertical,
  Link2,
  Plus,
  Repeat,
} from "lucide-react";
import {
  type DragEvent as ReactDragEvent,
  type FormEvent,
  useMemo,
  useState,
} from "react";
import { ES } from "../../i18n/es";
import type { CalendarDef } from "../../lib/types";
import {
  filterCalendarOccurrences,
  filterCalendarSummaries,
  useCalendarStore,
} from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import type { PendingScopeAction } from "./CalendarWorkspace";
import {
  clearActiveDragPayload,
  formatCompactDate,
  getOccurrenceDurationMinutes,
  resolveCalendarColors,
  serializeDragPayload,
} from "./layoutUtils";

export interface CalendarTasksPanelProps {
  onRequestScopeAction?: (action: PendingScopeAction) => void;
}

interface PanelTaskRow {
  key: string;
  uid: string;
  calendarId: string;
  summary: string;
  occurrenceStart: string | null;
  start: string | null;
  end: string | null;
  due: string | null;
  allDay: boolean;
  isRecurring: boolean;
  isCompleted: boolean;
  relatedToUid: string | null;
  colorOverride: string | null;
  missedCount: number;
  durationMinutes: number | null;
  dateLabel: string;
  isOverdue: boolean;
}

export function CalendarTasksPanel({
  onRequestScopeAction: _onRequestScopeAction,
}: CalendarTasksPanelProps) {
  const calendars = useCalendarStore((s) => s.calendars);
  const occurrences = useCalendarStore((s) => s.occurrences);
  const overdueTasks = useCalendarStore((s) => s.overdueTasks);
  const unscheduledTasks = useCalendarStore((s) => s.unscheduledTasks);
  const itemsByUidCache = useCalendarStore((s) => s.itemsByUidCache);
  const query = useCalendarStore((s) => s.query);
  const kindFilter = useCalendarStore((s) => s.kindFilter);
  const hideCompleted = useCalendarStore((s) => s.hideCompleted);
  const createItem = useCalendarStore((s) => s.createItem);
  const toggleTaskCompletion = useCalendarStore((s) => s.toggleTaskCompletion);

  const [draftTitle, setDraftTitle] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [openSections, setOpenSections] = useState({
    overdue: true,
    upcoming: true,
    unscheduled: true,
    completed: false,
  });

  const calendarMap = useMemo(() => {
    const map = new Map<string, CalendarDef>();
    for (const cal of calendars) {
      map.set(cal.id, cal);
    }
    return map;
  }, [calendars]);

  const defaultCalendarId = useMemo(() => {
    const def = calendars.find((c) => c.isDefault && !c.caldav?.readOnly);
    if (def) return def.id;
    const writable = calendars.find((c) => !c.caldav?.readOnly);
    if (writable) return writable.id;
    return calendars[0]?.id ?? "";
  }, [calendars]);

  const filters = useMemo(
    () => ({ query, kindFilter, hideCompleted }),
    [query, kindFilter, hideCompleted]
  );

  const { overdueRows, upcomingRows, unscheduledRows, completedRows } =
    useMemo(() => {
      const overdueKeys = new Set<string>();
      const overdue: PanelTaskRow[] = [];

      const filteredOverdue = filterCalendarSummaries(
        overdueTasks,
        calendars,
        filters
      );
      for (const item of filteredOverdue) {
        if (item.kind !== "vtodo") continue;
        const status = item.status.toUpperCase();
        if (status === "COMPLETED" || status === "CANCELLED") continue;
        const occStart = item.overdueOccurrenceStart ?? item.dtstart ?? null;
        const hasExplicitTimedEnd =
          !item.allDay && Boolean(item.dtstart) && Boolean(item.dtend);
        const durationMinutes = hasExplicitTimedEnd
          ? getOccurrenceDurationMinutes({
              kind: "vtodo",
              start: item.dtstart!,
              end: item.dtend,
              due: item.due,
              allDay: item.allDay,
            })
          : null;
        overdueKeys.add(`${item.uid}|${occStart ?? ""}`);
        overdue.push({
          key: `ov-${item.uid}|${occStart ?? ""}`,
          uid: item.uid,
          calendarId: item.calendarId,
          summary: item.summary,
          occurrenceStart: occStart,
          start: item.dtstart,
          end: item.dtend,
          due: item.due,
          allDay: item.allDay,
          isRecurring: item.isRecurring,
          isCompleted: false,
          relatedToUid: item.relatedToUid,
          colorOverride: item.colorOverride,
          missedCount: item.missedCount,
          durationMinutes,
          dateLabel: formatCompactDate(
            item.overdueOccurrenceStart ?? item.due ?? item.dtstart
          ),
          isOverdue: true,
        });
      }

      const unscheduled: PanelTaskRow[] = [];
      const filteredUnscheduled = filterCalendarSummaries(
        unscheduledTasks,
        calendars,
        filters
      );
      for (const item of filteredUnscheduled) {
        if (item.kind !== "vtodo") continue;
        const status = item.status.toUpperCase();
        if (status === "COMPLETED" || status === "CANCELLED") continue;
        unscheduled.push({
          key: `un-${item.uid}`,
          uid: item.uid,
          calendarId: item.calendarId,
          summary: item.summary,
          occurrenceStart: null,
          start: null,
          end: null,
          due: null,
          allDay: false,
          isRecurring: item.isRecurring,
          isCompleted: false,
          relatedToUid: item.relatedToUid,
          colorOverride: item.colorOverride,
          missedCount: 0,
          durationMinutes: null,
          dateLabel: "",
          isOverdue: false,
        });
      }

      const upcoming: PanelTaskRow[] = [];
      const completed: PanelTaskRow[] = [];
      const completedSeen = new Set<string>();
      const upcomingSeen = new Set<string>();

      const filteredOccs = filterCalendarOccurrences(occurrences, calendars, {
        query,
        kindFilter,
        hideCompleted: false,
      });

      for (const occ of filteredOccs) {
        if (occ.kind !== "vtodo") continue;
        const status = occ.status.toUpperCase();
        if (status === "CANCELLED") continue;
        const key = `${occ.uid}|${occ.occurrenceStart}`;
        if (status === "COMPLETED") {
          if (!hideCompleted && !completedSeen.has(key)) {
            completedSeen.add(key);
            completed.push({
              key: `co-${key}`,
              uid: occ.uid,
              calendarId: occ.calendarId,
              summary: occ.summary,
              occurrenceStart: occ.occurrenceStart,
              start: occ.start,
              end: occ.end,
              due: occ.due,
              allDay: occ.allDay,
              isRecurring: occ.isRecurring,
              isCompleted: true,
              relatedToUid: occ.relatedToUid,
              colorOverride: occ.colorOverride,
              missedCount: 0,
              durationMinutes: getOccurrenceDurationMinutes(occ),
              dateLabel: formatCompactDate(occ.due ?? occ.start),
              isOverdue: false,
            });
          }
          continue;
        }
        if (overdueKeys.has(key) || upcomingSeen.has(key)) continue;
        upcomingSeen.add(key);
        upcoming.push({
          key: `up-${key}`,
          uid: occ.uid,
          calendarId: occ.calendarId,
          summary: occ.summary,
          occurrenceStart: occ.occurrenceStart,
          start: occ.start,
          end: occ.end,
          due: occ.due,
          allDay: occ.allDay,
          isRecurring: occ.isRecurring,
          isCompleted: false,
          relatedToUid: occ.relatedToUid,
          colorOverride: occ.colorOverride,
          missedCount: 0,
          durationMinutes: getOccurrenceDurationMinutes(occ),
          dateLabel: formatCompactDate(occ.due ?? occ.start),
          isOverdue: false,
        });
      }

      if (!hideCompleted && kindFilter !== "vevent") {
        const normalizeText = (s: string) =>
          s
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .trim();
        const normQuery = normalizeText(query);
        for (const cached of Object.values(itemsByUidCache)) {
          if (cached.kind !== "vtodo") continue;
          if (cached.status.toUpperCase() !== "COMPLETED") continue;
          if (calendarMap.get(cached.calendarId)?.visible === false) continue;
          if (
            normQuery &&
            !normalizeText(cached.summary).includes(normQuery) &&
            !cached.categories.some((c) => normalizeText(c).includes(normQuery))
          ) {
            continue;
          }
          const hasAnyCompletedOcc = [...completedSeen].some((k) =>
            k.startsWith(`${cached.uid}|`)
          );
          if (hasAnyCompletedOcc) continue;
          completedSeen.add(`${cached.uid}|`);
          completed.push({
            key: `co-cache-${cached.uid}`,
            uid: cached.uid,
            calendarId: cached.calendarId,
            summary: cached.summary,
            occurrenceStart: cached.dtstart,
            start: cached.dtstart,
            end: cached.dtend,
            due: cached.due,
            allDay: cached.allDay,
            isRecurring: cached.isRecurring,
            isCompleted: true,
            relatedToUid: cached.relatedToUid,
            colorOverride: cached.colorOverride,
            missedCount: 0,
            durationMinutes: null,
            dateLabel: formatCompactDate(cached.due ?? cached.dtstart),
            isOverdue: false,
          });
        }
      }

      upcoming.sort((a, b) =>
        (a.start ?? a.due ?? "").localeCompare(b.start ?? b.due ?? "")
      );

      return {
        overdueRows: overdue,
        upcomingRows: upcoming,
        unscheduledRows: unscheduled,
        completedRows: completed,
      };
    }, [
      overdueTasks,
      unscheduledTasks,
      occurrences,
      itemsByUidCache,
      calendars,
      calendarMap,
      filters,
      query,
      kindFilter,
      hideCompleted,
    ]);

  const toggleSection = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleQuickAdd = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draftTitle.trim();
    if (!trimmed || !defaultCalendarId || isCreating) return;
    setIsCreating(true);
    try {
      const created = await createItem({
        calendarId: defaultCalendarId,
        kind: "vtodo",
        summary: trimmed,
        dtstart: null,
        dtend: null,
        due: null,
        allDay: false,
      });
      if (created) {
        setDraftTitle("");
      }
    } finally {
      setIsCreating(false);
    }
  };

  const handleDragStart = (
    event: ReactDragEvent<HTMLLIElement>,
    row: PanelTaskRow
  ) => {
    const cal = calendarMap.get(row.calendarId);
    if (cal?.caldav?.readOnly) {
      event.preventDefault();
      return;
    }
    serializeDragPayload(event.dataTransfer, {
      source: "tasksPanel",
      uid: row.uid,
      kind: "vtodo",
      summary: row.summary,
      isRecurring: row.isRecurring,
      occurrenceStart: row.occurrenceStart,
      start: row.start,
      end: row.end,
      due: row.due,
      allDay: row.allDay,
      durationMinutes: row.durationMinutes,
    });
  };

  const renderSection = (
    key: keyof typeof openSections,
    title: string,
    rows: PanelTaskRow[],
    accentDanger = false
  ) => {
    const isOpen = openSections[key];
    return (
      <section className="border-b border-[var(--border-hairline)] last:border-b-0">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => toggleSection(key)}
          className="flex w-full items-center gap-1.5 px-3 py-2 text-left hover:bg-[var(--bg-hover)]/60"
        >
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <span
            className={`text-[11px] font-semibold tracking-wider uppercase ${
              accentDanger && rows.length > 0
                ? "text-[var(--color-red-text)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            {title}
          </span>
          <span
            className={`ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
              accentDanger && rows.length > 0
                ? "bg-[var(--color-red-tag-bg)] text-[var(--color-red-text)]"
                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
            }`}
          >
            {rows.length}
          </span>
        </button>

        {isOpen && (
          <div className="px-2 pb-2.5">
            {rows.length === 0 ? (
              <p className="px-2 py-1 text-[11.5px] text-[var(--text-muted)]">
                {ES.calendar.tasksPanel.empty}
              </p>
            ) : (
              <ul className="space-y-1">
                {rows.map((row) => {
                  const colors = resolveCalendarColors(
                    row.colorOverride,
                    calendarMap.get(row.calendarId)
                  );
                  const readOnly = Boolean(
                    calendarMap.get(row.calendarId)?.caldav?.readOnly
                  );
                  return (
                    <li
                      key={row.key}
                      data-testid={`tasks-panel-item-${row.uid}`}
                      draggable={!readOnly}
                      onDragStart={(e) => handleDragStart(e, row)}
                      onDragEnd={clearActiveDragPayload}
                      onClick={() =>
                        useTabsStore.getState().openCalendarSidePeek(row.uid, {
                          ...(row.occurrenceStart
                            ? { occurrenceStart: row.occurrenceStart }
                            : {}),
                          title: row.summary,
                        })
                      }
                      title={ES.calendar.tasksPanel.dragHint}
                      className={`group flex cursor-pointer items-start gap-1.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1.5 transition-colors hover:bg-[var(--bg-hover)]/65 ${
                        row.isCompleted ? "opacity-60" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={row.isCompleted}
                        aria-label={`Completar: ${row.summary}`}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() =>
                          void toggleTaskCompletion(
                            row.uid,
                            row.occurrenceStart,
                            !row.isCompleted
                          )
                        }
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent-blue)]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start gap-1">
                          <span
                            className={`min-w-0 flex-1 break-words text-[12px] font-medium leading-snug text-[var(--text-primary)] ${
                              row.isCompleted ? "line-through" : ""
                            }`}
                          >
                            {row.summary}
                          </span>
                          {row.relatedToUid && (
                            <Link2
                              aria-label={ES.sidePeek.calendar.parentEventLabel}
                              className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]"
                            />
                          )}
                          {row.isRecurring && (
                            <Repeat
                              aria-label={ES.calendar.timeGrid.recurringLabel}
                              className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]"
                            />
                          )}
                        </div>
                        {(row.dateLabel || row.missedCount > 1) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            {row.dateLabel && (
                              <span
                                style={
                                  row.isOverdue
                                    ? undefined
                                    : { color: colors.accent }
                                }
                                className={`text-[10.5px] tabular-nums ${
                                  row.isOverdue
                                    ? "text-[var(--color-red-text)]"
                                    : ""
                                }`}
                              >
                                {row.dateLabel}
                              </span>
                            )}
                            {row.missedCount > 1 && (
                              <span className="rounded-[3px] bg-[var(--color-red-tag-bg)] px-1 py-px text-[10px] font-semibold text-[var(--color-red-text)]">
                                {ES.calendar.tasksPanel.missedBadge(
                                  row.missedCount
                                )}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      {!readOnly && (
                        <GripVertical
                          aria-hidden="true"
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-70"
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>
    );
  };

  const pendingCount =
    overdueRows.length + upcomingRows.length + unscheduledRows.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3 py-2.5">
        <h2 className="text-[11.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
          {ES.calendar.tasksPanel.title}
        </h2>
        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
          {pendingCount}
        </span>
        <button type="button" className="ml-auto rounded px-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]" onClick={() => useTabsStore.getState().openTab({ kind: "tasks", title: ES.tabs.tasksTitle })}>
          {ES.tasks.openTasks}
        </button>
      </div>

      {/* Quick + Nueva tarea input */}
      <form
        onSubmit={(e) => void handleQuickAdd(e)}
        className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2.5 py-2"
      >
        <input
          type="text"
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          placeholder={ES.calendar.tasksPanel.quickAddPlaceholder}
          aria-label={ES.calendar.tasksPanel.quickAddPlaceholder}
          disabled={!defaultCalendarId || isCreating}
          className="h-7 min-w-0 flex-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)] disabled:opacity-50"
        />
        <button
          type="submit"
          aria-label={ES.calendar.tasksPanel.quickAddAction}
          title={ES.calendar.tasksPanel.quickAddAction}
          disabled={!draftTitle.trim() || !defaultCalendarId || isCreating}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent-blue)] text-white transition-opacity hover:opacity-95 disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </form>

      {/* Collapsible sections */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {renderSection(
          "overdue",
          ES.calendar.tasksPanel.overdue,
          overdueRows,
          true
        )}
        {renderSection(
          "upcoming",
          ES.calendar.tasksPanel.upcoming,
          upcomingRows
        )}
        {renderSection(
          "unscheduled",
          ES.calendar.tasksPanel.unscheduled,
          unscheduledRows
        )}
        {!hideCompleted &&
          renderSection(
            "completed",
            ES.calendar.tasksPanel.completed,
            completedRows
          )}
      </div>

      {/* Subtle drag hint */}
      <div className="shrink-0 border-t border-[var(--border-hairline)] px-3 py-1.5 text-[10.5px] text-[var(--text-muted)]">
        {ES.calendar.tasksPanel.dragHint}
      </div>
    </div>
  );
}
