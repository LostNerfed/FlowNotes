import { useId } from "react";
import { ES } from "../../i18n/es";
import type { RecurrenceSpec } from "../../lib/types";

export const WEEKDAY_ORDER = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
export type WeekdayCode = (typeof WEEKDAY_ORDER)[number];

const WORKDAYS: WeekdayCode[] = ["MO", "TU", "WE", "TH", "FR"];
const JS_DAY_TO_CODE: WeekdayCode[] = [
  "SU",
  "MO",
  "TU",
  "WE",
  "TH",
  "FR",
  "SA",
];

type PresetKey =
  | "none"
  | "DAILY"
  | "WEEKLY"
  | "WORKDAYS"
  | "MONTHLY"
  | "YEARLY"
  | "CUSTOM";

export interface RecurrenceBuilderProps {
  value: RecurrenceSpec | null;
  onChange: (spec: RecurrenceSpec | null) => void;
  anchorDate?: string;
  disabled?: boolean;
  compact?: boolean;
}

function getWeekdayCodeFromIso(dateIso?: string): WeekdayCode {
  if (dateIso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateIso);
    if (match) {
      const dt = new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3])
      );
      return JS_DAY_TO_CODE[dt.getDay()];
    }
  }
  return JS_DAY_TO_CODE[new Date().getDay()];
}

function getDefaultUntilIso(anchorDate?: string): string {
  const match = anchorDate ? /^(\d{4})-(\d{2})-(\d{2})/.exec(anchorDate) : null;
  const dt = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date();
  dt.setDate(dt.getDate() + 30);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function normalizeUntilForDateInput(raw: string | null): string {
  if (!raw) return "";
  const isoMatch = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  if (isoMatch) return isoMatch[1];
  const compactMatch = /^(\d{4})(\d{2})(\d{2})/.exec(raw.trim());
  if (compactMatch) {
    return `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`;
  }
  return raw;
}

function sortDaysCanonical(days: string[]): string[] {
  const set = new Set(days.map((d) => d.trim().toUpperCase()));
  return WEEKDAY_ORDER.filter((d) => set.has(d));
}

function isWorkdays(days: string[]): boolean {
  const sorted = sortDaysCanonical(days);
  return (
    sorted.length === WORKDAYS.length &&
    WORKDAYS.every((d, i) => sorted[i] === d)
  );
}

const SUPPORTED_RRULE_KEYS = new Set([
  "FREQ",
  "INTERVAL",
  "BYDAY",
  "UNTIL",
  "COUNT",
]);

const SUPPORTED_FREQS = new Set(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);
const PLAIN_WEEKDAY_SET = new Set<string>(WEEKDAY_ORDER);

/**
 * Returns true when an RFC 5545 RRULE string contains tokens or values that
 * cannot be faithfully represented by the preset/builder controls (e.g.
 * `BYMONTH`, `BYMONTHDAY`, `BYSETPOS`, `WKST`, positional `BYDAY` like `1MO`).
 * Simple rules parsed by Rust (`FREQ=DAILY`, `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR`)
 * return false so they map back to their native presets.
 */
export function hasUnsupportedRruleTokens(
  rawRrule: string | null | undefined
): boolean {
  if (!rawRrule) return false;
  const cleaned = rawRrule.trim().replace(/^RRULE:/i, "").trim();
  if (!cleaned) return false;

  let sawFreq = false;
  for (const part of cleaned.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) return true;
    const key = trimmed.slice(0, eqIdx).trim().toUpperCase();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!SUPPORTED_RRULE_KEYS.has(key)) return true;

    if (key === "FREQ") {
      if (!SUPPORTED_FREQS.has(val.toUpperCase())) return true;
      sawFreq = true;
    } else if (key === "INTERVAL" || key === "COUNT") {
      if (!/^\d+$/.test(val) || Number.parseInt(val, 10) < 1) return true;
    } else if (key === "BYDAY") {
      const tokens = val
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      if (tokens.length === 0) return true;
      if (tokens.some((t) => !PLAIN_WEEKDAY_SET.has(t))) return true;
    } else if (key === "UNTIL" && !val) {
      return true;
    }
  }
  return !sawFreq;
}

