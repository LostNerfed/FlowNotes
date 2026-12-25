import { Clock, Link2, Repeat, X } from "lucide-react";
import {
  type DragEvent as ReactDragEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import { ES } from "../../i18n/es";
import type {
  CalendarDef,
  CalendarOccurrence,
  UpdateCalendarItemInput,
  WeekStart,
} from "../../lib/types";
import { type QuickCreateState, useCalendarStore } from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import type { PendingScopeAction } from "./CalendarWorkspace";
import {
  addDaysIso,
  buildLocalDateTimeIso,
  buildWeekSpanSegments,
  clearActiveDragPayload,
  DEFAULT_TIMED_BLOCK_MINUTES,
  diffDaysIso,
  extractDatePart,
  extractTimeMinutes,
  formatListDayHeading,
  formatRfc5545Duration,
  formatWeekdayHeaders,
  getLocalTodayIso,
  getMonthGridWeeks,
  getOccurrenceDurationMinutes,
  getOccurrenceInclusiveDateRange,
  minutesToTimeStr,
  parseLocalDate,
  readDragPayload,
  resolveCalendarColors,
  serializeDragPayload,
  shouldShowSeparateDueMarker,
  SNAP_MINUTES,
  type CalendarDragPayload,
} from "./layoutUtils";

type MonthCellEntry =
  | { type: "occ"; occ: CalendarOccurrence }
  | { type: "due"; occ: CalendarOccurrence };

export interface CalendarMonthViewProps {
  anchorDate: string;
  weekStartsOn: WeekStart;
  occurrences: CalendarOccurrence[];
  calendars: CalendarDef[];
  onRequestScopeAction: (action: PendingScopeAction) => void;
  onOpenQuickCreate: (
    initial?: Partial<Omit<QuickCreateState, "isOpen">>,
    anchorRect?: DOMRect | null
  ) => void;
  escapeDisabled?: boolean;
}

const MAX_VISIBLE_ROWS = 3;

export function CalendarMonthView({
  anchorDate,
  weekStartsOn,
  occurrences,
  calendars,
  onRequestScopeAction,
  onOpenQuickCreate,
  escapeDisabled = false,
}: CalendarMonthViewProps) {
  const updateItem = useCalendarStore((s) => s.updateItem);
  const toggleTaskCompletion = useCalendarStore((s) => s.toggleTaskCompletion);

  const [popoverDay, setPopoverDay] = useState<string | null>(null);
  const [dragOverDay, setDragOverDay] = useState<string | null>(null);

  const todayIso = getLocalTodayIso();
  const anchorDt = useMemo(() => parseLocalDate(anchorDate), [anchorDate]);
  const weeks = useMemo(
    () => getMonthGridWeeks(anchorDate, weekStartsOn),
    [anchorDate, weekStartsOn]
  );
  const weekdayHeaders = useMemo(
    () => formatWeekdayHeaders(weekStartsOn),
    [weekStartsOn]
  );

  const calendarMap = useMemo(() => {
    const map = new Map<string, CalendarDef>();
    for (const cal of calendars) {
      map.set(cal.id, cal);
    }
    return map;
  }, [calendars]);

  // Close day popover on Escape when active
  useEffect(() => {
    if (!popoverDay || escapeDisabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        setPopoverDay(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [popoverDay, escapeDisabled]);

  // Separate spanning (all-day or multi-day) occurrences, single-day timed chips, and distinct DUE markers
  const { spanningOccurrences, singleEntriesByDate, allByDate } = useMemo(() => {
    const spanning: CalendarOccurrence[] = [];
    const singleMap = new Map<string, MonthCellEntry[]>();
    const allMap = new Map<string, MonthCellEntry[]>();

    const pushEntry = (
      map: Map<string, MonthCellEntry[]>,
      dayIso: string,
      entry: MonthCellEntry
    ) => {
      const list = map.get(dayIso);
      if (list) list.push(entry);
      else map.set(dayIso, [entry]);
    };

    for (const occ of occurrences) {
      const range = getOccurrenceInclusiveDateRange(occ);
      if (!range) continue;

      let cursor = range.startDate;
      let guard = 0;
      while (cursor <= range.endDate && guard < 62) {
        pushEntry(allMap, cursor, { type: "occ", occ });
        cursor = addDaysIso(cursor, 1);
        guard += 1;
      }

      if (occ.allDay || range.isMultiDay) {
        spanning.push(occ);
      } else {
        pushEntry(singleMap, range.startDate, { type: "occ", occ });
      }

      if (shouldShowSeparateDueMarker(occ)) {
        const dueDate = extractDatePart(occ.due);
        if (dueDate) {
          pushEntry(singleMap, dueDate, { type: "due", occ });
          pushEntry(allMap, dueDate, { type: "due", occ });
        }
      }
    }

    const sortEntries = (list: MonthCellEntry[]) => {
      list.sort((a, b) => {
        if (a.type !== b.type) return a.type === "occ" ? -1 : 1;
        if (a.occ.allDay !== b.occ.allDay) return a.occ.allDay ? -1 : 1;
        return a.occ.start.localeCompare(b.occ.start);
      });
    };
    for (const list of singleMap.values()) {
      sortEntries(list);
    }
    for (const list of allMap.values()) {
      sortEntries(list);
    }

    return {
      spanningOccurrences: spanning,
      singleEntriesByDate: singleMap,
      allByDate: allMap,
    };
  }, [occurrences]);

  const applyItemUpdate = (
    payload: Pick<
      CalendarDragPayload,
      "uid" | "summary" | "isRecurring" | "occurrenceStart"
    >,
    patch: Omit<UpdateCalendarItemInput, "uid" | "scope" | "occurrenceStart">
  ) => {
    if (payload.isRecurring) {
      onRequestScopeAction({
        mode: "edit",
        itemTitle: payload.summary,
        onSelect: (scope) => {
          void updateItem({
            uid: payload.uid,
            ...patch,
            scope,
            ...(payload.occurrenceStart
              ? { occurrenceStart: payload.occurrenceStart }
              : {}),
          });
        },
      });
    } else {
      void updateItem({ uid: payload.uid, ...patch });
    }
  };

  const handleDragStart = (
    event: ReactDragEvent<HTMLElement>,
    occ: CalendarOccurrence
  ) => {
    const cal = calendarMap.get(occ.calendarId);
    if (cal?.caldav?.readOnly) {
      event.preventDefault();
      return;
    }
    serializeDragPayload(event.dataTransfer, {
      source: "month",
      uid: occ.uid,
      kind: occ.kind,
      summary: occ.summary,
      isRecurring: occ.isRecurring,
      occurrenceStart: occ.occurrenceStart,
      start: occ.start,
      end: occ.end,
      due: occ.due,
      allDay: occ.allDay,
      durationMinutes: getOccurrenceDurationMinutes(occ),
    });
  };

  const handleDayDrop = (
    event: ReactDragEvent<HTMLDivElement>,
    targetDate: string
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOverDay(null);
    const payload = readDragPayload(event.dataTransfer);
    clearActiveDragPayload();
    if (!payload) return;

    const startDate = extractDatePart(payload.start);
    const dueDate = extractDatePart(payload.due);

    if (payload.kind === "vtodo") {
      const startTimeMin = extractTimeMinutes(payload.start);
      if (payload.allDay || !startDate || startTimeMin === null) {
        const matched = Boolean(startDate && dueDate && startDate === dueDate);
        const updateStart =
          payload.isRecurring || matched || (!dueDate && Boolean(startDate));
        const nextDtstart = updateStart
          ? targetDate
          : !payload.allDay && startDate
            ? startDate
            : undefined;
        applyItemUpdate(payload, {
          due: targetDate,
          dtend: null,
          duration: null,
          allDay: true,
          ...(nextDtstart ? { dtstart: nextDtstart } : {}),
        });
      } else {
        const durationMin = Math.max(
          SNAP_MINUTES,
          payload.durationMinutes ?? DEFAULT_TIMED_BLOCK_MINUTES
        );
        const dtstart = buildLocalDateTimeIso(targetDate, startTimeMin);
        let nextDue: string | undefined;
        if (payload.due) {
          if (dueDate && startDate && dueDate === startDate) {
            const dueMin = extractTimeMinutes(payload.due);
            nextDue =
              dueMin !== null
                ? buildLocalDateTimeIso(targetDate, dueMin)
                : targetDate;
          } else {
            nextDue = payload.due;
          }
        }
        applyItemUpdate(payload, {
          dtstart,
          dtend: null,
          duration: formatRfc5545Duration(durationMin),
          allDay: false,
          ...(nextDue ? { due: nextDue } : {}),
        });
      }
      return;
    }

    // VEVENT
    if (payload.allDay) {
      const endDate = extractDatePart(payload.end);
      const spanDays =
        startDate && endDate ? Math.max(1, diffDaysIso(startDate, endDate)) : 1;
      applyItemUpdate(payload, {
        dtstart: targetDate,
        dtend: addDaysIso(targetDate, spanDays),
        allDay: true,
      });
    } else {
      const startMin = extractTimeMinutes(payload.start) ?? 9 * 60;
      const durationMin = Math.max(
        SNAP_MINUTES,
        payload.durationMinutes ?? DEFAULT_TIMED_BLOCK_MINUTES
      );
      applyItemUpdate(payload, {
        dtstart: buildLocalDateTimeIso(targetDate, startMin),
        dtend: buildLocalDateTimeIso(targetDate, startMin + durationMin),
        allDay: false,
      });
    }
  };

  const renderChip = (occ: CalendarOccurrence, compact = true) => {
    const colors = resolveCalendarColors(
      occ.colorOverride,
      calendarMap.get(occ.calendarId)
    );
    const isTask = occ.kind === "vtodo";
    const isCompleted = isTask && occ.status.toUpperCase() === "COMPLETED";
    const readOnly = Boolean(calendarMap.get(occ.calendarId)?.caldav?.readOnly);
    const timeMin = !occ.allDay ? extractTimeMinutes(occ.start) : null;

    return (
      <div
        key={`${occ.uid}|${occ.occurrenceStart}`}
        draggable={!readOnly}
        onDragStart={(e) => handleDragStart(e, occ)}
        onDragEnd={() => {
          clearActiveDragPayload();
          setDragOverDay(null);
        }}
        onClick={(e) => {
          e.stopPropagation();
          useTabsStore.getState().openCalendarSidePeek(occ.uid, {
            occurrenceStart: occ.occurrenceStart,
            title: occ.summary,
          });
        }}
        style={
          isTask
            ? undefined
            : {
                backgroundColor: colors.surfaceBg,
                borderLeftWidth: "3px",
                borderLeftStyle: "solid",
                borderLeftColor: colors.accent,
              }
        }
        className={`flex min-w-0 cursor-pointer items-center gap-1 rounded-[4px] px-1.5 ${
          compact ? "h-[20px] text-[11px]" : "py-1.5 text-[12.5px]"
        } ${
          isTask
            ? "border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
            : "text-[var(--text-primary)]"
        } ${isCompleted ? "opacity-60" : ""}`}
      >
        {isTask && (
          <input
            type="checkbox"
            checked={isCompleted}
            aria-label={`Completar: ${occ.summary}`}
            onClick={(e) => e.stopPropagation()}
            onChange={() =>
              void toggleTaskCompletion(
                occ.uid,
                occ.occurrenceStart,
                !isCompleted
              )
            }
            className="h-3 w-3 shrink-0 cursor-pointer accent-[var(--accent-blue)]"
          />
        )}
        {timeMin !== null && (
          <span
            style={{ color: isTask ? "var(--text-muted)" : colors.accent }}
            className="shrink-0 text-[10px] font-medium tabular-nums"
          >
            {minutesToTimeStr(timeMin)}
          </span>
        )}
        <span
          className={`min-w-0 flex-1 truncate font-medium ${
            isCompleted ? "line-through" : ""
          }`}
        >
          {occ.summary}
        </span>
        {occ.relatedToUid && (
          <Link2
            aria-label={ES.sidePeek.calendar.parentEventLabel}
            className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]"
          />
        )}
        {occ.isRecurring && (
          <Repeat
            aria-label={ES.calendar.timeGrid.recurringLabel}
            className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]"
          />
        )}
      </div>
    );
  };

  const renderDueMarker = (occ: CalendarOccurrence, compact = true) => {
    const colors = resolveCalendarColors(
      occ.colorOverride,
      calendarMap.get(occ.calendarId)
    );
    const dueMin = extractTimeMinutes(occ.due);
    const dueLabel =
      dueMin !== null
        ? `${ES.calendar.timeGrid.dueBadge} ${minutesToTimeStr(dueMin)}`
        : ES.calendar.timeGrid.dueBadge;
    return (
      <button
        key={`due-${occ.uid}|${occ.occurrenceStart}`}
        type="button"
        data-testid={`month-due-marker-${occ.uid}`}
        onClick={(e) => {
          e.stopPropagation();
          useTabsStore.getState().openCalendarSidePeek(occ.uid, {
            occurrenceStart: occ.occurrenceStart,
            title: occ.summary,
          });
        }}
        style={{
          borderColor: colors.accent,
          color: colors.accent,
          backgroundColor: colors.tagBg,
        }}
        className={`flex w-full min-w-0 items-center gap-1 rounded-[4px] border border-dashed px-1.5 text-left font-medium hover:opacity-90 ${
          compact ? "h-[20px] text-[10.5px]" : "py-1.5 text-[12px]"
        }`}
      >
        <Clock className="h-2.5 w-2.5 shrink-0" />
        <span className="truncate">
          {dueLabel}: {occ.summary}
        </span>
      </button>
    );
  };

  const popoverItems = popoverDay ? (allByDate.get(popoverDay) ?? []) : [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Weekday header */}
      <div className="grid shrink-0 grid-cols-7 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
        {weekdayHeaders.map((label, idx) => (
          <div
            key={`${label}-${idx}`}
            data-testid="month-weekday-header"
            className="border-r border-[var(--border-hairline)] py-2 text-center text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase last:border-r-0"
          >
            {label}
          </div>
        ))}
      </div>

      {/* Week rows */}
      <div className="flex min-h-0 flex-1 flex-col">
        {weeks.map((weekDates) => {
          const segments = buildWeekSpanSegments(weekDates, spanningOccurrences);
          const visibleSegments = segments.filter(
            (s) => s.lane < MAX_VISIBLE_ROWS
          );
          const laneCount = visibleSegments.reduce(
            (max, s) => Math.max(max, s.lane + 1),
            0
          );

          return (
            <div
              key={weekDates[0]}
              className="relative grid min-h-[104px] flex-1 grid-cols-7 border-b border-[var(--border-hairline)] last:border-b-0"
            >
              {weekDates.map((dayIso, colIdx) => {
                const dt = parseLocalDate(dayIso);
                const inMonth =
                  dt.getMonth() === anchorDt.getMonth() &&
                  dt.getFullYear() === anchorDt.getFullYear();
                const isToday = dayIso === todayIso;
                const isDragOver = dragOverDay === dayIso;

                const dayHiddenSpanCount = segments.filter(
                  (s) =>
                    s.lane >= MAX_VISIBLE_ROWS &&
                    colIdx >= s.startCol &&
                    colIdx < s.startCol + s.span
                ).length;

                const daySingleItems = singleEntriesByDate.get(dayIso) ?? [];
                const slotsForSingles = Math.max(0, MAX_VISIBLE_ROWS - laneCount);
                const visibleSingles = daySingleItems.slice(0, slotsForSingles);
                const overflowCount =
                  dayHiddenSpanCount +
                  Math.max(0, daySingleItems.length - visibleSingles.length);

                return (
                  <div
                    key={dayIso}
                    data-testid={`month-day-${dayIso}`}
                    data-month-day={dayIso}
                    onDoubleClick={(e) => {
                      onOpenQuickCreate(
                        {
                          defaultKind: "vevent",
                          date: dayIso,
                          allDay: true,
                        },
                        e.currentTarget.getBoundingClientRect()
                      );
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverDay !== dayIso) setDragOverDay(dayIso);
                    }}
                    onDragLeave={() => {
                      if (dragOverDay === dayIso) setDragOverDay(null);
                    }}
                    onDrop={(e) => handleDayDrop(e, dayIso)}
                    className={`flex min-w-0 flex-col border-r border-[var(--border-hairline)] p-1 last:border-r-0 ${
                      inMonth
                        ? "bg-[var(--bg-canvas)]"
                        : "bg-[var(--bg-subtle)]/35"
                    } ${isDragOver ? "ring-1 ring-inset ring-[var(--accent-blue)] bg-[var(--accent-blue)]/5" : ""}`}
                  >
                    <div className="mb-1 flex items-center justify-end px-0.5">
                      <span
                        aria-current={isToday ? "date" : undefined}
                        className={`flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[11px] font-medium ${
                          isToday
                            ? "bg-[var(--accent-blue)] font-semibold text-white"
                            : inMonth
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-muted)]"
                        }`}
                      >
                        {dt.getDate()}
                      </span>
                    </div>

                    {/* Reserve vertical track for spanning bars */}
                    {laneCount > 0 && (
                      <div
                        style={{ height: `${laneCount * 22}px` }}
                        aria-hidden="true"
                      />
                    )}

                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      {visibleSingles.map((entry) =>
                        entry.type === "due"
                          ? renderDueMarker(entry.occ, true)
                          : renderChip(entry.occ, true)
                      )}
                      {overflowCount > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPopoverDay(dayIso);
                          }}
                          className="mt-0.5 w-full rounded-[4px] px-1 py-0.5 text-left text-[10.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          {ES.calendar.monthView.moreCount(overflowCount)}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Spanning multi-day & all-day bars overlay */}
              {visibleSegments.length > 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-[28px] grid grid-cols-7 gap-y-[2px]">
                  {visibleSegments.map((seg) => {
                    const { occ } = seg;
                    const colors = resolveCalendarColors(
                      occ.colorOverride,
                      calendarMap.get(occ.calendarId)
                    );
                    const isTask = occ.kind === "vtodo";
                    const isCompleted =
                      isTask && occ.status.toUpperCase() === "COMPLETED";
                    const readOnly = Boolean(
                      calendarMap.get(occ.calendarId)?.caldav?.readOnly
                    );
                    const roundedClass = `${
                      seg.continuesBefore ? "rounded-l-none" : "rounded-l-[4px]"
                    } ${
                      seg.continuesAfter ? "rounded-r-none" : "rounded-r-[4px]"
                    }`;

                    return (
                      <div
                        key={seg.key}
                        data-testid={`month-span-${occ.uid}`}
                        data-span-days={seg.span}
                        draggable={!readOnly}
                        onDragStart={(e) => handleDragStart(e, occ)}
                        onDragEnd={() => {
                          clearActiveDragPayload();
                          setDragOverDay(null);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          useTabsStore
                            .getState()
                            .openCalendarSidePeek(occ.uid, {
                              occurrenceStart: occ.occurrenceStart,
                              title: occ.summary,
                            });
                        }}
                        style={{
                          gridColumn: `${seg.startCol + 1} / span ${seg.span}`,
                          gridRow: seg.lane + 1,
                          ...(isTask
                            ? {}
                            : {
                                backgroundColor: colors.surfaceBg,
                                ...(seg.continuesBefore
                                  ? {}
                                  : {
                                      borderLeftWidth: "3px",
                                      borderLeftStyle: "solid",
                                      borderLeftColor: colors.accent,
                                    }),
                              }),
                        }}
                        className={`pointer-events-auto mx-0.5 flex h-[20px] min-w-0 cursor-pointer items-center gap-1 px-1.5 text-[11px] font-medium ${roundedClass} ${
                          isTask
                            ? "border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                            : "text-[var(--text-primary)]"
                        } ${isCompleted ? "opacity-60 line-through" : ""}`}
                      >
                        {isTask && !seg.continuesBefore && (
                          <input
                            type="checkbox"
                            checked={isCompleted}
                            aria-label={`Completar: ${occ.summary}`}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() =>
                              void toggleTaskCompletion(
                                occ.uid,
                                occ.occurrenceStart,
                                !isCompleted
                              )
                            }
                            className="h-3 w-3 shrink-0 cursor-pointer accent-[var(--accent-blue)]"
                          />
                        )}
                        <span className="truncate">{occ.summary}</span>
                        {occ.relatedToUid && (
                          <Link2
                            aria-label={ES.sidePeek.calendar.parentEventLabel}
                            className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]"
                          />
                        )}
                        {occ.isRecurring && (
                          <Repeat
                            aria-label={ES.calendar.timeGrid.recurringLabel}
                            className="ml-auto h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Day overflow popover */}
      {popoverDay && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={ES.calendar.monthView.dayEventsTitle}
          onClick={() => setPopoverDay(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[75vh] w-full max-w-[360px] flex-col rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2.5">
              <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                {formatListDayHeading(popoverDay)}
              </h3>
              <button
                type="button"
                aria-label={ES.calendar.monthView.closeDayPopover}
                onClick={() => setPopoverDay(null)}
                className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
              {popoverItems.length === 0 ? (
                <p className="py-4 text-center text-[12.5px] text-[var(--text-muted)]">
                  {ES.calendar.listView.emptyWindow}
                </p>
              ) : (
                popoverItems.map((entry) =>
                  entry.type === "due"
                    ? renderDueMarker(entry.occ, false)
                    : renderChip(entry.occ, false)
                )
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
