import {
  AlertCircle,
  Calendar as CalendarIcon,
  CheckSquare,
  Clock,
  FileText,
  Plus,
  Star,
} from "lucide-react";
import { useEffect, useMemo } from "react";
import { ES } from "../../i18n/es";
import type { NoteMeta } from "../../lib/types";
import {
  filterCalendarOccurrences,
  filterCalendarSummaries,
  useCalendarStore,
} from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  addDaysIso,
  extractDatePart,
  formatCompactDate,
  getLocalTodayIso,
  resolveCalendarColors,
} from "../calendar/layoutUtils";
import { useTaskCompletionFeedback } from "../tasks/useTaskCompletionFeedback";

export interface HomeBaseViewProps {
  vaultName: string;
  recents: NoteMeta[];
  favorites: NoteMeta[];
  onCreateNote: () => void;
  onOpenNote: (note: NoteMeta, options?: { newTab?: boolean }) => void;
  onOpenCalendar?: () => void;
  onOpenQuickCreate?: () => void;
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return ES.home.greetingMorning;
  if (hour < 19) return ES.home.greetingAfternoon;
  return ES.home.greetingEvening;
}

function folderLabel(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  if (idx === -1) return ES.app.name;
  return relPath.slice(0, idx);
}

interface NoteCardProps {
  note: NoteMeta;
  onOpenNote: (note: NoteMeta, options?: { newTab?: boolean }) => void;
  badge?: "favorite" | "recent";
}

function NoteCard({ note, onOpenNote, badge }: NoteCardProps) {
  return (
    <button
      type="button"
      onClick={(e) => onOpenNote(note, { newTab: e.metaKey || e.ctrlKey })}
      className="group flex w-[200px] shrink-0 flex-col justify-between rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
          {note.icon ? (
            <span className="text-sm leading-none">{note.icon}</span>
          ) : (
            <FileText className="h-4 w-4" strokeWidth={1.75} />
          )}
        </span>
        {badge === "favorite" && (
          <Star
            className="h-3.5 w-3.5 shrink-0 fill-[#DFAB01] text-[#DFAB01]"
            strokeWidth={1.75}
          />
        )}
      </div>

      <div className="mt-4">
        <p className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
          {note.title || ES.editor.untitled}
        </p>
        <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
          {folderLabel(note.relPath)}
        </p>
      </div>
    </button>
  );
}

