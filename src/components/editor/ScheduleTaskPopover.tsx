import { Bell, Calendar as CalendarIcon, Link2, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type {
  AlarmDef,
  CalendarItemDetail,
  CalendarSearchHit,
  RecurrenceSpec,
} from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { getLocalTodayIso } from "../calendar/layoutUtils";
import { RecurrenceBuilder } from "../calendar/RecurrenceBuilder";
import { useAnchoredPopoverPosition } from "../../lib/anchoredPopover";

export interface ScheduleTaskPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  noteId: string;
  initialTitle?: string;
  anchorRect?: DOMRect | null;
  onScheduled: (item: CalendarItemDetail) => void;
}

const TIMED_ALARM_PRESETS = [
  { value: "", label: ES.calendar.quickCreate.alarmNone },
  { value: "-PT15M", label: ES.calendar.quickCreate.alarm15Min },
  { value: "-PT30M", label: ES.calendar.quickCreate.alarm30Min },
  { value: "-PT1H", label: ES.calendar.quickCreate.alarm1Hour },
  { value: "-P1D", label: ES.calendar.quickCreate.alarm1Day },
] as const;

const ALL_DAY_ALARM_PRESETS = [
  { value: "", label: ES.calendar.quickCreate.alarmNone },
  { value: "PT9H", label: ES.calendar.quickCreate.alarmSameDay9 },
  { value: "-PT15H", label: ES.calendar.quickCreate.alarm1DayBefore9 },
  { value: "-PT39H", label: ES.calendar.quickCreate.alarm2DaysBefore9 },
] as const;

