import {
  CalendarDays,
  CalendarRange,
  CheckCheck,
  CircleAlert,
  Inbox,
  ListChecks,
} from "lucide-react";
import { ES } from "../../i18n/es";
import type { CalendarDef } from "../../lib/types";
import { CustomCheckbox } from "../ui/CustomCheckbox";
import { priorities } from "../calendar/PriorityOptions";
import { resolveCalendarColors } from "../calendar/layoutUtils";
import { smartLists, type SmartList } from "./taskLists";

interface Props {
  list: SmartList;
  counts: Record<SmartList, number>;
  onList: (list: SmartList) => void;
  calendars: CalendarDef[];
  excluded: Set<string>;
  toggleCalendar: (id: string) => void;
  priority: number | null;
  setPriority: (priority: number | null) => void;
}
const icons = {
  all: ListChecks,
  today: CalendarDays,
  upcoming: CalendarRange,
  inbox: Inbox,
  overdue: CircleAlert,
  completed: CheckCheck,
};

export function TasksSidebar({
  list,
  counts,
  onList,
  calendars,
  excluded,
  toggleCalendar,
  priority,
  setPriority,
}: Props) {
  return (
    <aside className="tasks-sidebar shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-2 text-[13px]">
      <h2 className="task-section">{ES.tasks.lists}</h2>
      {smartLists.map((key) => {
        const Icon = icons[key];
        return (
          <button
            key={key}
            className="task-nav"
            aria-current={key === list ? "page" : undefined}
            onClick={() => onList(key)}
          >
            <Icon size={15} strokeWidth={1.75} />
            {ES.tasks.smart[key]}
            <span
              className={`ml-auto rounded px-1.5 text-[11px] tabular-nums ${key === "overdue" && counts[key] ? "bg-[var(--color-red-tag-bg)] text-[var(--color-red-text)]" : "text-[var(--text-muted)]"}`}
            >
              {counts[key]}
            </span>
          </button>
        );
      })}
      <h2 className="task-section">{ES.tasks.collections}</h2>
      {calendars.map((cal) => (
        <label className="task-nav cursor-pointer" key={cal.id}>
          <CustomCheckbox
            color={resolveCalendarColors(null, cal).accent}
            checked={!excluded.has(cal.id)}
            onChange={() => toggleCalendar(cal.id)}
          />
          <span className="truncate">{cal.name}</span>
        </label>
      ))}
      <h2 className="task-section">{ES.sidePeek.calendar.priorityLabel}</h2>
      {priorities.slice(1).map((p) => (
        <button
          key={p.value}
          aria-pressed={priority === p.value}
          className="task-nav"
          onClick={() => setPriority(priority === p.value ? null : p.value)}
        >
          <span
            className="mx-1 h-2 w-2 rounded-full"
            style={{ backgroundColor: p.color }}
          />
          {p.label}
        </button>
      ))}
    </aside>
  );
}