export function HomeBaseView({
  vaultName,
  recents,
  favorites,
  onCreateNote,
  onOpenNote,
  onOpenCalendar,
  onOpenQuickCreate,
}: HomeBaseViewProps) {
  const greeting = getGreeting();
  const vault = useWorkspaceStore((s) => s.vault);
  const calendars = useCalendarStore((s) => s.calendars);
  const occurrences = useCalendarStore((s) => s.occurrences);
  const unscheduledTasks = useCalendarStore((s) => s.unscheduledTasks);
  const overdueTasks = useCalendarStore((s) => s.overdueTasks);
  const loadCalendarWindow = useCalendarStore((s) => s.loadCalendarWindow);
  const toggleTaskCompletion = useCalendarStore((s) => s.toggleTaskCompletion);
  const openQuickCreate = useCalendarStore((s) => s.openQuickCreate);

  const openCalendarSidePeek = useTabsStore((s) => s.openCalendarSidePeek);
  const openTab = useTabsStore((s) => s.openTab);

  const todayIso = getLocalTodayIso();
  const endIso = addDaysIso(todayIso, 7);

  useEffect(() => {
    if (!vault) return;
    void loadCalendarWindow(todayIso, endIso);
  }, [vault, todayIso, endIso, loadCalendarWindow]);

  const calendarById = useMemo(() => {
    const map = new Map(calendars.map((c) => [c.id, c]));
    return map;
  }, [calendars]);

  const upcomingOccurrences = useMemo(() => {
    const filtered = filterCalendarOccurrences(occurrences, calendars, {
      query: "",
      kindFilter: "all",
      hideCompleted: false,
    });
    return filtered
      .filter((occ) => {
        const day = extractDatePart(occ.start) ?? extractDatePart(occ.due);
        return day !== null && day >= todayIso && day <= endIso;
      })
      .sort((a, b) => (a.start || a.due || "").localeCompare(b.start || b.due || ""))
      .slice(0, 12);
  }, [occurrences, calendars, todayIso, endIso]);

  const pendingTasks = useMemo(() => {
    const filters = {
      query: "",
      kindFilter: "vtodo" as const,
      hideCompleted: true,
    };
    const overdue = filterCalendarSummaries(overdueTasks, calendars, filters);
    const unscheduled = filterCalendarSummaries(
      unscheduledTasks,
      calendars,
      filters
    );
    const seen = new Set<string>();
    const combined = [];
    for (const task of overdue) {
      seen.add(task.uid);
      combined.push({ task, isOverdue: true });
    }
    for (const task of unscheduled) {
      if (seen.has(task.uid)) continue;
      seen.add(task.uid);
      combined.push({ task, isOverdue: false });
    }
    return combined.slice(0, 12);
  }, [overdueTasks, unscheduledTasks, calendars]);
  const completion = useTaskCompletionFeedback(pendingTasks, ({ task }) => task.uid, vault?.path);

  const handleViewCalendar = () => {
    if (onOpenCalendar) {
      onOpenCalendar();
    } else {
      openTab({
        kind: "agenda",
        title: ES.tabs.calendarTitle,
        closable: true,
      });
    }
  };

  const handleNewEventOrTask = () => {
    if (onOpenQuickCreate) {
      onOpenQuickCreate();
    } else {
      openQuickCreate({ date: todayIso });
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg-canvas)] px-10 py-10">
      <div className="mx-auto max-w-[820px]">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[28px] font-bold tracking-tight text-[var(--text-primary)]">
              {greeting}
            </h1>
            <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
              {vaultName} · {ES.home.subtitle}
            </p>
          </div>

          <button
            type="button"
            onClick={onCreateNote}
            className="flex h-9 items-center gap-2 rounded-[6px] bg-[var(--accent-blue)] px-3.5 text-[13.5px] font-medium text-white transition-opacity hover:opacity-95"
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>{ES.home.newPageAction}</span>
          </button>
        </div>

        {/* Live Agenda & Pending Tasks */}
        <div className="mt-8 grid gap-4 md:grid-cols-2">
          {/* Today & next 7 days */}
          <section className="flex flex-col rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
                <CalendarIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{ES.calendar.home.sectionTitle}</span>
              </div>
              <button
                type="button"
                onClick={handleNewEventOrTask}
                className="flex h-6 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3 w-3" strokeWidth={2} />
                <span>{ES.calendar.home.newEventOrTask}</span>
              </button>
            </div>

            {upcomingOccurrences.length === 0 ? (
              <p className="flex-1 py-4 text-[12.5px] text-[var(--text-muted)]">
                {ES.calendar.home.emptyAgenda}
              </p>
            ) : (
              <ul className="flex-1 space-y-1">
                {upcomingOccurrences.map((occ) => {
                  const cal = calendarById.get(occ.calendarId);
                  const colors = resolveCalendarColors(occ.colorOverride, cal);
                  const day = extractDatePart(occ.start) ?? extractDatePart(occ.due);
                  const isToday = day === todayIso;
                  const isCompleted =
                    occ.kind === "vtodo" &&
                    occ.status.toUpperCase() === "COMPLETED";

                  return (
                    <li
                      key={`${occ.uid}-${occ.occurrenceStart}`}
                      className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      {occ.kind === "vtodo" ? (
                        <input
                          type="checkbox"
                          aria-label={occ.summary}
                          checked={isCompleted}
                          onChange={() =>
                            void toggleTaskCompletion(
                              occ.uid,
                              occ.occurrenceStart,
                              !isCompleted
                            )
                          }
                          className="shrink-0"
                        />
                      ) : (
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: colors.accent }}
                          aria-hidden="true"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          openCalendarSidePeek(occ.uid, {
                            occurrenceStart: occ.occurrenceStart,
                            title: occ.summary,
                          })
                        }
                        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                      >
                        <span
                          className={`truncate text-[13px] ${
                            isCompleted
                              ? "text-[var(--text-muted)] line-through"
                              : "text-[var(--text-primary)]"
                          }`}
                        >
                          {occ.summary || ES.editor.untitled}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {isToday && (
                            <span className="rounded-[4px] bg-[var(--color-blue-tag-bg)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--color-blue-text)]">
                              {ES.calendar.home.todayBadge}
                            </span>
                          )}
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {formatCompactDate(occ.start || occ.due)}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="mt-3 border-t border-[var(--border-hairline)] pt-2.5 text-right">
              <button
                type="button"
                onClick={handleViewCalendar}
                className="text-[12px] font-medium text-[var(--accent-blue)] hover:underline"
              >
                {ES.calendar.home.viewCalendar}
              </button>
            </div>
          </section>

          {/* Pending Tasks (overdue + unscheduled) */}
          <section className="flex flex-col rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
            <div className="mb-3 flex items-center gap-1.5 text-[12px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
              <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.calendar.home.pendingTasksTitle}</span>
            </div>

            {completion.rows.length === 0 ? (
              <p className="flex-1 py-4 text-[12.5px] text-[var(--text-muted)]">
                {ES.calendar.home.emptyTasks}
              </p>
            ) : (
              <ul className="flex-1 space-y-1">
                {completion.rows.map((row) => {
                  const { task, isOverdue } = row;
                  const cal = calendarById.get(task.calendarId);
                  const colors = resolveCalendarColors(task.colorOverride, cal);
                  const occStart = task.overdueOccurrenceStart ?? null;
                  const completing = completion.isCompleting(row);
                  return (
                    <li
                      key={`${task.uid}-${occStart ?? "unsched"}`}
                      className={`flex items-center gap-2 rounded-[6px] px-2 py-1.5 transition-colors ${completing ? "task-completing" : "hover:bg-[var(--bg-hover)]"}`}
                    >
                      <input
                        type="checkbox"
                        aria-label={task.summary}
                        checked={completing}
                        disabled={completing || cal?.caldav?.readOnly}
                        onChange={() => void completion.complete(
                          row,
                          () => toggleTaskCompletion(task.uid, occStart, true),
                        )}
                        className="shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          openCalendarSidePeek(task.uid, {
                            ...(occStart ? { occurrenceStart: occStart } : {}),
                            title: task.summary,
                          })
                        }
                        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: colors.accent }}
                            aria-hidden="true"
                          />
                          <span className={`truncate text-[13px] ${completing ? "text-[var(--text-muted)] line-through" : "text-[var(--text-primary)]"}`}>
                            {task.summary || ES.editor.untitled}
                          </span>
                        </span>
                        {isOverdue && (
                          <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--color-red-text)]">
                            <AlertCircle className="h-3 w-3" />
                            <span>
                              {formatCompactDate(occStart ?? task.due)}
                            </span>
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Favorites row */}
        {favorites.length > 0 && (
          <section className="mt-9">
            <div className="mb-3 flex items-center gap-1.5 text-[12px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
              <Star className="h-3.5 w-3.5 text-[#DFAB01]" strokeWidth={1.75} />
              <span>{ES.home.favorites}</span>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2">
              {favorites.map((note) => (
                <NoteCard
                  key={note.id}
                  note={note}
                  onOpenNote={onOpenNote}
                  badge="favorite"
                />
              ))}
            </div>
          </section>
        )}

        {/* Recents row */}
        <section className="mt-8">
          <div className="mb-3 flex items-center gap-1.5 text-[12px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
            <Clock className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{ES.home.recents}</span>
          </div>

          {recents.length === 0 ? (
            <div className="rounded-[8px] border border-dashed border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 p-6 text-center">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                {ES.home.emptyVaultTitle}
              </p>
              <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
                {ES.home.emptyVaultDescription}
              </p>
            </div>
          ) : (
            <div className="flex gap-3 overflow-x-auto pb-2">
              {recents.map((note) => (
                <NoteCard
                  key={note.id}
                  note={note}
                  onOpenNote={onOpenNote}
                  badge="recent"
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