function bumpTimeByOneHour(time: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return "10:00";
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours >= 23) return "23:59";
  return `${String(hours + 1).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function getSystemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function ScheduleTaskPopover({
  isOpen,
  onClose,
  noteId,
  initialTitle = "",
  anchorRect = null,
  onScheduled,
}: ScheduleTaskPopoverProps) {
  const calendars = useCalendarStore((s) => s.calendars);
  const config = useCalendarStore((s) => s.config);
  const occurrences = useCalendarStore((s) => s.occurrences);
  const itemsByUidCache = useCalendarStore((s) => s.itemsByUidCache);
  const createItem = useCalendarStore((s) => s.createItem);

  const defaultCalendarId = useMemo(() => {
    const def = calendars.find((c) => c.isDefault && !c.caldav?.readOnly);
    if (def) return def.id;
    const writable = calendars.find((c) => !c.caldav?.readOnly);
    if (writable) return writable.id;
    return calendars[0]?.id ?? "";
  }, [calendars]);

  const baseId = useId();
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const searchSeqRef = useRef(0);
  const { containerRef, style: popoverStyle } =
    useAnchoredPopoverPosition<HTMLFormElement>(isOpen, anchorRect, {
      fallbackWidth: 380,
      fallbackHeight: 480,
    });

  const [summary, setSummary] = useState(initialTitle);
  const [date, setDate] = useState(getLocalTodayIso());
  const [allDay, setAllDay] = useState(true);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [calendarId, setCalendarId] = useState(defaultCalendarId);
  const [recurrence, setRecurrence] = useState<RecurrenceSpec | null>(null);
  const [alarmTrigger, setAlarmTrigger] = useState("");
  const [relatedToUid, setRelatedToUid] = useState("");
  const [eventQuery, setEventQuery] = useState("");
  const [searchedEvents, setSearchedEvents] = useState<CalendarSearchHit[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSummary(initialTitle);
    setDate(getLocalTodayIso());
    setAllDay(true);
    setStartTime("09:00");
    setEndTime("10:00");
    setRecurrence(null);
    setAlarmTrigger("");
    setRelatedToUid("");
    setEventQuery("");
    setSearchedEvents([]);
    setValidationError(null);
    setIsSaving(false);

    const storeCalendars = useCalendarStore.getState().calendars;
    if (storeCalendars.length === 0) {
      void useCalendarStore.getState().loadCalendars();
    } else {
      const def =
        storeCalendars.find((c) => c.isDefault && !c.caldav?.readOnly)?.id ??
        storeCalendars.find((c) => !c.caldav?.readOnly)?.id ??
        storeCalendars[0]?.id ??
        "";
      setCalendarId(def);
    }

    const focusTimer = window.setTimeout(() => {
      titleInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(focusTimer);
  }, [isOpen, initialTitle]);

  useEffect(() => {
    if (!isOpen) return;
    if (!calendarId && defaultCalendarId) {
      setCalendarId(defaultCalendarId);
    }
  }, [isOpen, calendarId, defaultCalendarId]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = eventQuery.trim();
    if (!trimmed) {
      setSearchedEvents([]);
      return;
    }
    if (typeof api.searchCalendarItems !== "function") return;
    const seq = ++searchSeqRef.current;
    const timer = window.setTimeout(() => {
      api
        .searchCalendarItems(trimmed, 12)
        .then((hits) => {
          if (seq !== searchSeqRef.current) return;
          setSearchedEvents(hits.filter((h) => h.kind === "vevent"));
        })
        .catch(() => {
          if (seq !== searchSeqRef.current) return;
          setSearchedEvents([]);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [isOpen, eventQuery]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, onClose]);

  const parentEvents = useMemo(() => {
    const map = new Map<string, string>();
    const hasQuery = eventQuery.trim().length > 0;
    if (hasQuery) {
      for (const hit of searchedEvents) {
        if (!map.has(hit.uid)) {
          map.set(hit.uid, hit.summary || hit.uid);
        }
      }
      if (relatedToUid && !map.has(relatedToUid)) {
        const cached = itemsByUidCache[relatedToUid];
        if (cached) {
          map.set(relatedToUid, cached.summary || relatedToUid);
        }
      }
    } else {
      for (const occ of occurrences) {
        if (occ.kind === "vevent" && !map.has(occ.uid)) {
          map.set(occ.uid, occ.summary || occ.uid);
        }
      }
      for (const item of Object.values(itemsByUidCache)) {
        if (item.kind === "vevent" && !map.has(item.uid)) {
          map.set(item.uid, item.summary || item.uid);
        }
      }
    }
    return [...map.entries()]
      .map(([uid, label]) => ({ uid, summary: label }))
      .sort((a, b) => a.summary.localeCompare(b.summary, "es"));
  }, [eventQuery, searchedEvents, occurrences, itemsByUidCache, relatedToUid]);

  if (!isOpen) return null;

  const alarmPresets = allDay ? ALL_DAY_ALARM_PRESETS : TIMED_ALARM_PRESETS;

  const handleToggleAllDay = (nextAllDay: boolean) => {
    setAllDay(nextAllDay);
    const validTriggers = new Set<string>(
      (nextAllDay ? ALL_DAY_ALARM_PRESETS : TIMED_ALARM_PRESETS).map(
        (p) => p.value
      )
    );
    if (!validTriggers.has(alarmTrigger)) {
      setAlarmTrigger("");
    }
  };

  const handleStartTimeChange = (nextStart: string) => {
    setStartTime(nextStart);
    if (nextStart && endTime && endTime <= nextStart) {
      setEndTime(bumpTimeByOneHour(nextStart));
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = summary.trim();
    if (!trimmed) {
      setValidationError(ES.calendar.quickCreate.summaryRequired);
      titleInputRef.current?.focus();
      return;
    }
    const targetCalendar = calendarId || defaultCalendarId;
    if (!targetCalendar) return;

    setValidationError(null);
    setIsSaving(true);
    try {
      const effectiveTz = allDay
        ? null
        : (config?.defaultTimezone ?? getSystemTimezone());
      const alarms: AlarmDef[] = alarmTrigger
        ? [{ trigger: alarmTrigger, relatedEnd: false, description: null }]
        : [];
      const dtstart = allDay
        ? recurrence
          ? date
          : null
        : `${date}T${startTime}:00`;
      const due = allDay ? date : `${date}T${endTime}:00`;

      const created = await createItem({
        calendarId: targetCalendar,
        kind: "vtodo",
        summary: trimmed,
        dtstart,
        dtend: null,
        due,
        allDay,
        timezone: effectiveTz,
        recurrence,
        relatedToUid: relatedToUid || null,
        sourceNoteId: noteId,
        alarms,
      });

      if (created) {
        useWorkspaceStore
          .getState()
          .addToast(ES.calendar.toast.itemCreated, "success");
        onScheduled(created);
        onClose();
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ES.calendar.editor.scheduleTask}
      onClick={onClose}
      className={
        anchorRect
          ? "fixed inset-0 z-50 bg-black/15"
          : "fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4"
      }
    >
      <form
        ref={containerRef}
        style={popoverStyle}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className={`flex w-[380px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl ${
          anchorRect ? "" : "max-h-[calc(100vh-24px)]"
        }`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2.5">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
            <CalendarIcon className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.75} />
            <span>{ES.calendar.editor.scheduleTask}</span>
          </span>
          <button
            type="button"
            aria-label={ES.common.close}
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5 text-[12.5px]">
          <div>
            <input
              ref={titleInputRef}
              type="text"
              autoFocus
              aria-label={ES.calendar.quickCreate.titlePlaceholder}
              value={summary}
              onChange={(e) => {
                setSummary(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder={ES.calendar.quickCreate.titlePlaceholder}
              className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] font-medium text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]"
            />
            {validationError && (
              <p className="mt-1 text-[11.5px] text-[var(--color-red-text)]">
                {validationError}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-[140px] flex-1 flex-col gap-1">
              <label
                htmlFor={`${baseId}-date`}
                className="text-[11.5px] font-medium text-[var(--text-secondary)]"
              >
                {ES.calendar.quickCreate.dateLabel}
              </label>
              <input
                id={`${baseId}-date`}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="h-8 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
              />
            </div>

            <label className="mt-4 flex cursor-pointer items-center gap-1.5 text-[12.5px] text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={allDay}
                onChange={(e) => handleToggleAllDay(e.target.checked)}
              />
              <span>{ES.calendar.quickCreate.allDayLabel}</span>
            </label>
          </div>

          {!allDay && (
            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={`${baseId}-start`}
                  className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                >
                  {ES.calendar.quickCreate.startTimeLabel}
                </label>
                <input
                  id={`${baseId}-start`}
                  type="time"
                  value={startTime}
                  onChange={(e) => handleStartTimeChange(e.target.value)}
                  className="h-8 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={`${baseId}-end`}
                  className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                >
                  {ES.calendar.quickCreate.endTimeLabel}
                </label>
                <input
                  id={`${baseId}-end`}
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="h-8 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`${baseId}-calendar`}
              className="text-[12px] font-medium text-[var(--text-secondary)]"
            >
              {ES.calendar.quickCreate.calendarLabel}
            </label>
            <select
              id={`${baseId}-calendar`}
              value={calendarId}
              onChange={(e) => setCalendarId(e.target.value)}
              className="h-7 max-w-[200px] rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            >
              {calendars.map((cal) => (
                <option
                  key={cal.id}
                  value={cal.id}
                  disabled={Boolean(cal.caldav?.readOnly)}
                >
                  {cal.name}
                  {cal.caldav?.readOnly
                    ? ` (${ES.calendar.leftPanel.readOnlyBadge})`
                    : ""}
                </option>
              ))}
            </select>
          </div>

          <RecurrenceBuilder
            value={recurrence}
            onChange={setRecurrence}
            anchorDate={date}
            compact
          />

          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`${baseId}-alarm`}
              className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]"
            >
              <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.calendar.quickCreate.alarmLabel}</span>
            </label>
            <select
              id={`${baseId}-alarm`}
              value={alarmTrigger}
              onChange={(e) => setAlarmTrigger(e.target.value)}
              className="h-7 max-w-[200px] rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            >
              {alarmPresets.map((preset) => (
                <option key={preset.value || "none"} value={preset.value}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-2.5">
            <label
              htmlFor={`${baseId}-related`}
              className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]"
            >
              <Link2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.calendar.editor.linkToEventLabel}</span>
            </label>
            <input
              type="text"
              value={eventQuery}
              onChange={(e) => setEventQuery(e.target.value)}
              placeholder={ES.calendar.editor.searchEventPlaceholder}
              aria-label={ES.calendar.editor.searchEventPlaceholder}
              className="h-7 w-full rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]"
            />
            <select
              id={`${baseId}-related`}
              value={relatedToUid}
              onChange={(e) => setRelatedToUid(e.target.value)}
              className="h-7 w-full rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            >
              <option value="">{ES.calendar.quickCreate.noRelatedEvent}</option>
              {relatedToUid &&
                !parentEvents.some((ev) => ev.uid === relatedToUid) && (
                  <option value={relatedToUid}>{relatedToUid}</option>
                )}
              {parentEvents.map((ev) => (
                <option key={ev.uid} value={ev.uid}>
                  {ev.summary}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-[6px] px-3 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {ES.common.cancel}
          </button>
          <button
            type="submit"
            disabled={isSaving || !defaultCalendarId}
            className="h-8 rounded-[6px] bg-[var(--accent-blue)] px-3.5 text-[12.5px] font-medium text-white transition-opacity hover:opacity-95 disabled:opacity-50"
          >
            {ES.calendar.quickCreate.save}
          </button>
        </div>
      </form>
    </div>
  );
}
