import { PriorityOptions } from "./PriorityOptions";
import { Bell, Calendar as CalendarIcon, CheckSquare, ExternalLink, Link2, MapPin, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import type {
  AlarmDef,
  CalendarItemDetail,
  CalendarItemKind,
  RecurrenceSpec,
} from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { RecurrenceBuilder } from "./RecurrenceBuilder";
import { useAnchoredPopoverPosition } from "../../lib/anchoredPopover";

export interface QuickCreatePopoverProps {
  isOpen: boolean;
  onClose: () => void;
  initialKind?: CalendarItemKind;
  initialDate?: string;
  initialStartTime?: string;
  initialEndTime?: string;
  initialAllDay?: boolean;
  initialRelatedToUid?: string | null;
  initialSourceNoteId?: string | null;
  anchorRect?: DOMRect | null;
  escapeDisabled?: boolean;
  onCreated?: (item: CalendarItemDetail) => void;
  onOpenSidePeek?: (item: CalendarItemDetail) => void;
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

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysIso(dateIso: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateIso);
  const dt = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date();
  dt.setDate(dt.getDate() + deltaDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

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

export function QuickCreatePopover({
  isOpen,
  onClose,
  initialKind = "vevent",
  initialDate,
  initialStartTime = "09:00",
  initialEndTime = "10:00",
  initialAllDay = false,
  initialRelatedToUid = null,
  initialSourceNoteId = null,
  anchorRect = null,
  escapeDisabled = false,
  onCreated,
  onOpenSidePeek,
}: QuickCreatePopoverProps) {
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

  const parentEvents = useMemo(() => {
    const map = new Map<string, string>();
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
    return [...map.entries()]
      .map(([uid, summary]) => ({ uid, summary }))
      .sort((a, b) => a.summary.localeCompare(b.summary, "es"));
  }, [occurrences, itemsByUidCache]);

  const baseId = useId();
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const { containerRef, style: popoverStyle } =
    useAnchoredPopoverPosition<HTMLFormElement>(isOpen, anchorRect, {
      fallbackWidth: 380,
      fallbackHeight: 540,
    });

  const [kind, setKind] = useState<CalendarItemKind>(initialKind);
  const [summary, setSummary] = useState("");
  const [date, setDate] = useState(initialDate ?? getLocalTodayIso());
  const [startTime, setStartTime] = useState(initialStartTime);
  const [endTime, setEndTime] = useState(initialEndTime);
  const [allDay, setAllDay] = useState(initialAllDay);
  const [calendarId, setCalendarId] = useState(defaultCalendarId);
  const [recurrence, setRecurrence] = useState<RecurrenceSpec | null>(null);
  const [alarmTrigger, setAlarmTrigger] = useState("");
  const [relatedToUid, setRelatedToUid] = useState<string>(
    initialRelatedToUid ?? ""
  );
  const [location, setLocation] = useState("");
  const [priority, setPriority] = useState(0);
  const [url, setUrl] = useState("");
  const [bodyMd, setBodyMd] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setKind(initialKind);
    setSummary("");
    setLocation("");
    setPriority(0);
    setUrl("");
    setBodyMd("");
    setDetailsOpen(false);
    setDate(initialDate ?? getLocalTodayIso());
    setStartTime(initialStartTime);
    setEndTime(initialEndTime);
    setAllDay(initialAllDay);
    setCalendarId(useCalendarStore.getState().calendars.find((c) => c.isDefault && !c.caldav?.readOnly)?.id ?? useCalendarStore.getState().calendars.find((c) => !c.caldav?.readOnly)?.id ?? useCalendarStore.getState().calendars[0]?.id ?? "");
    setRecurrence(null);
    setAlarmTrigger("");
    setRelatedToUid(initialRelatedToUid ?? "");
    setValidationError(null);
    setIsSaving(false);

    const focusTimer = window.setTimeout(() => {
      titleInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(focusTimer);
  }, [
    isOpen,
    initialKind,
    initialDate,
    initialStartTime,
    initialEndTime,
    initialAllDay,
    initialRelatedToUid,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    if (!calendarId && defaultCalendarId) {
      setCalendarId(defaultCalendarId);
    }
  }, [isOpen, calendarId, defaultCalendarId]);

  useEffect(() => {
    if (!isOpen || escapeDisabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, escapeDisabled, onClose]);

  if (!isOpen) {
    return null;
  }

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

  const submitItem = async (openInSidePeek: boolean) => {
    const trimmed = summary.trim();
    if (!trimmed) {
      setValidationError(ES.calendar.quickCreate.summaryRequired);
      titleInputRef.current?.focus();
      return;
    }
    const targetCalendar = calendarId || defaultCalendarId;
    if (!targetCalendar) {
      return;
    }

    setValidationError(null);
    setIsSaving(true);
    try {
      const effectiveTz = allDay
        ? null
        : (config?.defaultTimezone ?? getSystemTimezone());
      const alarms: AlarmDef[] = alarmTrigger
        ? [{ trigger: alarmTrigger, relatedEnd: false, description: null }]
        : [];

      const dtstart =
        kind === "vevent"
          ? allDay
            ? date
            : `${date}T${startTime}:00`
          : allDay
            ? recurrence
              ? date
              : null
            : `${date}T${startTime}:00`;
      const dtend =
        kind === "vevent"
          ? allDay
            ? addDaysIso(date, 1)
            : `${date}T${endTime}:00`
          : null;
      const due =
        kind === "vtodo"
          ? allDay
            ? date
            : `${date}T${endTime}:00`
          : null;

      const created = await createItem({
        calendarId: targetCalendar,
        kind,
        summary: trimmed,
        location: location.trim() || null,
        priority: kind === "vtodo" ? priority : 0,
        url: url.trim() || null,
        bodyMd: bodyMd.trim() || null,
        dtstart,
        dtend,
        due,
        allDay,
        timezone: effectiveTz,
        recurrence,
        relatedToUid: kind === "vtodo" ? relatedToUid || null : null,
        sourceNoteId: initialSourceNoteId ?? null,
        alarms,
      });

      if (created) {
        useWorkspaceStore
          .getState()
          .addToast(ES.calendar.toast.itemCreated, "success");
        onCreated?.(created);
        if (openInSidePeek) {
          useTabsStore.getState().openCalendarSidePeek(created.uid, {
            title: created.summary,
          });
          onOpenSidePeek?.(created);
        }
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
      aria-label={ES.calendar.quickCreate.title}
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
        onSubmit={(e) => {
          e.preventDefault();
          void submitItem(false);
        }}
        className={`flex w-[380px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl ${
          anchorRect ? "" : "max-h-[calc(100vh-24px)]"
        }`}
      >
        {/* Header + Kind Toggle */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2.5">
          <div className="inline-flex rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5">
            <button
              type="button"
              aria-pressed={kind === "vevent"}
              onClick={() => setKind("vevent")}
              className={`flex h-6 items-center gap-1 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors ${
                kind === "vevent"
                  ? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <CalendarIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.calendar.newEvent}</span>
            </button>
            <button
              type="button"
              aria-pressed={kind === "vtodo"}
              onClick={() => setKind("vtodo")}
              className={`flex h-6 items-center gap-1 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors ${
                kind === "vtodo"
                  ? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.calendar.newTask}</span>
            </button>
          </div>
          <button
            type="button"
            aria-label={ES.common.close}
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5 text-[12.5px]">
          <div>
            <input
              ref={titleInputRef}
              type="text"
              autoFocus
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

          {/* Date + All day */}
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

          {/* Calendar */}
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

          <label className="flex items-center gap-2 text-[var(--text-secondary)]">
            <MapPin size={14} />{ES.sidePeek.calendar.locationLabel}
            <input className="task-field ml-auto w-1/2" value={location} onChange={e => setLocation(e.target.value)} placeholder={ES.sidePeek.calendar.locationPlaceholder} />
          </label>
          {kind === "vtodo" && <label className="flex items-center justify-between text-[var(--text-secondary)]">
            {ES.sidePeek.calendar.priorityLabel}
            <select className="task-field" value={priority} onChange={e => setPriority(Number(e.target.value))}>
              <PriorityOptions />
            </select>
          </label>}

          {/* RecurrenceBuilder */}
          <RecurrenceBuilder
            value={recurrence}
            onChange={setRecurrence}
            anchorDate={date}
            compact
          />

          {/* VALARM preset */}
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

          {/* Optional related parent event (Task mode only) */}
          {kind === "vtodo" && (
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`${baseId}-related`}
                className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]"
              >
                <Link2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{ES.calendar.quickCreate.relatedEventLabel}</span>
              </label>
              <select
                id={`${baseId}-related`}
                value={relatedToUid}
                onChange={(e) => setRelatedToUid(e.target.value)}
                className="h-7 max-w-[200px] rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
              >
                <option value="">
                  {ES.calendar.quickCreate.noRelatedEvent}
                </option>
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
          )}
          <button type="button" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)} className="rounded px-1 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
            {detailsOpen ? "− " + ES.calendar.quickCreate.hideDetails : "+ " + ES.calendar.quickCreate.moreDetails}
          </button>
          {detailsOpen && <div className="grid gap-2">
            <input className="task-field" type="url" aria-label={ES.calendar.quickCreate.urlLabel} placeholder={ES.sidePeek.calendar.urlPlaceholder} value={url} onChange={e => setUrl(e.target.value)} />
            <textarea className="task-field" rows={2} aria-label={ES.calendar.quickCreate.descriptionLabel} placeholder={ES.calendar.quickCreate.descriptionPlaceholder} value={bodyMd} onChange={e => setBodyMd(e.target.value)} />
          </div>}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-4 py-2.5">
          <button
            type="button"
            disabled={isSaving || !defaultCalendarId}
            onClick={() => void submitItem(true)}
            className="flex h-8 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{ES.calendar.quickCreate.moreOptions}</span>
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
