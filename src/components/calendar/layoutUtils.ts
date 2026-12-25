import { ES } from "../../i18n/es";
import {
  SEMANTIC_COLORS,
  type CalendarDef,
  type CalendarItemKind,
  type CalendarOccurrence,
  type WeekStart,
} from "../../lib/types";

export const SNAP_MINUTES = 15;
export const HOUR_HEIGHT_PX = 48;
export const DEFAULT_TIMED_BLOCK_MINUTES = 60;
export const DEFAULT_VTODO_RENDER_MINUTES = 30;
export const CALENDAR_DRAG_MIME = "application/x-flownotes-calendar-item";

export interface TimedBlock {
  id: string;
  startMinutes: number;
  endMinutes: number;
}

export interface PositionedBlock extends TimedBlock {
  column: number;
  totalColumns: number;
  leftPercent: number;
  widthPercent: number;
}

export interface CalendarColors {
  accent: string;
  tagBg: string;
  surfaceBg: string;
}

export interface CalendarDragPayload {
  source: "grid" | "month" | "allDay" | "tasksPanel";
  uid: string;
  kind: CalendarItemKind;
  summary: string;
  isRecurring: boolean;
  occurrenceStart: string | null;
  start: string | null;
  end: string | null;
  due: string | null;
  allDay: boolean;
  durationMinutes: number | null;
}

export interface WeekSpanSegment {
  key: string;
  occ: CalendarOccurrence;
  startCol: number;
  span: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
  lane: number;
}

let activeDragPayloadFallback: CalendarDragPayload | null = null;

/**
 * Deterministic sweep-line / interval-graph column packer for overlapping
 * timed blocks. Guarantees disjoint horizontal bounding boxes for any two
 * blocks whose intervals overlap.
 */
export function layoutOverlappingEvents<T extends TimedBlock>(
  events: T[]
): Array<T & PositionedBlock> {
  if (events.length === 0) return [];

  const normalized = events
    .map((event) => ({
      event,
      start: Math.max(0, Math.min(1440, event.startMinutes)),
      effEnd: Math.max(
        Math.max(0, Math.min(1440, event.startMinutes)) + SNAP_MINUTES,
        Math.min(1440, event.endMinutes)
      ),
    }))
    .sort((a, b) => {
      if (a.start !== b.start) return a.start - b.start;
      const durDiff = b.effEnd - b.start - (a.effEnd - a.start);
      if (durDiff !== 0) return durDiff;
      return a.event.id.localeCompare(b.event.id);
    });

  const positioned: Array<T & PositionedBlock> = [];
  let cluster: typeof normalized = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const colEnds: number[] = [];
    const assigned: Array<{ entry: (typeof normalized)[number]; column: number }> =
      [];

    for (const entry of cluster) {
      let col = colEnds.findIndex((end) => end <= entry.start);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(entry.effEnd);
      } else {
        colEnds[col] = entry.effEnd;
      }
      assigned.push({ entry, column: col });
    }

    const totalColumns = Math.max(1, colEnds.length);
    const widthPercent = 100 / totalColumns;

    for (const { entry, column } of assigned) {
      positioned.push({
        ...entry.event,
        column,
        totalColumns,
        leftPercent: column * widthPercent,
        widthPercent,
      });
    }

    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const entry of normalized) {
    if (cluster.length > 0 && entry.start >= clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(entry);
    if (entry.effEnd > clusterMaxEnd) {
      clusterMaxEnd = entry.effEnd;
    }
  }
  flushCluster();

  return positioned;
}

export function snapMinutes(minutes: number, step = SNAP_MINUTES): number {
  const clamped = Math.max(0, Math.min(1440, minutes));
  return Math.max(0, Math.min(1440, Math.round(clamped / step) * step));
}

