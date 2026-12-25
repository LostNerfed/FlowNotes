import { CalendarDays, Flag, Link2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type { CalendarSearchHit } from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { PriorityOptions, priorities } from "../calendar/PriorityOptions";
import { addDaysIso } from "../calendar/layoutUtils";
import type { TaskStatus } from "./taskLists";

interface Props {
  today: string;
  initialDate?: string;
  initialPriority?: number;
  initialCalendar?: string;
  status?: TaskStatus;
  compact?: boolean;
  onCreated?: () => void;
}

export function TasksQuickAddBar({
  today,
  initialDate = "",
  initialPriority = 0,
  initialCalendar,
  status = "NEEDS-ACTION",
  compact,
  onCreated,
}: Props) {
  const calendars = useCalendarStore((s) => s.calendars);
  const create = useCalendarStore((s) => s.createItem);
  const writable = calendars.filter((cal) => !cal.caldav?.readOnly);
  const [chosenCalendar, setCalendar] = useState<string>();
  const calendar =
    writable.find((cal) => cal.id === (chosenCalendar ?? initialCalendar)) ??
    writable.find((cal) => cal.isDefault) ??
    writable[0];
  const [title, setTitle] = useState("");
  const [chosenDateMode, setDateChoice] = useState<string>();
  const dateChoice = chosenDateMode ?? (initialDate ? "custom" : "");
  const [chosenDate, setDate] = useState<string>();
  const date = chosenDate ?? initialDate;
  const [chosenPriority, setPriority] = useState<number>();
  const priority = chosenPriority ?? initialPriority;
  const [linkOpen, setLinkOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [events, setEvents] = useState<CalendarSearchHit[]>([]);
  const [parent, setParent] = useState<CalendarSearchHit | null>(null);
  const [busy, setBusy] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!linkOpen) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api
        .searchCalendarItems(query, 100)
        .then((items) => {
          if (active) setEvents(items.filter((item) => item.kind === "vevent"));
        })
        .catch(() => {
          if (active) setEvents([]);
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [linkOpen, query]);

  const due =
    dateChoice === "today"
      ? today
      : dateChoice === "tomorrow"
        ? addDaysIso(today, 1)
        : dateChoice === "custom"
          ? date
          : "";
  return (
    <form
      className={`task-capture ${compact ? "is-compact" : ""}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim() || !calendar || busy) return;
        setBusy(true);
        try {
          const item = await create({
            kind: "vtodo",
            calendarId: calendar.id,
            summary: title.trim(),
            status,
            due: due || null,
            dtstart: null,
            dtend: null,
            allDay: true,
            priority,
            relatedToUid: parent?.uid ?? null,
          });
          if (item) {
            setTitle("");
            setLinkOpen(false);
            onCreated?.();
            titleInput.current?.focus();
          }
        } finally {
          setBusy(false);
        }
      }}
    >
      <input
        ref={titleInput}
        autoFocus={compact}
        aria-label={ES.tasks.capture}
        placeholder={ES.tasks.capture}
        value={title}
        readOnly={busy}
        onChange={(e) => setTitle(e.target.value)}
        className="min-w-32 flex-1 text-[13px] outline-none"
      />
      <label className="task-control">
        <CalendarDays size={13} />
        <select
          aria-label={ES.tasks.group.date}
          value={dateChoice}
          onChange={(e) => setDateChoice(e.target.value)}
        >
          <option value="">{ES.tasks.noDate}</option>
          <option value="today">{ES.tasks.smart.today}</option>
          <option value="tomorrow">{ES.tasks.tomorrow}</option>
          <option value="custom">{ES.tasks.chooseDate}</option>
        </select>
      </label>
      {dateChoice === "custom" && (
        <input
          type="date"
          required
          aria-label={ES.tasks.chooseDate}
          className="task-field"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      )}
      <label className="task-control">
        <Flag
          size={13}
          style={{ color: priorities.find((p) => p.value === priority)?.color }}
        />
        <select
          aria-label={ES.sidePeek.calendar.priorityLabel}
          value={priority}
          onChange={(e) => setPriority(Number(e.target.value))}
        >
          <PriorityOptions />
        </select>
      </label>
      <select
        className="task-control max-w-32"
        aria-label={ES.calendar.quickCreate.calendarLabel}
        value={calendar?.id ?? ""}
        onChange={(e) => setCalendar(e.target.value)}
      >
        {writable.map((cal) => (
          <option key={cal.id} value={cal.id}>
            {cal.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="task-control max-w-32"
        aria-expanded={linkOpen}
        title={ES.calendar.quickCreate.relatedEventLabel}
        aria-label={ES.calendar.quickCreate.relatedEventLabel}
        onClick={() => setLinkOpen(!linkOpen)}
      >
        <Link2 size={14} />
        {parent && <span className="truncate">{parent.summary}</span>}
      </button>
      {linkOpen && (
        <div className="flex w-full flex-wrap items-center gap-2">
          <input
            className="task-field"
            type="search"
            aria-label={ES.calendar.quickCreate.relatedEventLabel}
            placeholder={ES.sidebar.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="task-field max-w-full"
            aria-label={ES.sidePeek.calendar.parentEventLabel}
            value={parent?.uid ?? ""}
            onChange={(e) => {
              setParent(events.find((ev) => ev.uid === e.target.value) ?? null);
              setLinkOpen(false);
            }}
          >
            <option value="">{ES.calendar.quickCreate.noRelatedEvent}</option>
            {parent && !events.some((event) => event.uid === parent.uid) && (
              <option value={parent.uid}>{parent.summary}</option>
            )}
            {events.map((ev) => (
              <option key={ev.uid} value={ev.uid}>
                {ev.summary}
              </option>
            ))}
          </select>
        </div>
      )}
      <button
        type="submit"
        disabled={busy || !calendar || !title.trim()}
        className={compact || title.trim() ? "task-control" : "sr-only"}
      >
        {ES.tasks.add}
      </button>
    </form>
  );
}
