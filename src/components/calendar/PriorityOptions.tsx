import { ES } from "../../i18n/es";

export const priorities = [
  {
    value: 0,
    label: ES.sidePeek.calendar.priorityNone,
    color: "var(--text-muted)",
  },
  {
    value: 1,
    label: ES.sidePeek.calendar.priorityHigh,
    color: "var(--color-red-text)",
  },
  {
    value: 5,
    label: ES.sidePeek.calendar.priorityMedium,
    color: "var(--color-orange-text)",
  },
  {
    value: 9,
    label: ES.sidePeek.calendar.priorityLow,
    color: "var(--color-blue-text)",
  },
];

export function PriorityOptions() {
  return priorities.map(({ value, label }) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));
}