export function minutesToTimeStr(minutes: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(minutes)));
  if (clamped >= 1440) return "23:59";
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function timeStrToMinutes(time: string): number {
  const match = /(\d{2}):(\d{2})/.exec(time);
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function formatRfc5545Duration(minutes: number): string {
  const safe = Math.max(SNAP_MINUTES, Math.round(minutes));
  return `PT${safe}M`;
}

export function parseLocalDate(dateIso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateIso);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

export function toLocalDateIso(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getLocalTodayIso(): string {
  return toLocalDateIso(new Date());
}

export function addDaysIso(dateIso: string, deltaDays: number): string {
  const dt = parseLocalDate(dateIso);
  dt.setDate(dt.getDate() + deltaDays);
  return toLocalDateIso(dt);
}

export function diffDaysIso(startIso: string, endIso: string): number {
  const s = parseLocalDate(startIso);
  const e = parseLocalDate(endIso);
  const sUtc = Date.UTC(s.getFullYear(), s.getMonth(), s.getDate());
  const eUtc = Date.UTC(e.getFullYear(), e.getMonth(), e.getDate());
  return Math.round((eUtc - sUtc) / 86_400_000);
}

export function isDateOnlyString(raw: string | null | undefined): boolean {
  return Boolean(raw && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()));
}

export function extractDatePart(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const prefix = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return prefix ? prefix[1] : null;
}

export function extractTimeMinutes(
  raw: string | null | undefined
): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const match = /T(\d{2}):(\d{2})/.exec(trimmed);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function buildLocalDateTimeIso(dateIso: string, minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const dayOffset = Math.floor(safe / 1440);
  const timeMin = safe % 1440;
  const targetDate = dayOffset > 0 ? addDaysIso(dateIso, dayOffset) : dateIso;
  return `${targetDate}T${minutesToTimeStr(timeMin)}:00`;
}

export function getOccurrenceDurationMinutes(
  occ: Pick<CalendarOccurrence, "kind" | "start" | "end" | "due" | "allDay">
): number {
  if (occ.allDay) return DEFAULT_TIMED_BLOCK_MINUTES;
  const startMin = extractTimeMinutes(occ.start);
  if (startMin === null) return DEFAULT_TIMED_BLOCK_MINUTES;

  const endMin = extractTimeMinutes(occ.end);
  const startDate = extractDatePart(occ.start);
  const endDate = extractDatePart(occ.end);
  if (endMin !== null && startDate && endDate) {
    const dayDiff = diffDaysIso(startDate, endDate);
    const total = dayDiff * 1440 + (endMin - startMin);
    if (total > 0) return Math.max(SNAP_MINUTES, total);
  }

  if (occ.kind === "vtodo") {
    return DEFAULT_VTODO_RENDER_MINUTES;
  }
  return DEFAULT_TIMED_BLOCK_MINUTES;
}

export function shouldShowSeparateDueMarker(occ: CalendarOccurrence): boolean {
  if (occ.kind !== "vtodo" || occ.allDay || !occ.due) return false;
  if (occ.due === occ.end) return false;
  const startDate = extractDatePart(occ.start);
  const dueDate = extractDatePart(occ.due);
  if (!dueDate) return false;
  if (startDate && dueDate !== startDate) return true;
  if (occ.end !== null) {
    const endMin = extractTimeMinutes(occ.end);
    const dueMin = extractTimeMinutes(occ.due);
    if (endMin !== null && dueMin !== null && endMin !== dueMin) {
      return true;
    }
    if (endMin !== null && dueMin === null) {
      return true;
    }
  }
  return false;
}

export function getWeekDates(
  anchorDate: string,
  weekStartsOn: WeekStart
): string[] {
  const dt = parseLocalDate(anchorDate);
  const jsDay = dt.getDay();
  const offset = weekStartsOn === "sunday" ? jsDay : (jsDay + 6) % 7;
  const start = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - offset);
  const days: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const cur = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + i
    );
    days.push(toLocalDateIso(cur));
  }
  return days;
}

