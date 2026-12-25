import { ChevronDown, ChevronRight, Clock, Link2, Repeat } from "lucide-react";
import {
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useMemo,
  useRef,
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
  formatRfc5545Duration,
  formatShortDayHeader,
  getLocalTodayIso,
  getOccurrenceDurationMinutes,
  getWeekDates,
  HOUR_HEIGHT_PX,
  layoutOverlappingEvents,
  minutesToTimeStr,
  readDragPayload,
  resolveCalendarColors,
  serializeDragPayload,
  shouldShowSeparateDueMarker,
  SNAP_MINUTES,
  snapMinutes,
  type CalendarDragPayload,
} from "./layoutUtils";

export interface CalendarTimeGridProps {
  mode: "day" | "week";
  anchorDate: string;
  weekStartsOn: WeekStart;
  occurrences: CalendarOccurrence[];
  calendars: CalendarDef[];
  onRequestScopeAction: (action: PendingScopeAction) => void;
  onOpenQuickCreate: (
    initial?: Partial<Omit<QuickCreateState, "isOpen">>,
    anchorRect?: DOMRect | null
  ) => void;
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const GRID_HEIGHT_PX = 24 * HOUR_HEIGHT_PX;
const GUTTER_WIDTH_CLASS = "w-[56px] shrink-0";

interface RangeSelection {
  dayIso: string;
  anchorMin: number;
  currentMin: number;
}

interface ResizeState {
  occ: CalendarOccurrence;
  dayIso: string;
  startMin: number;
  origEndMin: number;
  currentEndMin: number;
  startY: number;
}

export function CalendarTimeGrid({
  mode,
  anchorDate,
  weekStartsOn,
  occurrences,
  calendars,
  onRequestScopeAction,
  onOpenQuickCreate,
}: CalendarTimeGridProps) {
  const updateItem = useCalendarStore((s) => s.updateItem);
  const toggleTaskCompletion = useCalendarStore((s) => s.toggleTaskCompletion);

  const [allDayExpanded, setAllDayExpanded] = useState(true);
  const [nowMinutes, setNowMinutes] = useState(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });
  const [rangeSelection, setRangeSelection] = useState<RangeSelection | null>(
    null
  );
  const [resizeState, setResizeState] = useState<ResizeState | null>(null);
  const [dropPreview, setDropPreview] = useState<{
    dayIso: string;
    minutes: number;
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const justHandledMouseUpRef = useRef(false);
  const columnRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const todayIso = getLocalTodayIso();
  const visibleDays = useMemo(
    () => (mode === "day" ? [anchorDate] : getWeekDates(anchorDate, weekStartsOn)),
    [mode, anchorDate, weekStartsOn]
  );

  const calendarMap = useMemo(() => {
    const map = new Map<string, CalendarDef>();
    for (const cal of calendars) {
      map.set(cal.id, cal);
    }
    return map;
  }, [calendars]);

  // Initial scroll to 07:00 on mount / view mode change
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = 7 * HOUR_HEIGHT_PX;
  }, [mode]);

  // Keep current-time line up to date every minute
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = new Date();
      setNowMinutes(now.getHours() * 60 + now.getMinutes());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Split occurrences into all-day/multi-day tray items, timed blocks per day, and DUE markers
  const { allDayOccurrences, timedByDay, dueMarkersByDay } = useMemo(() => {
    const allDayList: CalendarOccurrence[] = [];
    const byDay = new Map<string, CalendarOccurrence[]>();
    const dueByDay = new Map<string, CalendarOccurrence[]>();

    for (const day of visibleDays) {
      byDay.set(day, []);
      dueByDay.set(day, []);
    }

    for (const occ of occurrences) {
      const startDate = extractDatePart(occ.start) ?? extractDatePart(occ.due);
      const endDate = extractDatePart(occ.end);
      const isMultiDayTimed =
        !occ.allDay &&
        occ.kind === "vevent" &&
        Boolean(startDate && endDate && endDate > startDate) &&
        !(
          endDate === addDaysIso(startDate!, 1) &&
          extractTimeMinutes(occ.end) === 0
        );

      if (occ.allDay || isMultiDayTimed) {
        allDayList.push(occ);
        continue;
      }

      if (startDate && byDay.has(startDate)) {
        byDay.get(startDate)!.push(occ);
      }

      if (shouldShowSeparateDueMarker(occ)) {
        const dueDate = extractDatePart(occ.due);
        if (dueDate && dueByDay.has(dueDate)) {
          dueByDay.get(dueDate)!.push(occ);
        }
      }
    }

    return {
      allDayOccurrences: allDayList,
      timedByDay: byDay,
      dueMarkersByDay: dueByDay,
    };
  }, [occurrences, visibleDays]);

  const allDaySegments = useMemo(
    () => buildWeekSpanSegments(visibleDays, allDayOccurrences),
    [visibleDays, allDayOccurrences]
  );

  const allDayTrayCount = useMemo(() => {
    let dueCount = 0;
    for (const list of dueMarkersByDay.values()) {
      dueCount += list.length;
    }
    return allDaySegments.length + dueCount;
  }, [allDaySegments, dueMarkersByDay]);

  const maxAllDayLane = useMemo(
    () =>
      allDaySegments.reduce((max, seg) => Math.max(max, seg.lane), -1),
    [allDaySegments]
  );

  const applyItemUpdate = (
    payload: Pick<CalendarDragPayload, "uid" | "summary" | "isRecurring" | "occurrenceStart">,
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

  // Global mouse move/up for empty-slot range drag creation
  useEffect(() => {
    if (!rangeSelection) return;

    const handleMouseMove = (event: MouseEvent) => {
      const col = columnRefs.current.get(rangeSelection.dayIso);
      if (!col) return;
      const rect = col.getBoundingClientRect();
      if (rect.height <= 0) return;
      const rawMinutes = ((event.clientY - rect.top) / rect.height) * 1440;
      const snapped = snapMinutes(rawMinutes, SNAP_MINUTES);
      setRangeSelection((prev) =>
        prev ? { ...prev, currentMin: snapped } : null
      );
    };

    const handleMouseUp = () => {
      const sel = rangeSelection;
      setRangeSelection(null);
      justHandledMouseUpRef.current = true;
      window.setTimeout(() => {
        justHandledMouseUpRef.current = false;
      }, 0);

      const startMin = Math.min(sel.anchorMin, sel.currentMin);
      const endMin = Math.max(sel.anchorMin, sel.currentMin);
      const effectiveEnd =
        endMin - startMin >= SNAP_MINUTES
          ? endMin
          : Math.min(1440, startMin + DEFAULT_TIMED_BLOCK_MINUTES);
      const col = columnRefs.current.get(sel.dayIso);
      onOpenQuickCreate(
        {
          defaultKind: "vevent",
          date: sel.dayIso,
          startTime: minutesToTimeStr(startMin),
          endTime: minutesToTimeStr(effectiveEnd),
          allDay: false,
        },
        col?.getBoundingClientRect() ?? null
      );
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [rangeSelection, onOpenQuickCreate]);

  // Global mouse move/up for resizing bottom edge of timed events/tasks
  useEffect(() => {
    if (!resizeState) return;

    const handleMouseMove = (event: MouseEvent) => {
      const deltaMin = ((event.clientY - resizeState.startY) / HOUR_HEIGHT_PX) * 60;
      const nextEnd = Math.max(
        resizeState.startMin + SNAP_MINUTES,
        Math.min(1440, snapMinutes(resizeState.origEndMin + deltaMin, SNAP_MINUTES))
      );
      setResizeState((prev) =>
        prev ? { ...prev, currentEndMin: nextEnd } : null
      );
    };

    const handleMouseUp = () => {
      const current = resizeState;
      setResizeState(null);
      if (current.currentEndMin === current.origEndMin) return;

      const durationMin = Math.max(
        SNAP_MINUTES,
        current.currentEndMin - current.startMin
      );
      const dtstart = buildLocalDateTimeIso(current.dayIso, current.startMin);
      if (current.occ.kind === "vtodo") {
        applyItemUpdate(
          {
            uid: current.occ.uid,
            summary: current.occ.summary,
            isRecurring: current.occ.isRecurring,
            occurrenceStart: current.occ.occurrenceStart,
          },
          {
            dtstart,
            dtend: null,
            duration: formatRfc5545Duration(durationMin),
            allDay: false,
            ...(current.occ.due ? { due: current.occ.due } : {}),
          }
        );
      } else {
        const dtend = buildLocalDateTimeIso(
          current.dayIso,
          current.currentEndMin
        );
        applyItemUpdate(
          {
            uid: current.occ.uid,
            summary: current.occ.summary,
            isRecurring: current.occ.isRecurring,
            occurrenceStart: current.occ.occurrenceStart,
          },
          {
            dtstart,
            dtend,
            allDay: false,
          }
        );
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [resizeState]);

  const computeDropMinutes = (
    event: ReactDragEvent<HTMLElement>,
    dayIso: string,
    fallbackHour: number
  ): number => {
    const col = columnRefs.current.get(dayIso);
    if (col) {
      const rect = col.getBoundingClientRect();
      if (rect.height > 0 && event.clientY > 0) {
        const raw = ((event.clientY - rect.top) / rect.height) * 1440;
        return Math.min(1440 - SNAP_MINUTES, snapMinutes(raw, SNAP_MINUTES));
      }
    }
    return Math.min(1440 - SNAP_MINUTES, fallbackHour * 60);
  };

  const handleSlotMouseDown = (
    event: ReactMouseEvent<HTMLDivElement>,
    dayIso: string,
    hour: number
  ) => {
    if (event.button !== 0) return;
    if (event.target !== event.currentTarget) return;
    const rect = columnRefs.current.get(dayIso)?.getBoundingClientRect();
    let startMin = hour * 60;
    if (rect && rect.height > 0 && event.clientY > 0) {
      const raw = ((event.clientY - rect.top) / rect.height) * 1440;
      startMin = Math.min(1440 - SNAP_MINUTES, snapMinutes(raw, SNAP_MINUTES));
    }
    setRangeSelection({ dayIso, anchorMin: startMin, currentMin: startMin });
  };

  const handleSlotClick = (
    event: ReactMouseEvent<HTMLDivElement>,
    dayIso: string,
    hour: number
  ) => {
    if (justHandledMouseUpRef.current) return;
    const startMin = hour * 60;
    const endMin = Math.min(1440, startMin + DEFAULT_TIMED_BLOCK_MINUTES);
    onOpenQuickCreate(
      {
        defaultKind: "vevent",
        date: dayIso,
        startTime: minutesToTimeStr(startMin),
        endTime: minutesToTimeStr(endMin),
        allDay: false,
      },
      event.currentTarget.getBoundingClientRect()
    );
  };

  const handleTimedSlotDrop = (
    event: ReactDragEvent<HTMLDivElement>,
    dayIso: string,
    hour: number
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setDropPreview(null);
    const payload = readDragPayload(event.dataTransfer);
    clearActiveDragPayload();
    if (!payload) return;

    const startMin = computeDropMinutes(event, dayIso, hour);
    const durationMin =
      payload.allDay || !payload.durationMinutes
        ? DEFAULT_TIMED_BLOCK_MINUTES
        : Math.max(SNAP_MINUTES, payload.durationMinutes);
    const dtstart = buildLocalDateTimeIso(dayIso, startMin);

    if (payload.kind === "vtodo") {
      applyItemUpdate(payload, {
        dtstart,
        dtend: null,
        duration: formatRfc5545Duration(durationMin),
        allDay: false,
        ...(payload.due ? { due: payload.due } : {}),
      });
    } else {
      const dtend = buildLocalDateTimeIso(dayIso, startMin + durationMin);
      applyItemUpdate(payload, {
        dtstart,
        dtend,
        allDay: false,
      });
    }
  };

  const handleAllDayDrop = (
    event: ReactDragEvent<HTMLDivElement>,
    targetDate: string
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const payload = readDragPayload(event.dataTransfer);
    clearActiveDragPayload();
    if (!payload) return;

    if (payload.kind === "vtodo") {
      const startDate = extractDatePart(payload.start);
      const dueDate = extractDatePart(payload.due);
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
      const startDate = extractDatePart(payload.start);
      const endDate = extractDatePart(payload.end);
      const spanDays =
        startDate && endDate ? Math.max(1, diffDaysIso(startDate, endDate)) : 1;
      applyItemUpdate(payload, {
        dtstart: targetDate,
        dtend: addDaysIso(targetDate, spanDays),
        allDay: true,
      });
    }
  };

  const startDragOcc = (
    event: ReactDragEvent<HTMLElement>,
    occ: CalendarOccurrence,
    source: "grid" | "allDay"
  ) => {
    const cal = calendarMap.get(occ.calendarId);
    if (cal?.caldav?.readOnly) {
      event.preventDefault();
      return;
    }
    serializeDragPayload(event.dataTransfer, {
      source,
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

  const gridColsStyle = {
    gridTemplateColumns: `repeat(${visibleDays.length}, minmax(0, 1fr))`,
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Sticky day headers + collapsible all-day / DUE tray */}
      <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
        <div className="flex items-stretch">
          <div
            className={`${GUTTER_WIDTH_CLASS} flex items-center justify-end border-r border-[var(--border-hairline)] pr-2`}
          >
            <button
              type="button"
              aria-expanded={allDayExpanded}
              aria-label={
                allDayExpanded
                  ? ES.calendar.timeGrid.collapseAllDay
                  : ES.calendar.timeGrid.expandAllDay
              }
              title={ES.calendar.timeGrid.allDaySection}
              onClick={() => setAllDayExpanded((prev) => !prev)}
              className="flex h-6 items-center gap-0.5 rounded-[4px] px-1 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {allDayExpanded ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
              {!allDayExpanded && allDayTrayCount > 0 && (
                <span>{allDayTrayCount}</span>
              )}
            </button>
          </div>
          <div className="grid min-w-0 flex-1" style={gridColsStyle}>
            {visibleDays.map((dayIso) => {
              const { weekday, day } = formatShortDayHeader(dayIso);
              const isToday = dayIso === todayIso;
              return (
                <div
                  key={dayIso}
                  className="flex flex-col items-center justify-center border-r border-[var(--border-hairline)] py-2 last:border-r-0"
                >
                  <span className="text-[10.5px] font-medium tracking-wide text-[var(--text-muted)] uppercase">
                    {weekday}
                  </span>
                  <span
                    aria-current={isToday ? "date" : undefined}
                    className={`mt-0.5 flex h-7 w-7 items-center justify-center rounded-full text-[13.5px] font-semibold ${
                      isToday
                        ? "bg-[var(--accent-blue)] text-white"
                        : "text-[var(--text-primary)]"
                    }`}
                  >
                    {day}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* All-day & DUE tray */}
        {allDayExpanded && (
          <div className="flex border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/35">
            <div
              className={`${GUTTER_WIDTH_CLASS} flex items-start justify-end border-r border-[var(--border-hairline)] px-1.5 pt-1.5 text-[10px] text-[var(--text-muted)]`}
            >
              <span className="leading-tight">
                {ES.calendar.timeGrid.allDaySection}
              </span>
            </div>
            <div className="relative min-w-0 flex-1">
              {/* Drop target columns */}
              <div
                className="grid min-h-[28px]"
                style={{
                  ...gridColsStyle,
                  paddingBottom: maxAllDayLane >= 0 ? "4px" : "2px",
                }}
              >
                {visibleDays.map((dayIso) => {
                  const dueItems = dueMarkersByDay.get(dayIso) ?? [];
                  return (
                    <div
                      key={dayIso}
                      data-testid={`all-day-col-${dayIso}`}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                      }}
                      onDrop={(e) => handleAllDayDrop(e, dayIso)}
                      className="flex min-w-0 flex-col gap-1 border-r border-[var(--border-hairline)] p-1 last:border-r-0"
                    >
                      {/* Reserve space for spanning bars */}
                      {maxAllDayLane >= 0 && (
                        <div
                          style={{ height: `${(maxAllDayLane + 1) * 24}px` }}
                          aria-hidden="true"
                        />
                      )}
                      {dueItems.map((occ) => {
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
                            data-testid={`due-marker-${occ.uid}`}
                            onClick={() =>
                              useTabsStore
                                .getState()
                                .openCalendarSidePeek(occ.uid, {
                                  occurrenceStart: occ.occurrenceStart,
                                  title: occ.summary,
                                })
                            }
                            style={{
                              borderColor: colors.accent,
                              color: colors.accent,
                              backgroundColor: colors.tagBg,
                            }}
                            className="flex w-full min-w-0 items-center gap-1 rounded-[4px] border border-dashed px-1.5 py-0.5 text-left text-[10.5px] font-medium hover:opacity-90"
                          >
                            <Clock className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">
                              {dueLabel}: {occ.summary}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>

              {/* Spanning all-day bars overlay */}
              {allDaySegments.length > 0 && (
                <div
                  className="pointer-events-none absolute inset-x-0 top-1 grid gap-y-0.5 px-0.5"
                  style={gridColsStyle}
                >
                  {allDaySegments.map((seg) => {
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
                    return (
                      <div
                        key={seg.key}
                        draggable={!readOnly}
                        onDragStart={(e) => startDragOcc(e, occ, "allDay")}
                        onDragEnd={clearActiveDragPayload}
                        onClick={() =>
                          useTabsStore
                            .getState()
                            .openCalendarSidePeek(occ.uid, {
                              occurrenceStart: occ.occurrenceStart,
                              title: occ.summary,
                            })
                        }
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
                        className={`pointer-events-auto mx-0.5 flex h-[22px] min-w-0 cursor-pointer items-center gap-1 px-1.5 text-[11px] font-medium transition-opacity ${
                          seg.continuesBefore ? "rounded-l-none" : "rounded-l-[4px]"
                        } ${
                          seg.continuesAfter ? "rounded-r-none" : "rounded-r-[4px]"
                        } ${
                          isTask
                            ? "border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                            : "text-[var(--text-primary)]"
                        } ${isCompleted ? "opacity-60 line-through" : ""}`}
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
          </div>
        )}
      </div>

      {/* Scrollable 00:00–24:00 grid */}
      <div
        ref={scrollRef}
        data-testid="time-grid-scroll"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="flex" style={{ height: `${GRID_HEIGHT_PX}px` }}>
          {/* Hour gutter */}
          <div
            className={`${GUTTER_WIDTH_CLASS} relative border-r border-[var(--border-hairline)]`}
          >
            {HOURS.map((hour) => (
              <div
                key={hour}
                style={{
                  top: `${hour * HOUR_HEIGHT_PX}px`,
                  height: `${HOUR_HEIGHT_PX}px`,
                }}
                className="absolute inset-x-0 pr-2 text-right text-[10.5px] tabular-nums text-[var(--text-muted)]"
              >
                <span className={hour === 0 ? "sr-only" : "-translate-y-2 inline-block"}>
                  {`${String(hour).padStart(2, "0")}:00`}
                </span>
              </div>
            ))}
          </div>

          {/* Day columns */}
          <div className="grid min-w-0 flex-1" style={gridColsStyle}>
            {visibleDays.map((dayIso) => {
              const dayOccs = timedByDay.get(dayIso) ?? [];
              const blocks = layoutOverlappingEvents(
                dayOccs.map((occ) => {
                  const startMin = extractTimeMinutes(occ.start) ?? 0;
                  const durationMin = getOccurrenceDurationMinutes(occ);
                  const activeResize =
                    resizeState &&
                    resizeState.occ.uid === occ.uid &&
                    resizeState.occ.occurrenceStart === occ.occurrenceStart
                      ? resizeState
                      : null;
                  const endMin = activeResize
                    ? activeResize.currentEndMin
                    : Math.min(1440, startMin + durationMin);
                  return {
                    id: `${occ.uid}|${occ.occurrenceStart}`,
                    startMinutes: startMin,
                    endMinutes: endMin,
                    occ,
                  };
                })
              );

              const isToday = dayIso === todayIso;
              const nowTopPx = (nowMinutes / 60) * HOUR_HEIGHT_PX;

              const sel =
                rangeSelection && rangeSelection.dayIso === dayIso
                  ? {
                      start: Math.min(
                        rangeSelection.anchorMin,
                        rangeSelection.currentMin
                      ),
                      end: Math.max(
                        rangeSelection.anchorMin,
                        rangeSelection.currentMin
                      ),
                    }
                  : null;

              return (
                <div
                  key={dayIso}
                  ref={(el) => {
                    if (el) columnRefs.current.set(dayIso, el);
                    else columnRefs.current.delete(dayIso);
                  }}
                  className="relative border-r border-[var(--border-hairline)] last:border-r-0"
                >
                  {/* Hour slots */}
                  {HOURS.map((hour) => (
                    <div
                      key={hour}
                      data-testid={`time-slot-${dayIso}-${String(hour).padStart(2, "0")}`}
                      data-slot-date={dayIso}
                      data-slot-hour={hour}
                      style={{ height: `${HOUR_HEIGHT_PX}px` }}
                      onMouseDown={(e) => handleSlotMouseDown(e, dayIso, hour)}
                      onClick={(e) => handleSlotClick(e, dayIso, hour)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        const mins = computeDropMinutes(e, dayIso, hour);
                        setDropPreview({ dayIso, minutes: mins });
                      }}
                      onDragLeave={() => {
                        setDropPreview((prev) =>
                          prev?.dayIso === dayIso ? null : prev
                        );
                      }}
                      onDrop={(e) => handleTimedSlotDrop(e, dayIso, hour)}
                      className="relative cursor-pointer border-b border-[var(--border-hairline)] transition-colors hover:bg-[var(--bg-hover)]/35"
                    >
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-[var(--border-hairline)]/65"
                      />
                    </div>
                  ))}

                  {/* Drop preview indicator */}
                  {dropPreview?.dayIso === dayIso && (
                    <div
                      aria-hidden="true"
                      style={{
                        top: `${(dropPreview.minutes / 60) * HOUR_HEIGHT_PX}px`,
                        height: `${(DEFAULT_TIMED_BLOCK_MINUTES / 60) * HOUR_HEIGHT_PX}px`,
                      }}
                      className="pointer-events-none absolute inset-x-1 z-20 rounded-[5px] border border-dashed border-[var(--accent-blue)] bg-[var(--accent-blue)]/10"
                    />
                  )}

                  {/* Drag-create range selection preview */}
                  {sel && sel.end > sel.start && (
                    <div
                      aria-hidden="true"
                      style={{
                        top: `${(sel.start / 60) * HOUR_HEIGHT_PX}px`,
                        height: `${Math.max(12, ((sel.end - sel.start) / 60) * HOUR_HEIGHT_PX)}px`,
                      }}
                      className="pointer-events-none absolute inset-x-1 z-20 rounded-[5px] border border-[var(--accent-blue)] bg-[var(--accent-blue)]/15 px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent-blue)]"
                    >
                      {`${minutesToTimeStr(sel.start)} – ${minutesToTimeStr(sel.end)}`}
                    </div>
                  )}

                  {/* Current time red indicator */}
                  {isToday && (
                    <div
                      aria-label={ES.calendar.timeGrid.currentTimeLabel}
                      style={{ top: `${nowTopPx}px` }}
                      className="pointer-events-none absolute inset-x-0 z-30 flex items-center"
                    >
                      <span className="-ml-1 h-2 w-2 rounded-full bg-[var(--color-red-text)]" />
                      <span className="h-[2px] flex-1 bg-[var(--color-red-text)]" />
                    </div>
                  )}

                  {/* Positioned blocks */}
                  {blocks.map((block) => {
                    const { occ } = block;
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
                    const topPx = (block.startMinutes / 60) * HOUR_HEIGHT_PX;
                    const heightPx = Math.max(
                      20,
                      ((block.endMinutes - block.startMinutes) / 60) *
                        HOUR_HEIGHT_PX -
                        2
                    );
                    const timeRange = `${minutesToTimeStr(block.startMinutes)} – ${minutesToTimeStr(block.endMinutes)}`;

                    return (
                      <div
                        key={block.id}
                        data-testid={`calendar-block-${occ.uid}`}
                        draggable={!readOnly}
                        onDragStart={(e) => startDragOcc(e, occ, "grid")}
                        onDragEnd={() => {
                          clearActiveDragPayload();
                          setDropPreview(null);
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
                          top: `${topPx}px`,
                          height: `${heightPx}px`,
                          left: `calc(${block.leftPercent}% + 2px)`,
                          width: `calc(${block.widthPercent}% - 4px)`,
                          ...(isTask
                            ? {
                                borderColor: "var(--border-hairline)",
                              }
                            : {
                                backgroundColor: colors.surfaceBg,
                                borderLeftWidth: "3px",
                                borderLeftStyle: "solid",
                                borderLeftColor: colors.accent,
                              }),
                        }}
                        className={`group absolute z-10 flex cursor-pointer flex-col overflow-hidden rounded-[5px] px-1.5 py-1 text-left transition-shadow hover:shadow-sm ${
                          isTask
                            ? "border bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                            : "text-[var(--text-primary)]"
                        } ${isCompleted ? "opacity-60" : ""}`}
                      >
                        <div className="flex min-w-0 items-start gap-1">
                          {isTask && (
                            <input
                              type="checkbox"
                              checked={isCompleted}
                              aria-label={`Completar: ${occ.summary}`}
                              onClick={(e) => e.stopPropagation()}
                              onMouseDown={(e) => e.stopPropagation()}
                              onChange={() =>
                                void toggleTaskCompletion(
                                  occ.uid,
                                  occ.occurrenceStart,
                                  !isCompleted
                                )
                              }
                              className="mt-0.5 h-3 w-3 shrink-0 cursor-pointer accent-[var(--accent-blue)]"
                            />
                          )}
                          <span
                            className={`min-w-0 flex-1 truncate text-[11.5px] font-medium leading-tight ${
                              isCompleted ? "line-through" : ""
                            }`}
                          >
                            {occ.summary}
                          </span>
                          {occ.relatedToUid && (
                            <Link2
                              aria-label={ES.sidePeek.calendar.parentEventLabel}
                              className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]"
                            />
                          )}
                          {occ.isRecurring && (
                            <Repeat
                              aria-label={ES.calendar.timeGrid.recurringLabel}
                              className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]"
                            />
                          )}
                        </div>
                        {heightPx >= 34 && (
                          <span
                            style={{ color: isTask ? "var(--text-secondary)" : colors.accent }}
                            className="mt-0.5 truncate text-[10px] tabular-nums"
                          >
                            {timeRange}
                          </span>
                        )}

                        {/* Bottom resize handle */}
                        {!readOnly && (
                          <div
                            data-resize-handle="true"
                            aria-label={ES.calendar.timeGrid.resizeHandle}
                            draggable={false}
                            onClick={(e) => e.stopPropagation()}
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              setResizeState({
                                occ,
                                dayIso,
                                startMin: block.startMinutes,
                                origEndMin: block.endMinutes,
                                currentEndMin: block.endMinutes,
                                startY: e.clientY,
                              });
                            }}
                            className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize opacity-0 transition-opacity hover:bg-[var(--accent-blue)]/40 group-hover:opacity-100"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
