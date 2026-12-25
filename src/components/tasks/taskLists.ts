import { ES } from "../../i18n/es";
import type { TaskListItem } from "../../lib/types";
import { priorities } from "../calendar/PriorityOptions";

export type SmartList = keyof typeof ES.tasks.smart;
export type GroupBy = keyof typeof ES.tasks.group;
export type TaskStatus = keyof typeof ES.tasks.columns;
export const smartLists = Object.keys(ES.tasks.smart) as SmartList[];
export const taskStatuses = Object.keys(ES.tasks.columns) as TaskStatus[];

export function priorityOf(task: TaskListItem) {
  const level = task.priority;
  if (!level) return priorities[0];
  return priorities[level < 5 ? 1 : level === 5 ? 2 : 3];
}

export function matchesList(
  task: TaskListItem,
  list: SmartList,
  today: string,
  now: number,
) {
  if (list === "completed") return task.status === "COMPLETED";
  if (task.status === "COMPLETED" || task.status === "CANCELLED") return false;
  const start = task.dtstart?.slice(0, 10);
  const due = task.due?.slice(0, 10);
  const target = task.due ?? task.dtstart;
  switch (list) {
    case "all":
      return true;
    case "inbox":
      return !target;
    case "today":
      return due === today || start === today;
    case "upcoming":
      return Boolean((due && due > today) || (start && start > today));
    case "overdue":
      return Boolean(
        task.overdueOccurrenceStart ||
        (target &&
          (task.allDay || target.length === 10
            ? target.slice(0, 10) < today
            : Date.parse(target) < now)),
      );
  }
}
