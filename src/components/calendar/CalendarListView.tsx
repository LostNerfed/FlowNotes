import { AlertCircle, Clock, Link2, Repeat } from "lucide-react";
import { useMemo } from "react";
import { ES } from "../../i18n/es";
import type {
  CalendarDef,
  CalendarItemSummary,
  CalendarOccurrence,
} from "../../lib/types";
import {
  filterCalendarOccurrences,
  filterCalendarSummaries,
  useCalendarStore,
} from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import {
  extractDatePart,
  extractTimeMinutes,
  formatCompactDate,
  formatListDayHeading,
  getLocalTodayIso,
  minutesToTimeStr,
  resolveCalendarColors,
  shouldShowSeparateDueMarker,
} from "./layoutUtils";

export interface CalendarListViewProps {
  anchorDate: string;
  rangeStart: string;
  rangeEnd: string;
  occurrences: CalendarOccurrence[];
  calendars: CalendarDef[];
  overdueTasks: CalendarItemSummary[];
  onLoadMoreDays: () => void;
}

export function CalendarListView({
  rangeStart,
  rangeEnd,
  occurrences,
  calendars,
  overdueTasks,
  onLoadMoreDays,
}: CalendarListViewProps) {
  const query = useCalendarStore((s) => s.query);
  const kindFilter = useCalendarStore((s) => s.kindFilter);
  const hideCompleted = useCalendarStore((s) => s.hideCompleted);
  const toggleTaskCompletion = useCalendarStore((s) => s.toggleTaskCompletion);

  const todayIso = getLocalTodayIso();

  const calendarMap = useMemo(() => {
    const map = new Map<string, CalendarDef>();
    for (const cal of calendars) {
      map.set(cal.id, cal);
    }
    return map;
  }, [calendars]);

  const visibleOverdue = useMemo(() => {
    const filtered = filterCalendarSummaries(overdueTasks, calendars, {
      query,
      kindFilter,
      hideCompleted,
    });
    return filtered.filter((item) => {
      if (item.kind !== "vtodo") return false;
      const status = item.status.toUpperCase();
      return status !== "COMPLETED" && status !== "CANCELLED";
    });
  }, [overdueTasks, calendars, query, kindFilter, hideCompleted]);

  const groupedByDay = useMemo(() => {
    const visibleOccs = filterCalendarOccurrences(occurrences, calendars, {
      query,
      kindFilter,
      hideCompleted,
    });
    const map = new Map<string, CalendarOccurrence[]>();
    for (const occ of visibleOccs) {
      const rawDay = extractDatePart(occ.start) ?? extractDatePart(occ.due);
      if (!rawDay) continue;
      const dayKey = rawDay < rangeStart ? rangeStart : rawDay;
      if (dayKey > rangeEnd) continue;
      const list = map.get(dayKey);
      if (list) list.push(occ);
      else map.set(dayKey, [occ]);
    }
    const sortedEntries = [...map.entries()].sort((a, b) =>
      a[0].localeCompare(b[0])
    );
    for (const [, list] of sortedEntries) {
      list.sort((a, b) => {
        if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
        return a.start.localeCompare(b.start);
      });
    }
    return sortedEntries;
  }, [occurrences, calendars, query, kindFilter, hideCompleted, rangeStart, rangeEnd]);

  const isEmpty = visibleOverdue.length === 0 && groupedByDay.length === 0;

  return (
    <div className="mx-auto flex h-full w-full max-w-[760px] flex-col gap-6 px-6 py-5">
      {/* Atrasadas (only uncompleted VTODOs) */}
      {visibleOverdue.length > 0 && (
        <section
          data-testid="list-overdue-section"
          aria-label={ES.calendar.listView.overdueSection}
          className="space-y-2"
        >
          <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] pb-1.5">
            <AlertCircle
              className="h-3.5 w-3.5 text-[var(--color-red-text)]"
              strokeWidth={2}
            />
            <h2 className="text-[12px] font-semibold tracking-wider text-[var(--color-red-text)] uppercase">
              {ES.calendar.listView.overdueSection}
            </h2>
            <span className="rounded-full bg-[var(--color-red-tag-bg)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--color-red-text)]">
              {visibleOverdue.length}
            </span>
          </div>

          <ul className="space-y-1.5">
            {visibleOverdue.map((task) => {
              const colors = resolveCalendarColors(
                task.colorOverride,
                calendarMap.get(task.calendarId)
              );
              const targetOccStart = task.overdueOccurrenceStart ?? task.dtstart ?? null;
              const dateText = formatCompactDate(
                task.overdueOccurrenceStart ?? task.due ?? task.dtstart
              );
              return (
                <li
                  key={`${task.uid}|${targetOccStart ?? "overdue"}`}
                  onClick={() =>
                    useTabsStore.getState().openCalendarSidePeek(task.uid, {
                      ...(targetOccStart ? { occurrenceStart: targetOccStart } : {}),
                      title: task.summary,
                    })
                  }
                  className="flex cursor-pointer items-center gap-2.5 rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 transition-colors hover:bg-[var(--bg-hover)]/60"
                >
                  <input
                    type="checkbox"
                    checked={false}
                    aria-label={`Completar: ${task.summary}`}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() =>
                      void toggleTaskCompletion(task.uid, targetOccStart, true)
                    }
                    className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent-blue)]"
                  />
                  <span
                    style={{ backgroundColor: colors.accent }}
                    className="h-2 w-2 shrink-0 rounded-full"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-primary)]">
                    {task.summary}
                  </span>
                  {task.relatedToUid && (
                    <Link2
                      aria-label={ES.sidePeek.calendar.parentEventLabel}
                      className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    />
                  )}
                  {task.isRecurring && (
                    <Repeat
                      aria-label={ES.calendar.timeGrid.recurringLabel}
                      className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    />
                  )}
                  {task.missedCount > 1 && (
                    <span className="shrink-0 rounded-[4px] bg-[var(--color-red-tag-bg)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--color-red-text)]">
                      {ES.calendar.tasksPanel.missedBadge(task.missedCount)}
                    </span>
                  )}
                  {dateText && (
                    <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-red-text)]">
                      {dateText}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Chronological day groups */}
      {isEmpty ? (
        <div className="flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[var(--border-hairline)] py-14 text-center">
          <p className="text-[13.5px] text-[var(--text-secondary)]">
            {ES.calendar.listView.emptyWindow}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {groupedByDay.map(([dayIso, items]) => {
            const isToday = dayIso === todayIso;
            return (
              <section key={dayIso} className="space-y-2">
                <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] pb-1.5">
                  <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {formatListDayHeading(dayIso)}
                  </h2>
                  {isToday && (
                    <span className="rounded-full bg-[var(--accent-blue)] px-2 py-0.5 text-[10.5px] font-medium text-white">
                      {ES.calendar.home.todayBadge}
                    </span>
                  )}
                </div>

                <ul className="space-y-1.5">
                  {items.map((occ) => {
                    const colors = resolveCalendarColors(
                      occ.colorOverride,
                      calendarMap.get(occ.calendarId)
                    );
                    const isTask = occ.kind === "vtodo";
                    const isCompleted =
                      isTask && occ.status.toUpperCase() === "COMPLETED";
                    const startMin = !occ.allDay
                      ? extractTimeMinutes(occ.start)
                      : null;
                    const endMin = !occ.allDay
                      ? extractTimeMinutes(occ.end)
                      : null;
                    const timeLabel = occ.allDay
                      ? ES.calendar.listView.allDayLabel
                      : startMin !== null
                        ? endMin !== null
                          ? `${minutesToTimeStr(startMin)} – ${minutesToTimeStr(endMin)}`
                          : minutesToTimeStr(startMin)
                        : "";
                    const cal = calendarMap.get(occ.calendarId);
                    const showDuePill = shouldShowSeparateDueMarker(occ);

                    return (
                      <li
                        key={`${occ.uid}|${occ.occurrenceStart}`}
                        onClick={() =>
                          useTabsStore
                            .getState()
                            .openCalendarSidePeek(occ.uid, {
                              occurrenceStart: occ.occurrenceStart,
                              title: occ.summary,
                            })
                        }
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
                        className={`flex cursor-pointer items-center gap-2.5 rounded-[7px] px-3 py-2 transition-colors ${
                          isTask
                            ? "border border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]/60"
                            : "hover:opacity-90"
                        } ${isCompleted ? "opacity-60" : ""}`}
                      >
                        {isTask ? (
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
                            className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent-blue)]"
                          />
                        ) : (
                          <span
                            style={{ color: colors.accent }}
                            className="w-[88px] shrink-0 text-[11.5px] font-medium tabular-nums"
                          >
                            {timeLabel}
                          </span>
                        )}

                        {isTask && timeLabel && (
                          <span className="w-[74px] shrink-0 text-[11px] tabular-nums text-[var(--text-muted)]">
                            {timeLabel}
                          </span>
                        )}

                        <span
                          className={`min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-primary)] ${
                            isCompleted ? "line-through" : ""
                          }`}
                        >
                          {occ.summary}
                        </span>

                        {showDuePill && occ.due && (
                          <span
                            style={{
                              backgroundColor: colors.tagBg,
                              color: colors.accent,
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium"
                          >
                            <Clock className="h-2.5 w-2.5" />
                            <span>
                              {ES.calendar.timeGrid.dueBadge}{" "}
                              {formatCompactDate(occ.due)}
                            </span>
                          </span>
                        )}

                        {occ.relatedToUid && (
                          <Link2
                            aria-label={ES.sidePeek.calendar.parentEventLabel}
                            className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                          />
                        )}
                        {occ.isRecurring && (
                          <Repeat
                            aria-label={ES.calendar.timeGrid.recurringLabel}
                            className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                          />
                        )}
                        {cal && (
                          <span
                            style={{
                              backgroundColor: colors.tagBg,
                              color: colors.accent,
                            }}
                            className="shrink-0 rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium"
                          >
                            {cal.name}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      {/* Load 30 more days pagination button */}
      <div className="flex justify-center pt-2 pb-6">
        <button
          type="button"
          onClick={onLoadMoreDays}
          className="h-8 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {ES.calendar.listView.loadMoreDays}
        </button>
      </div>
    </div>
  );
}