export function detectRecurrencePreset(
  value: RecurrenceSpec | null
): PresetKey {
  if (!value) return "none";
  if (hasUnsupportedRruleTokens(value.rawRrule)) return "CUSTOM";
  const freq = value.frequency.toUpperCase();
  const interval = value.interval || 1;
  const hasEnd = Boolean(value.until) || value.count !== null;
  if (interval !== 1 || hasEnd) return "CUSTOM";

  if (freq === "DAILY" && value.daysOfWeek.length === 0) return "DAILY";
  if (freq === "MONTHLY" && value.daysOfWeek.length === 0) return "MONTHLY";
  if (freq === "YEARLY" && value.daysOfWeek.length === 0) return "YEARLY";
  if (freq === "WEEKLY") {
    if (isWorkdays(value.daysOfWeek)) return "WORKDAYS";
    if (value.daysOfWeek.length <= 1) return "WEEKLY";
  }
  return "CUSTOM";
}

function getUnitLabel(frequency: string): string {
  switch (frequency.toUpperCase()) {
    case "DAILY":
      return ES.recurrence.unitDay;
    case "WEEKLY":
      return ES.recurrence.unitWeek;
    case "MONTHLY":
      return ES.recurrence.unitMonth;
    case "YEARLY":
      return ES.recurrence.unitYear;
    default:
      return ES.recurrence.unitWeek;
  }
}

export function formatRecurrenceSummary(value: RecurrenceSpec | null): string {
  if (!value) return ES.recurrence.none;
  if (hasUnsupportedRruleTokens(value.rawRrule)) return ES.recurrence.rawRruleNotice;
  const preset = detectRecurrencePreset(value);
  if (preset === "DAILY") return ES.recurrence.daily;
  if (preset === "WEEKLY") return ES.recurrence.weekly;
  if (preset === "WORKDAYS") return ES.recurrence.workdays;
  if (preset === "MONTHLY") return ES.recurrence.monthly;
  if (preset === "YEARLY") return ES.recurrence.yearly;

  const interval = Math.max(1, value.interval || 1);
  const parts = [`${ES.recurrence.intervalPrefix} ${interval} ${getUnitLabel(value.frequency)}`];
  if (value.frequency.toUpperCase() === "WEEKLY" && value.daysOfWeek.length > 0) {
    const labels = sortDaysCanonical(value.daysOfWeek).map(
      (d) => ES.recurrence.weekdaysShort[d as WeekdayCode] ?? d
    );
    parts.push(`(${labels.join(" ")})`);
  }
  if (value.until) {
    parts.push(`→ ${normalizeUntilForDateInput(value.until)}`);
  } else if (value.count !== null) {
    parts.push(`· ${value.count} ${ES.recurrence.countUnit}`);
  }
  return parts.join(" ");
}

