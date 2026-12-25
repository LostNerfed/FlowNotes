import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../../lib/ipc";
import type { CalendarItemDetail, TaskListItem } from "../../../lib/types";
import { useCalendarStore } from "../../../stores/calendarStore";
import { useTabsStore } from "../../../stores/tabsStore";
import { matchesList } from "../taskLists";
import { TasksWorkspace } from "../TasksWorkspace";

const base: TaskListItem = {
  uid: "a",
  summary: "Revisar programa",
  calendarId: "personal",
  kind: "vtodo",
  status: "NEEDS-ACTION",
  priority: 1,
  dtstart: null,
  dtend: null,
  due: null,
  allDay: true,
  timezone: null,
  categories: [],
  sourceNoteId: null,
  sourceNoteTitle: null,
  relatedToUid: null,
  parentSummary: null,
  isRecurring: false,
  colorOverride: null,
  missedCount: 0,
  overdueOccurrenceStart: null,
  activeOccurrenceStart: null,
  description: "",
  location: "Aula 5",
  url: null,
  duration: null,
  completedAt: null,
  percentComplete: null,
  subtasksTotal: 2,
  subtasksCompleted: 1,
};
const calendar = {
  id: "personal",
  name: "Personal",
  color: "blue",
  visible: true,
  isDefault: true,
  sortOrder: 0,
  description: "",
  caldav: null,
};
let rows: TaskListItem[];

function detail(task: TaskListItem): CalendarItemDetail {
  return {
    ...task,
    childTasks: [],
    alarms: [],
    bodyMd: "",
    descConflict: false,
    sequence: 0,
    transp: null,
    recurrence: null,
    rdates: [],
    exdates: [],
    overrides: [],
    linkedNotes: [],
  };
}

beforeEach(() => {
  rows = [
    base,
    { ...base, uid: "b", summary: "Archivar", status: "COMPLETED" },
  ];
  useCalendarStore.getState().resetForVaultChange();
  useCalendarStore.setState({ calendars: [calendar] });
  vi.spyOn(api, "listCalendars").mockResolvedValue({
    calendars: [calendar],
    version: 1,
    displayTimezone: null,
    defaultTimezone: "UTC",
    weekStartsOn: "monday",
  });
  vi.spyOn(api, "listAllTasks").mockImplementation(async () => rows);
  vi.spyOn(api, "listUnscheduledTasks").mockResolvedValue([]);
  vi.spyOn(api, "listOverdueTasks").mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("filters and groups shared tasks, exposes subtasks and opens the existing side peek", async () => {
  render(<TasksWorkspace />);
  const newTask = screen.getByRole("button", { name: "Nueva tarea" });
  expect(newTask.querySelectorAll("svg")).toHaveLength(1);
  expect(newTask.querySelector("svg.lucide-plus")).toBeInTheDocument();
  fireEvent.click(
    await screen.findByRole("button", { name: "Revisar programa" }),
  );
  expect(useTabsStore.getState().sidePeek).toMatchObject({
    kind: "calendarItem",
    uid: "a",
  });
  expect(screen.getByText("1/2")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Agrupar por"), {
    target: { value: "priority" },
  });
  expect(screen.getByRole("heading", { name: "Alta" })).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: "Personal" }));
  expect(screen.queryByRole("button", { name: "Revisar programa" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Personal" }));
  fireEvent.click(screen.getByRole("button", { name: /^Completadas/ }));
  expect(screen.getByRole("button", { name: "Archivar" })).toBeVisible();
});

it("captures a task with Enter and refreshes the list after creation and completion", async () => {
  vi.spyOn(api, "createCalendarItem").mockImplementation(async (input) => {
    rows = [...rows, { ...base, uid: "new", summary: input.summary }];
    return detail(rows.at(-1)!);
  });
  vi.spyOn(api, "toggleTaskCompletion").mockImplementation(async (uid) => {
    rows = rows.map((task) =>
      task.uid === uid ? { ...task, status: "COMPLETED" } : task,
    );
    return {
      item: detail(rows.at(-1)!),
      notePatch: null,
      nextOccurrenceStart: null,
    };
  });
  render(<TasksWorkspace />);
  await screen.findByRole("button", { name: base.summary });
  const input = screen.getByPlaceholderText("Añadir tarea y pulsar Enter...");
  fireEvent.change(input, { target: { value: "Preparar clase" } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByRole("button", { name: "Preparar clase" });
  expect(input).toHaveValue("");
  const checkbox = screen.getByRole("checkbox", { name: "Preparar clase" });
  fireEvent.click(checkbox);
  expect(api.toggleTaskCompletion).toHaveBeenCalledWith("new", null, true);
  expect(checkbox).toBeChecked();
  await waitFor(() => expect(
    useCalendarStore.getState().allTasks.find((task) => task.uid === "new")?.status,
  ).toBe("COMPLETED"));
  expect(screen.getByRole("button", { name: "Preparar clase" })).toHaveClass("line-through");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Preparar clase" })).toBeNull(),
    { timeout: 2000 },
  );
});

it("uses the active occurrence for Kanban completion and asks for scope on other recurring moves", async () => {
  rows = [{ ...base, isRecurring: true, activeOccurrenceStart: "2026-12-22" }];
  const toggle = vi
    .spyOn(useCalendarStore.getState(), "toggleTaskCompletion")
    .mockResolvedValue(null);
  const update = vi
    .spyOn(useCalendarStore.getState(), "updateItem")
    .mockResolvedValue(null);
  render(<TasksWorkspace />);
  await screen.findByRole("button", { name: base.summary });
  fireEvent.change(screen.getByLabelText("Vista de tareas"), {
    target: { value: "board" },
  });
  const transfer = { getData: () => base.uid, setData: vi.fn() };
  fireEvent.drop(screen.getByRole("region", { name: "Completadas" }), {
    dataTransfer: transfer,
  });
  expect(toggle).toHaveBeenCalledWith("a", "2026-12-22", true);
  expect(update).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("checkbox", { name: base.summary })).not.toBeChecked());
  fireEvent.drop(screen.getByRole("region", { name: "En progreso" }), {
    dataTransfer: transfer,
  });
  expect(within(screen.getByRole("dialog")).getAllByRole("radio")).toHaveLength(
    3,
  );
  expect(update).not.toHaveBeenCalled();
});

