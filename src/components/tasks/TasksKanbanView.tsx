import { Plus } from "lucide-react";
import { useState } from "react";
import { ES } from "../../i18n/es";
import type { CalendarDef, TaskListItem } from "../../lib/types";
import { TaskRow, type TaskActions } from "./TasksListView";
import { TasksQuickAddBar } from "./TasksQuickAddBar";
import { taskStatuses, type TaskStatus } from "./taskLists";

const taskMime = "application/x-flownotes-task";
export function TasksKanbanView({
  tasks,
  calendars,
  actions,
  move,
  today,
  now,
  initialDate,
  initialCalendar,
  initialPriority,
}: {
  tasks: TaskListItem[];
  calendars: CalendarDef[];
  actions: TaskActions;
  move: (task: TaskListItem, status: TaskStatus) => void;
  today: string;
  now: number;
  initialDate: string;
  initialCalendar?: string;
  initialPriority: number;
}) {
  const [adding, setAdding] = useState<TaskStatus | null>(null);
  const [over, setOver] = useState<TaskStatus | null>(null);
  return (
    <div className="flex min-h-0 flex-1 items-start gap-3 overflow-auto p-3">
      {taskStatuses.map((status) => {
        const items = tasks.filter(
          (task) =>
            task.status === status ||
            (status === "NEEDS-ACTION" &&
              !taskStatuses.includes(task.status as TaskStatus)),
        );
        return (
          <section
            key={status}
            role="region"
            aria-label={ES.tasks.columns[status]}
            className={`min-w-[205px] flex-1 rounded-lg border p-2 ${over === status ? "border-[var(--accent-blue)]" : "border-transparent"} bg-[var(--bg-subtle)]`}
            onDragOver={(e) => {
              if (e.dataTransfer.types?.includes(taskMime)) {
                e.preventDefault();
                setOver(status);
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node))
                setOver(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const task = tasks.find(
                (t) => t.uid === e.dataTransfer.getData(taskMime),
              );
              if (task) move(task, status);
            }}
          >
            <h3 className="mb-2 flex items-center gap-2 px-1 text-xs font-semibold">
              {ES.tasks.columns[status]}{" "}
              <span className="font-normal text-[var(--text-muted)]">
                {items.length}
              </span>
            </h3>
            {items.map((task) => {
              const calendar = calendars.find((c) => c.id === task.calendarId);
              return (
                <div
                  key={task.uid}
                  className="group mb-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
                  draggable={!calendar?.caldav?.readOnly}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(taskMime, task.uid);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setOver(null)}
                >
                  <TaskRow
                    task={task}
                    calendar={calendar}
                    actions={actions}
                    card
                    today={today}
                    now={now}
                  />
                  {!calendar?.caldav?.readOnly && (
                    <select
                      className="sr-only focus:not-sr-only focus:task-field"
                      aria-label={ES.tasks.move + " · " + task.summary}
                      value={status}
                      onChange={(e) => move(task, e.target.value as TaskStatus)}
                    >
                      {taskStatuses.map((s) => (
                        <option key={s} value={s}>
                          {ES.tasks.columns[s]}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              );
            })}
            {adding === status ? (
              <div>
                <TasksQuickAddBar
                  compact
                  today={today}
                  initialDate={initialDate}
                  initialCalendar={initialCalendar}
                  initialPriority={initialPriority}
                  status={status}
                  onCreated={() => setAdding(null)}
                />
                <button
                  className="task-control"
                  onClick={() => setAdding(null)}
                >
                  {ES.common.close}
                </button>
              </div>
            ) : (
              <button
                className="task-control w-full"
                onClick={() => setAdding(status)}
              >
                <Plus size={13} />
                {ES.tasks.add}
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}
