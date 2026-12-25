import { PanelLeft, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ES } from "../../i18n/es";
import type { RecurrenceScope, TaskListItem } from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { RecurrenceScopeModal } from "../calendar/RecurrenceScopeModal";
import { addDaysIso } from "../calendar/layoutUtils";
import { TasksSidebar } from "./TasksSidebar";
import { TasksQuickAddBar } from "./TasksQuickAddBar";
import { TasksListView, type TaskActions } from "./TasksListView";
import { TasksKanbanView } from "./TasksKanbanView";
import { useTaskCompletionFeedback } from "./useTaskCompletionFeedback";
import {
  matchesList,
  priorityOf,
  smartLists,
  type GroupBy,
  type SmartList,
  type TaskStatus,
} from "./taskLists";

interface ScopeAction {
  mode: "edit" | "delete";
  itemTitle: string;
  run: (scope: RecurrenceScope) => void;
}

export function TasksWorkspace() {
  const tasks = useCalendarStore((s) => s.allTasks);
  const calendars = useCalendarStore((s) => s.calendars);
  const config = useCalendarStore((s) => s.config);
  const epoch = useCalendarStore((s) => s.vaultEpoch);
  const error = useCalendarStore((s) => s.taskCatalogError);
  const [list, setList] = useState<SmartList>("all");
  const [view, setView] = useState<"list" | "board">("list");
  const [group, setGroup] = useState<GroupBy>("none");
  const [panel, setPanel] = useState(true);
  const [excluded, setExcluded] = useState(new Set<string>());
  const [priority, setPriority] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(Date.now);
  const [pending, setPending] = useState<ScopeAction | null>(null);
  const {
    refreshAllTasks,
    loadCalendars,
    updateItem,
    toggleTaskCompletion,
    deleteItem,
    openQuickCreate,
  } = useCalendarStore.getState();
  useEffect(() => {
    useCalendarStore.setState({ taskCatalogActive: true });
    void loadCalendars();
    void refreshAllTasks();
    const refresh = () => {
      setNow(Date.now());
      void refreshAllTasks();
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      useCalendarStore.setState({ taskCatalogActive: false });
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [epoch, loadCalendars, refreshAllTasks]);
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: config?.displayTimezone ?? config?.defaultTimezone,
  }).format(now);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("es");
    return tasks.filter(
      (task) =>
        !excluded.has(task.calendarId) &&
        (priority === null || priority === priorityOf(task).value) &&
        (!needle ||
          [
            task.summary,
            task.description,
            task.location,
            task.parentSummary,
            task.sourceNoteTitle,
            ...task.categories,
          ].some((s) => s?.toLocaleLowerCase("es").includes(needle))),
    );
  }, [tasks, excluded, priority, query]);
  const counts = Object.fromEntries(
    smartLists.map((key) => [
      key,
      filtered.filter((t) => matchesList(t, key, today, now)).length,
    ]),
  ) as Record<SmartList, number>;
  const rows = filtered.filter(
    (t) =>
      matchesList(t, list, today, now) ||
      (view === "board" && list === "all" && t.status === "COMPLETED"),
  );
  rows.sort((a, b) =>
    list === "completed"
      ? (b.completedAt ?? "").localeCompare(a.completedAt ?? "") ||
        a.summary.localeCompare(b.summary, "es")
      : (a.due ?? a.dtstart ?? "~").localeCompare(b.due ?? b.dtstart ?? "~") ||
        (a.priority || 10) - (b.priority || 10) ||
        a.summary.localeCompare(b.summary, "es"),
  );
  const feedbackScope = useMemo(
    () => ({}),
    [epoch, list, view, group, excluded, priority, query],
  );
  const completion = useTaskCompletionFeedback(rows, (task) => task.uid, feedbackScope);
  const writable = calendars.filter(
    (c) => !c.caldav?.readOnly && !excluded.has(c.id),
  );
  const initialCalendar =
    writable.find((c) => c.isDefault)?.id ?? writable[0]?.id;
  const initialDate =
    list === "today" ? today : list === "upcoming" ? addDaysIso(today, 1) : "";

  function scoped(
    task: TaskListItem,
    mode: ScopeAction["mode"],
    run: ScopeAction["run"],
  ) {
    if (calendars.find((c) => c.id === task.calendarId)?.caldav?.readOnly)
      return;
    if (task.isRecurring) setPending({ mode, itemTitle: task.summary, run });
    else run("all");
  }
  const actions: TaskActions = {
    toggle: (task) => {
      if (task.status === "COMPLETED") {
        void toggleTaskCompletion(task.uid, task.activeOccurrenceStart, false);
      } else {
        void completion.complete(task, () => toggleTaskCompletion(task.uid, task.activeOccurrenceStart, true));
      }
    },
    isCompleting: completion.isCompleting,
    edit: (task, patch) =>
      scoped(task, "edit", (scope) => {
        void updateItem({
          ...patch,
          uid: task.uid,
          scope,
          occurrenceStart:
            task.activeOccurrenceStart ?? task.dtstart ?? task.due ?? undefined,
        });
      }),
    remove: (task) =>
      scoped(task, "delete", (scope) => {
        void deleteItem(
          task.uid,
          scope,
          task.activeOccurrenceStart ?? task.dtstart ?? task.due,
        );
      }),
  };
  function move(task: TaskListItem, status: TaskStatus) {
    if (
      task.status === status ||
      calendars.find((c) => c.id === task.calendarId)?.caldav?.readOnly
    )
      return;
    if (status === "COMPLETED") actions.toggle(task);
    else actions.edit(task, { status });
  }
  return (
    <div className="tasks-workspace flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5">
        <button
          className="task-control"
          aria-label={ES.tasks.toggleLists}
          aria-pressed={panel}
          onClick={() => setPanel(!panel)}
        >
          <PanelLeft size={16} />
        </button>
        <h1 className="mr-auto flex items-center gap-2 text-sm font-semibold">
          {ES.tasks.smart[list]}{" "}
          <span className="text-xs font-normal tabular-nums text-[var(--text-muted)]">
            {rows.length}
          </span>
        </h1>
        <select
          className="task-field"
          aria-label={ES.tasks.view}
          value={view}
          onChange={(e) => setView(e.target.value as typeof view)}
        >
          <option value="list">{ES.tasks.list}</option>
          <option value="board">{ES.tasks.board}</option>
        </select>
        {view === "list" && (
          <label className="task-control">
            <span className="task-group-label">{ES.tasks.groupBy}</span>
            <select
              aria-label={ES.tasks.groupBy}
              value={group}
              onChange={(e) => setGroup(e.target.value as GroupBy)}
            >
              {Object.entries(ES.tasks.group).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-center gap-1 rounded border border-[var(--border-hairline)] px-2 text-[var(--text-muted)]">
          <Search size={13} />
          <input
            type="search"
            className="w-24 py-1 text-xs text-[var(--text-primary)] outline-none"
            aria-label={ES.tasks.search}
            placeholder={ES.tasks.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          className="flex h-7 items-center gap-1 rounded-md bg-[var(--accent-blue)] px-2.5 text-xs font-medium text-white"
          onClick={() =>
            openQuickCreate({
              defaultKind: "vtodo",
              date: initialDate || today,
              allDay: true,
            })
          }
        >
          <Plus size={14} />
          {ES.tasks.newTask}
        </button>
      </header>
      <div className="relative flex min-h-0 flex-1">
        {panel && (
          <TasksSidebar
            list={list}
            onList={setList}
            counts={counts}
            calendars={calendars}
            excluded={excluded}
            priority={priority}
            setPriority={setPriority}
            toggleCalendar={(id) =>
              setExcluded((previous) => {
                const next = new Set(previous);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
        )}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <TasksQuickAddBar
            today={today}
            initialDate={initialDate}
            initialCalendar={initialCalendar}
            initialPriority={priority ?? 0}
          />
          {error && (
            <div
              role="alert"
              className="p-3 text-xs text-[var(--color-red-text)]"
            >
              {error}{" "}
              <button
                className="task-control"
                onClick={() => void refreshAllTasks()}
              >
                {ES.tasks.retry}
              </button>
            </div>
          )}
          {view === "list" ? (
            <TasksListView
              tasks={completion.rows}
              group={group}
              calendars={calendars}
              actions={actions}
              today={today}
              now={now}
            />
          ) : (
            <TasksKanbanView
              tasks={completion.rows}
              calendars={calendars}
              actions={actions}
              move={move}
              today={today}
              now={now}
              initialDate={initialDate}
              initialCalendar={initialCalendar}
              initialPriority={priority ?? 0}
            />
          )}
        </main>
      </div>
      {pending && (
        <RecurrenceScopeModal
          isOpen
          mode={pending.mode}
          itemTitle={pending.itemTitle}
          onCancel={() => setPending(null)}
          onSelect={(scope) => {
            pending.run(scope);
            setPending(null);
          }}
        />
      )}
    </div>
  );
}