it("distinguishes inbox, today's starts and dues, future tasks and overdue deadlines", () => {
  const today = "2026-12-22",
    now = Date.parse("2026-12-22T16:00:00Z");
  expect(matchesList(base, "inbox", today, now)).toBe(true);
  const scheduled = { ...base, dtstart: today, due: "2026-12-23" };
  expect(matchesList(scheduled, "today", today, now)).toBe(true);
  expect(matchesList(scheduled, "upcoming", today, now)).toBe(true);
  expect(matchesList(scheduled, "inbox", today, now)).toBe(false);
  expect(matchesList({ ...base, due: today }, "overdue", today, now)).toBe(
    false,
  );
  expect(
    matchesList({ ...base, due: "2026-12-20" }, "overdue", today, now),
  ).toBe(true);
  expect(
    matchesList(
      { ...base, due: "2026-12-22T14:00:00Z", allDay: false },
      "overdue",
      today,
      now,
    ),
  ).toBe(true);
  expect(matchesList({ ...base, status: "CANCELLED" }, "all", today, now)).toBe(
    false,
  );
});

it("refreshes after an external calendar change and keeps a capture draft while filtering", async () => {
  render(<TasksWorkspace />);
  await screen.findByRole("button", { name: base.summary });
  const input = screen.getByPlaceholderText("Añadir tarea y pulsar Enter...");
  fireEvent.change(input, { target: { value: "Borrador" } });
  fireEvent.click(screen.getByRole("button", { name: /^Bandeja de entrada/ }));
  expect(input).toHaveValue("Borrador");
  rows = [{ ...base, summary: "Editada en el Vault" }];
  await act(async () =>
    useCalendarStore.getState().handleCalendarChanged({
      kind: "modified",
      calendarId: "personal",
      uid: base.uid,
      relPath: "personal/a.ics",
    }),
  );
  expect(screen.getByRole("button", { name: rows[0].summary })).toBeVisible();
});