export function getMonthGridWeeks(
  anchorDate: string,
  weekStartsOn: WeekStart
): string[][] {
  const dt = parseLocalDate(anchorDate);
  const year = dt.getFullYear();
  const month = dt.getMonth();
  const first = new Date(year, month, 1);
  const jsDay = first.getDay();
  const offset = weekStartsOn === "sunday" ? jsDay : (jsDay + 6) % 7;
  const gridStart = new Date(year, month, 1 - offset);
  const lastOfMonth = new Date(year, month + 1, 0);
  const totalDaysFromStart =
    offset + lastOfMonth.getDate();
  const numWeeks = Math.min(6, Math.max(5, Math.ceil(totalDaysFromStart / 7)));

  const weeks: string[][] = [];
  for (let w = 0; w < numWeeks; w += 1) {
    const row: string[] = [];
    for (let d = 0; d < 7; d += 1) {
      const cur = new Date(
        gridStart.getFullYear(),
        gridStart.getMonth(),
        gridStart.getDate() + w * 7 + d
      );
      row.push(toLocalDateIso(cur));
    }
    weeks.push(row);
  }
  return weeks;
}

export function getOccurrenceInclusiveDateRange(occ: CalendarOccurrence): {
  startDate: string;
  endDate: string;
  isMultiDay: boolean;
} | null {
  const startDate = extractDatePart(occ.start) ?? extractDatePart(occ.due);
  if (!startDate) return null;

  if (occ.allDay) {
    if (occ.kind === "vevent") {
      const rawEnd = extractDatePart(occ.end);
      if (rawEnd) {
        const diff = diffDaysIso(startDate, rawEnd);
        const endDate = diff > 1 ? addDaysIso(rawEnd, -1) : startDate;
        return {
          startDate,
          endDate,
          isMultiDay: endDate > startDate,
        };
      }
      return { startDate, endDate: startDate, isMultiDay: false };
    }
    // VTODO all-day: span start..due if both exist and due > start
    const dueDate = extractDatePart(occ.due);
    if (dueDate && dueDate > startDate) {
      return { startDate, endDate: dueDate, isMultiDay: true };
    }
    return { startDate, endDate: startDate, isMultiDay: false };
  }

  // Timed event spanning multiple calendar days
  const rawEnd = extractDatePart(occ.end);
  if (occ.kind === "vevent" && rawEnd && rawEnd > startDate) {
    const endMin = extractTimeMinutes(occ.end);
    const effectiveEnd =
      endMin === 0 ? addDaysIso(rawEnd, -1) : rawEnd;
    if (effectiveEnd > startDate) {
      return { startDate, endDate: effectiveEnd, isMultiDay: true };
    }
  }

  return { startDate, endDate: startDate, isMultiDay: false };
}

export function buildWeekSpanSegments(
  weekDates: string[],
  occurrences: CalendarOccurrence[]
): WeekSpanSegment[] {
  if (weekDates.length === 0) return [];
  const weekStart = weekDates[0];
  const weekEnd = weekDates[weekDates.length - 1];

  const raw: Array<Omit<WeekSpanSegment, "lane">> = [];

  for (const occ of occurrences) {
    const range = getOccurrenceInclusiveDateRange(occ);
    if (!range) continue;
    if (range.endDate < weekStart || range.startDate > weekEnd) continue;

    const clampedStart =
      range.startDate < weekStart ? weekStart : range.startDate;
    const clampedEnd = range.endDate > weekEnd ? weekEnd : range.endDate;
    const startCol = Math.max(0, diffDaysIso(weekStart, clampedStart));
    const endCol = Math.min(6, diffDaysIso(weekStart, clampedEnd));
    const span = Math.max(1, endCol - startCol + 1);

    raw.push({
      key: `${occ.uid}|${occ.occurrenceStart}|${weekStart}`,
      occ,
      startCol,
      span,
      continuesBefore: range.startDate < weekStart,
      continuesAfter: range.endDate > weekEnd,
    });
  }

  raw.sort((a, b) => {
    if (a.startCol !== b.startCol) return a.startCol - b.startCol;
    if (b.span !== a.span) return b.span - a.span;
    return a.occ.uid.localeCompare(b.occ.uid);
  });

  const laneEnds: number[] = [];
  const result: WeekSpanSegment[] = [];

  for (const item of raw) {
    const endCol = item.startCol + item.span - 1;
    let lane = laneEnds.findIndex((lastEnd) => lastEnd < item.startCol);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(endCol);
    } else {
      laneEnds[lane] = endCol;
    }
    result.push({ ...item, lane });
  }

  return result;
}