export function RecurrenceBuilder({
  value,
  onChange,
  anchorDate,
  disabled = false,
  compact = false,
}: RecurrenceBuilderProps) {
  const baseId = useId();
  const presetSelectId = `${baseId}-preset`;
  const endGroupName = `${baseId}-end-mode`;
  const preset = detectRecurrencePreset(value);

  const handlePresetChange = (nextPreset: PresetKey) => {
    if (nextPreset === "none") {
      onChange(null);
      return;
    }
    if (nextPreset === "DAILY") {
      onChange({
        frequency: "DAILY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: null,
      });
      return;
    }
    if (nextPreset === "WEEKLY") {
      onChange({
        frequency: "WEEKLY",
        interval: 1,
        daysOfWeek: [getWeekdayCodeFromIso(anchorDate)],
        until: null,
        count: null,
        rawRrule: null,
      });
      return;
    }
    if (nextPreset === "WORKDAYS") {
      onChange({
        frequency: "WEEKLY",
        interval: 1,
        daysOfWeek: [...WORKDAYS],
        until: null,
        count: null,
        rawRrule: null,
      });
      return;
    }
    if (nextPreset === "MONTHLY") {
      onChange({
        frequency: "MONTHLY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: null,
      });
      return;
    }
    if (nextPreset === "YEARLY") {
      onChange({
        frequency: "YEARLY",
        interval: 1,
        daysOfWeek: [],
        until: null,
        count: null,
        rawRrule: null,
      });
      return;
    }
    // CUSTOM
    onChange(
      value
        ? { ...value, rawRrule: null }
        : {
            frequency: "WEEKLY",
            interval: 1,
            daysOfWeek: [getWeekdayCodeFromIso(anchorDate)],
            until: null,
            count: null,
            rawRrule: null,
          }
    );
  };

  const handleToggleDay = (code: WeekdayCode) => {
    if (!value) return;
    const upperSet = new Set(value.daysOfWeek.map((d) => d.toUpperCase()));
    if (upperSet.has(code)) {
      upperSet.delete(code);
    } else {
      upperSet.add(code);
    }
    onChange({
      ...value,
      daysOfWeek: sortDaysCanonical([...upperSet]),
      rawRrule: null,
    });
  };

  const endMode: "never" | "until" | "count" = value?.until
    ? "until"
    : value?.count !== null && value?.count !== undefined
      ? "count"
      : "never";

  const selectedDays = new Set(
    (value?.daysOfWeek ?? []).map((d) => d.toUpperCase())
  );
  const currentFrequency = value?.frequency?.toUpperCase() ?? "WEEKLY";

  return (
    <div className={compact ? "space-y-2" : "space-y-2.5"}>
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={presetSelectId}
          className="text-[12px] font-medium text-[var(--text-secondary)]"
        >
          {ES.recurrence.label}
        </label>
        <select
          id={presetSelectId}
          disabled={disabled}
          value={preset}
          onChange={(e) => handlePresetChange(e.target.value as PresetKey)}
          className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)] disabled:opacity-50"
        >
          <option value="none">{ES.recurrence.none}</option>
          <option value="DAILY">{ES.recurrence.daily}</option>
          <option value="WEEKLY">{ES.recurrence.weekly}</option>
          <option value="WORKDAYS">{ES.recurrence.workdays}</option>
          <option value="MONTHLY">{ES.recurrence.monthly}</option>
          <option value="YEARLY">{ES.recurrence.yearly}</option>
          <option value="CUSTOM">{ES.recurrence.custom}</option>
        </select>
      </div>

      {value && (
        <div className="space-y-2.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 p-2.5 text-[12px]">
          {hasUnsupportedRruleTokens(value.rawRrule) && (
            <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)]">
              <span className="font-medium">{ES.recurrence.rawRruleNotice}: </span>
              <code className="font-mono text-[11px]">{value.rawRrule}</code>
            </div>
          )}

          {/* Interval + Frequency */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[var(--text-secondary)]">
              {ES.recurrence.intervalPrefix}
            </span>
            <input
              type="number"
              min={1}
              max={999}
              disabled={disabled}
              aria-label={`${ES.recurrence.intervalPrefix} (${getUnitLabel(currentFrequency)})`}
              value={value.interval || 1}
              onChange={(e) => {
                const parsed = Number.parseInt(e.target.value, 10);
                const nextInterval =
                  Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
                onChange({ ...value, interval: nextInterval, rawRrule: null });
              }}
              className="h-7 w-14 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 text-center text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)] disabled:opacity-50"
            />
            <select
              disabled={disabled}
              aria-label={ES.recurrence.custom}
              value={currentFrequency}
              onChange={(e) => {
                const nextFreq = e.target.value;
                onChange({
                  ...value,
                  frequency: nextFreq,
                  daysOfWeek:
                    nextFreq === "WEEKLY"
                      ? value.daysOfWeek.length > 0
                        ? value.daysOfWeek
                        : [getWeekdayCodeFromIso(anchorDate)]
                      : [],
                  rawRrule: null,
                });
              }}
              className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)] disabled:opacity-50"
            >
              <option value="DAILY">{ES.recurrence.unitDay}</option>
              <option value="WEEKLY">{ES.recurrence.unitWeek}</option>
              <option value="MONTHLY">{ES.recurrence.unitMonth}</option>
              <option value="YEARLY">{ES.recurrence.unitYear}</option>
            </select>
          </div>

          {/* Weekday selector for WEEKLY */}
          {currentFrequency === "WEEKLY" && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                {ES.recurrence.daysOfWeekLabel}
              </span>
              <div className="flex items-center gap-1">
                {WEEKDAY_ORDER.map((code) => {
                  const active = selectedDays.has(code);
                  return (
                    <button
                      key={code}
                      type="button"
                      disabled={disabled}
                      aria-label={ES.recurrence.weekdaysFull[code]}
                      aria-pressed={active}
                      onClick={() => handleToggleDay(code)}
                      className={`flex h-7 w-7 items-center justify-center rounded-full border text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                        active
                          ? "border-[var(--accent-blue)] bg-[var(--accent-blue)] text-white"
                          : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {ES.recurrence.weekdaysShort[code]}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* End condition */}
          <div className="space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {ES.recurrence.endsLabel}
            </span>
            <div className="space-y-1.5">
              <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
                <input
                  type="radio"
                  name={endGroupName}
                  disabled={disabled}
                  checked={endMode === "never"}
                  onChange={() =>
                    onChange({
                      ...value,
                      until: null,
                      count: null,
                      rawRrule: null,
                    })
                  }
                />
                <span>{ES.recurrence.endsNever}</span>
              </label>

              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
                  <input
                    type="radio"
                    name={endGroupName}
                    disabled={disabled}
                    checked={endMode === "until"}
                    onChange={() =>
                      onChange({
                        ...value,
                        until:
                          normalizeUntilForDateInput(value.until) ||
                          getDefaultUntilIso(anchorDate),
                        count: null,
                        rawRrule: null,
                      })
                    }
                  />
                  <span>{ES.recurrence.endsUntil}</span>
                </label>
                {endMode === "until" && (
                  <input
                    type="date"
                    disabled={disabled}
                    aria-label={`${ES.recurrence.endsLabel}: ${ES.recurrence.endsUntil}`}
                    value={normalizeUntilForDateInput(value.until)}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        until: e.target.value || null,
                        count: null,
                        rawRrule: null,
                      })
                    }
                    className="h-6 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)] disabled:opacity-50"
                  />
                )}
              </div>

              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-[var(--text-primary)]">
                  <input
                    type="radio"
                    name={endGroupName}
                    disabled={disabled}
                    checked={endMode === "count"}
                    onChange={() =>
                      onChange({
                        ...value,
                        until: null,
                        count: value.count && value.count > 0 ? value.count : 10,
                        rawRrule: null,
                      })
                    }
                  />
                  <span>{ES.recurrence.endsCount}</span>
                </label>
                {endMode === "count" && (
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={999}
                      disabled={disabled}
                      aria-label={`${ES.recurrence.endsLabel}: ${ES.recurrence.countUnit}`}
                      value={value.count ?? 10}
                      onChange={(e) => {
                        const parsed = Number.parseInt(e.target.value, 10);
                        onChange({
                          ...value,
                          until: null,
                          count:
                            Number.isFinite(parsed) && parsed >= 1 ? parsed : 1,
                          rawRrule: null,
                        });
                      }}
                      className="h-6 w-14 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 text-center text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)] disabled:opacity-50"
                    />
                    <span className="text-[11.5px] text-[var(--text-secondary)]">
                      {ES.recurrence.countUnit}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
