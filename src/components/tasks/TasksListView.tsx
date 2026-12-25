import {
  CalendarClock,
  FileText,
  Flag,
  Link2,
  ListChecks,
  MapPin,
  PanelRightOpen,
  Repeat,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { ES } from "../../i18n/es";
import type {
  CalendarDef,
  TaskListItem,
  UpdateCalendarItemInput,
} from "../../lib/types";
import { useTabsStore } from "../../stores/tabsStore";
import { CustomCheckbox } from "../ui/CustomCheckbox";
import { PriorityOptions } from "../calendar/PriorityOptions";
import {
  diffDaysIso,
  formatCompactDate,
  formatListDayHeading,
  resolveCalendarColors,
} from "../calendar/layoutUtils";
import {
  matchesList,
  priorityOf,
  type GroupBy,
  type TaskStatus,
} from "./taskLists";

export interface TaskActions {
  toggle: (task: TaskListItem) => void;
  isCompleting: (task: TaskListItem) => boolean;
  edit: (task: TaskListItem, patch: Partial<UpdateCalendarItemInput>) => void;
  remove: (task: TaskListItem) => void;
}

export function TaskRow({
  task,
  calendar,
  actions,
  card,
  today,
  now,
}: {
  task: TaskListItem;
  calendar?: CalendarDef;
  actions: TaskActions;
  today: string;
  now: number;
  card?: boolean;
}) {
  const [editing, setEditing] = useState<"date" | "priority" | null>(null);
  const priority = priorityOf(task);
  const dates = task.due ?? task.dtstart;
  const colors = resolveCalendarColors(task.colorOverride, calendar);
  const completing = actions.isCompleting(task);
  const completed = completing || task.status === "COMPLETED";
  const open = () =>
    useTabsStore
      .getState()
      .openCalendarSidePeek(task.uid, {
        title: task.summary,
        occurrenceStart: task.activeOccurrenceStart ?? undefined,
      });
  return (
    <div
      className={`group/task task-row ${card ? "task-card" : ""} ${completing ? "task-completing" : ""}`}
      onClick={open}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <CustomCheckbox
          aria-label={task.summary}
          checked={completed}
          disabled={completing || calendar?.caldav?.readOnly}
          color={completing ? "var(--color-green-text)" : priority.color}
          className="mt-0.5"
          onClick={(e) => e.stopPropagation()}
          onChange={() => actions.toggle(task)}
        />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            className={`block max-w-full break-words text-left text-[13px] font-medium ${completed ? "text-[var(--text-muted)] line-through" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              open();
            }}
          >
            {task.summary}
          </button>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[var(--text-muted)]">
            {dates && (
              <span
                className={
                  matchesList(task, "overdue", today, now)
                    ? "text-[var(--color-red-text)]"
                    : ""
                }
              >
                {formatCompactDate(dates)}
              </span>
            )}
            {task.isRecurring && (
              <Repeat
                size={12}
                aria-label={ES.sidePeek.calendar.recurrenceLabel}
              />
            )}
            {task.missedCount > 0 && (
              <span className="text-[var(--color-red-text)]">
                {ES.tasks.missed(task.missedCount)}
              </span>
            )}
            {calendar && (
              <span
                className="rounded px-1.5"
                style={{ background: colors.tagBg, color: colors.accent }}
              >
                {calendar.name}
              </span>
            )}
            {card && task.priority > 0 && (
              <span className="task-meta" style={{ color: priority.color }}>
                <Flag size={11} />
                {priority.label}
              </span>
            )}
            {task.location && (
              <span className="task-meta">
                <MapPin size={12} />
                {task.location}
              </span>
            )}
            {task.parentSummary && (
              <span className="task-meta">
                <Link2 size={12} />
                {task.parentSummary}
              </span>
            )}
            {task.sourceNoteId && task.sourceNoteTitle && (
              <button
                className="task-meta hover:underline"
                onClick={(e) => {
                  e.stopPropagation();
                  useTabsStore
                    .getState()
                    .openSidePeek(task.sourceNoteId!, {
                      title: task.sourceNoteTitle!,
                    });
                }}
              >
                <FileText size={12} />
                {task.sourceNoteTitle}
              </button>
            )}
            {task.subtasksTotal > 0 && (
              <span className="task-meta" title={ES.tasks.subtasks}>
                <ListChecks size={12} />
                {task.subtasksCompleted}/{task.subtasksTotal}
              </span>
            )}
          </div>
        </div>
        {!card && (
          <div className="task-actions" onClick={(e) => e.stopPropagation()}>
            {!calendar?.caldav?.readOnly && (
              <>
                <button
                  title={ES.tasks.schedule}
                  aria-label={ES.tasks.schedule}
                  onClick={() => setEditing(editing === "date" ? null : "date")}
                >
                  <CalendarClock size={14} />
                </button>
                <button
                  title={ES.tasks.group.priority}
                  aria-label={ES.tasks.group.priority}
                  onClick={() =>
                    setEditing(editing === "priority" ? null : "priority")
                  }
                >
                  <Flag size={14} />
                </button>
              </>
            )}
            <button
              title={ES.tasks.open}
              aria-label={ES.tasks.open}
              onClick={open}
            >
              <PanelRightOpen size={14} />
            </button>
            {!calendar?.caldav?.readOnly && (
              <button
                title={ES.common.delete}
                aria-label={ES.common.delete}
                onClick={() => actions.remove(task)}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        )}
      </div>
      {editing && (
        <div
          className="mt-2 flex items-center gap-2 pl-6 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          {editing === "priority" ? (
            <label>
              {ES.tasks.group.priority}{" "}
              <select
                autoFocus
                className="task-field"
                defaultValue={priority.value}
                onChange={(e) => {
                  actions.edit(task, { priority: Number(e.target.value) });
                  setEditing(null);
                }}
              >
                <PriorityOptions />
              </select>
            </label>
          ) : (
            <label>
              {ES.tasks.schedule}{" "}
              <input
                type="date"
                autoFocus
                className="task-field"
                defaultValue={dates?.slice(0, 10)}
                onChange={(e) => {
                  if (!e.target.value) return;
                  const date = e.target.value;
                  const patch = dates
                    ? { shiftDays: diffDaysIso(dates.slice(0, 10), date) }
                    : { due: date, allDay: true };
                  actions.edit(task, patch);
                  setEditing(null);
                }}
              />
            </label>
          )}
          <button className="task-control" onClick={() => setEditing(null)}>
            {ES.common.close}
          </button>
        </div>
      )}
    </div>
  );
}

export function TasksListView({
  tasks,
  group,
  calendars,
  actions,
  today,
  now,
}: {
  tasks: TaskListItem[];
  group: GroupBy;
  calendars: CalendarDef[];
  actions: TaskActions;
  today: string;
  now: number;
}) {
  const grouped = new Map<string, TaskListItem[]>();
  const calendarMap = new Map(calendars.map((c) => [c.id, c]));
  for (const task of tasks) {
    let key = "";
    if (group === "priority") key = priorityOf(task).label;
    if (group === "calendar")
      key = calendarMap.get(task.calendarId)?.name ?? task.calendarId;
    if (group === "status")
      key =
        ES.tasks.columns[task.status as TaskStatus] ??
        ES.tasks.columns["NEEDS-ACTION"];
    if (group === "date")
      key = (task.due ?? task.dtstart)?.slice(0, 10) ?? ES.tasks.noDate;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(task);
  }
  if (!tasks.length)
    return (
      <p className="my-12 text-center text-sm text-[var(--text-muted)]">
        {ES.tasks.empty}
      </p>
    );
  return (
    <div className="min-h-0 overflow-y-auto px-4 pb-4">
      {[...grouped].map(([key, rows]) => (
        <section key={key}>
          {key && (
            <h3 className="task-section">
              {group === "date" && key !== ES.tasks.noDate
                ? formatListDayHeading(key)
                : key}
            </h3>
          )}
          {rows.map((task) => (
            <TaskRow
              key={task.uid}
              task={task}
              calendar={calendarMap.get(task.calendarId)}
              actions={actions}
              today={today}
              now={now}
            />
          ))}
        </section>
      ))}
    </div>
  );
}