export function resolveCalendarColors(
  colorOverride: string | null | undefined,
  calendar: CalendarDef | undefined
): CalendarColors {
  const color = colorOverride || calendar?.color || "blue";
  if ((SEMANTIC_COLORS as readonly string[]).includes(color)) {
    return {
      accent: `var(--color-${color}-text)`,
      tagBg: `var(--color-${color}-tag-bg)`,
      surfaceBg: `var(--color-${color}-surface-bg)`,
    };
  }
  return {
    accent: color,
    tagBg: "var(--bg-subtle)",
    surfaceBg: "var(--bg-subtle)",
  };
}

export function formatShortDayHeader(dateIso: string): {
  weekday: string;
  day: number;
} {
  const dt = parseLocalDate(dateIso);
  const weekday = new Intl.DateTimeFormat("es", { weekday: "short" })
    .format(dt)
    .replace(/\.$/, "");
  return { weekday, day: dt.getDate() };
}

export function formatWeekdayHeaders(weekStartsOn: WeekStart): string[] {
  const codes =
    weekStartsOn === "sunday"
      ? (["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const)
      : (["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const);
  return codes.map((code) => ES.recurrence.weekdaysFull[code].slice(0, 3));
}

export function formatListDayHeading(dateIso: string): string {
  const dt = parseLocalDate(dateIso);
  const raw = new Intl.DateTimeFormat("es", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(dt);
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function formatCompactDate(raw: string | null | undefined): string {
  const datePart = extractDatePart(raw);
  if (!datePart) return "";
  const dt = parseLocalDate(datePart);
  const dayStr = new Intl.DateTimeFormat("es", {
    day: "numeric",
    month: "short",
  }).format(dt);
  const timeMin = extractTimeMinutes(raw);
  if (timeMin !== null) {
    return `${dayStr} · ${minutesToTimeStr(timeMin)}`;
  }
  return dayStr;
}

export function serializeDragPayload(
  dataTransfer: DataTransfer | null | undefined,
  payload: CalendarDragPayload
): void {
  activeDragPayloadFallback = payload;
  if (!dataTransfer) return;
  const json = JSON.stringify(payload);
  try {
    dataTransfer.setData(CALENDAR_DRAG_MIME, json);
  } catch {
    // Ignore environments restricting custom MIME types
  }
  try {
    dataTransfer.setData("text/plain", json);
  } catch {
    // Ignore if unavailable
  }
  dataTransfer.effectAllowed = "move";
}

export function clearActiveDragPayload(): void {
  activeDragPayloadFallback = null;
}

export function readDragPayload(
  dataTransfer: DataTransfer | null | undefined
): CalendarDragPayload | null {
  if (dataTransfer) {
    const raw =
      safeGetData(dataTransfer, CALENDAR_DRAG_MIME) ||
      safeGetData(dataTransfer, "text/plain");
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<CalendarDragPayload>;
        if (
          parsed &&
          typeof parsed.uid === "string" &&
          (parsed.kind === "vevent" || parsed.kind === "vtodo")
        ) {
          return {
            source: parsed.source ?? "tasksPanel",
            uid: parsed.uid,
            kind: parsed.kind,
            summary: typeof parsed.summary === "string" ? parsed.summary : "",
            isRecurring: Boolean(parsed.isRecurring),
            occurrenceStart: parsed.occurrenceStart ?? null,
            start: parsed.start ?? null,
            end: parsed.end ?? null,
            due: parsed.due ?? null,
            allDay: Boolean(parsed.allDay),
            durationMinutes:
              typeof parsed.durationMinutes === "number"
                ? parsed.durationMinutes
                : null,
          };
        }
      } catch {
        // Ignore non-calendar text drops
      }
    }
  }
  return activeDragPayloadFallback;
}

function safeGetData(dt: DataTransfer, mime: string): string {
  try {
    return dt.getData(mime);
  } catch {
    return "";
  }
}
