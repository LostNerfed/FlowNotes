import { CustomCheckbox } from "../ui/CustomCheckbox";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { formatErrorMessage } from "../../lib/format";
import { api } from "../../lib/ipc";
import {
  SEMANTIC_COLORS,
  type CalendarDef,
  type DeleteCalendarTarget,
  type SemanticColor,
  type WeekStart,
} from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export interface CalendarLeftPanelProps {
  escapeDisabled?: boolean;
}

const MONDAY_WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
const SUNDAY_WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

function resolveCalendarColorCss(color: string): string {
  if ((SEMANTIC_COLORS as readonly string[]).includes(color)) {
    return `var(--color-${color}-text)`;
  }
  return color || "var(--color-blue-text)";
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toIsoDate(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoYearMonth(dateIso: string): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})/.exec(dateIso);
  if (match) {
    return { year: Number(match[1]), month: Number(match[2]) - 1 };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() };
}

function buildMiniMonthDays(
  year: number,
  month: number,
  weekStartsOn: WeekStart
): Array<{ iso: string; day: number; inMonth: boolean }> {
  const firstOfMonth = new Date(year, month, 1);
  const firstJsDay = firstOfMonth.getDay(); // 0=Sun..6=Sat
  const offset =
    weekStartsOn === "sunday" ? firstJsDay : (firstJsDay + 6) % 7;
  const gridStart = new Date(year, month, 1 - offset);
  const days: Array<{ iso: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i += 1) {
    const dt = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i
    );
    days.push({
      iso: toIsoDate(dt),
      day: dt.getDate(),
      inMonth: dt.getMonth() === month && dt.getFullYear() === year,
    });
  }
  return days;
}

function formatMonthTitle(year: number, month: number): string {
  const raw = new Intl.DateTimeFormat("es", {
    month: "long",
    year: "numeric",
  }).format(new Date(year, month, 1));
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error(ES.calendar.leftPanel.icsImportError));
    reader.readAsText(file);
  });
}

export function CalendarLeftPanel({
  escapeDisabled = false,
}: CalendarLeftPanelProps) {
  const calendars = useCalendarStore((s) => s.calendars);
  const config = useCalendarStore((s) => s.config);
  const anchorDate = useCalendarStore((s) => s.anchorDate);
  const occurrences = useCalendarStore((s) => s.occurrences);
  const quickCreateIsOpen = useCalendarStore((s) => s.quickCreate.isOpen);
  const setAnchorDate = useCalendarStore((s) => s.setAnchorDate);
  const createCalendar = useCalendarStore((s) => s.createCalendar);
  const updateCalendar = useCalendarStore((s) => s.updateCalendar);
  const deleteCalendar = useCalendarStore((s) => s.deleteCalendar);
  const importIcs = useCalendarStore((s) => s.importIcs);

  const weekStartsOn: WeekStart = config?.weekStartsOn ?? "monday";
  const todayIso = getLocalTodayIso();

  const [displayMonth, setDisplayMonth] = useState(() =>
    parseIsoYearMonth(anchorDate)
  );
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createColor, setCreateColor] = useState<SemanticColor>("blue");
  const [createDesc, setCreateDesc] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const [renameTarget, setRenameTarget] = useState<CalendarDef | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<CalendarDef | null>(null);
  const [deleteMode, setDeleteMode] = useState<"moveTo" | "trash">("moveTo");
  const [moveToCalendarId, setMoveToCalendarId] = useState("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  // Sync displayed mini-month when anchorDate jumps to another month.
  useEffect(() => {
    setDisplayMonth(parseIsoYearMonth(anchorDate));
  }, [anchorDate]);

  // Close open calendar menu on outside click.
  useEffect(() => {
    if (!openMenuId) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(event.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };
    window.addEventListener("mousedown", handleMouseDown);
    return () => window.removeEventListener("mousedown", handleMouseDown);
  }, [openMenuId]);

  // Close open calendar menu when QuickCreatePopover opens above the panel.
  useEffect(() => {
    if (quickCreateIsOpen && openMenuId !== null) {
      setOpenMenuId(null);
    }
  }, [quickCreateIsOpen, openMenuId]);

  // Close topmost left-panel modal or menu on Escape.
  useEffect(() => {
    const hasOverlay =
      isCreateOpen ||
      renameTarget !== null ||
      deleteTarget !== null ||
      openMenuId !== null;
    if (!hasOverlay || escapeDisabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      if (deleteTarget !== null) {
        setDeleteTarget(null);
      } else if (renameTarget !== null) {
        setRenameTarget(null);
      } else if (isCreateOpen) {
        setIsCreateOpen(false);
      } else if (openMenuId !== null) {
        setOpenMenuId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isCreateOpen, renameTarget, deleteTarget, openMenuId, escapeDisabled]);

  const monthDays = useMemo(
    () => buildMiniMonthDays(displayMonth.year, displayMonth.month, weekStartsOn),
    [displayMonth.year, displayMonth.month, weekStartsOn]
  );

  const weekdayCodes =
    weekStartsOn === "sunday" ? SUNDAY_WEEKDAYS : MONDAY_WEEKDAYS;

  const daysWithOccurrences = useMemo(() => {
    const visibleIds = new Set(
      calendars.filter((c) => c.visible).map((c) => c.id)
    );
    const days = new Set<string>();
    for (const occ of occurrences) {
      if (!visibleIds.has(occ.calendarId)) continue;
      const iso = /^(\d{4}-\d{2}-\d{2})/.exec(occ.start)?.[1];
      if (iso) days.add(iso);
    }
    return days;
  }, [occurrences, calendars]);

  const defaultImportCalendarId = useMemo(() => {
    const def = calendars.find((c) => c.isDefault && !c.caldav?.readOnly);
    if (def) return def.id;
    const writable = calendars.find((c) => !c.caldav?.readOnly);
    if (writable) return writable.id;
    return calendars[0]?.id ?? "";
  }, [calendars]);

  const shiftMonth = (delta: -1 | 1) => {
    setDisplayMonth((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  };

  const handleToggleVisibility = (cal: CalendarDef) => {
    void updateCalendar({ id: cal.id, visible: !cal.visible });
  };

  const handleExportIcs = async (cal: CalendarDef) => {
    setOpenMenuId(null);
    try {
      const icsContent = await api.exportIcs(cal.id);
      const blob = new Blob([icsContent], {
        type: "text/calendar;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const safeName = cal.name.replace(/[\\/:*?"<>|]/g, "-").trim() || cal.id;
      link.download = `${safeName}.ics`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      useWorkspaceStore
        .getState()
        .addToast(ES.calendar.toast.icsExported, "success");
    } catch (err) {
      useWorkspaceStore
        .getState()
        .addToast(formatErrorMessage(err), "error");
    }
  };

  const handleImportFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !defaultImportCalendarId) return;
    try {
      const content = await readFileAsText(file);
      await importIcs(defaultImportCalendarId, content);
    } catch {
      useWorkspaceStore
        .getState()
        .addToast(ES.calendar.leftPanel.icsImportError, "error");
    }
  };

  const openDeleteModal = (cal: CalendarDef) => {
    if (calendars.length <= 1) return;
    const other = calendars.find((c) => c.id !== cal.id);
    setOpenMenuId(null);
    setDeleteTarget(cal);
    setDeleteMode(other ? "moveTo" : "trash");
    setMoveToCalendarId(other?.id ?? "");
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || calendars.length <= 1) return;
    const target: DeleteCalendarTarget =
      deleteMode === "moveTo" && moveToCalendarId
        ? { mode: "moveTo", calendarId: moveToCalendarId }
        : { mode: "trash" };
    const result = await deleteCalendar(deleteTarget.id, target);
    if (result) {
      setDeleteTarget(null);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = createName.trim();
    if (!trimmed) {
      setCreateError(ES.calendar.leftPanel.calendarNameRequired);
      return;
    }
    const created = await createCalendar({
      name: trimmed,
      color: createColor,
      description: createDesc.trim() || null,
    });
    if (created) {
      setIsCreateOpen(false);
      setCreateName("");
      setCreateDesc("");
      setCreateColor("blue");
      setCreateError(null);
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameError(ES.calendar.leftPanel.calendarNameRequired);
      return;
    }
    const updated = await updateCalendar({ id: renameTarget.id, name: trimmed });
    if (updated) {
      setRenameTarget(null);
      setRenameDraft("");
      setRenameError(null);
    }
  };

  const otherCalendarsForDelete = deleteTarget
    ? calendars.filter((c) => c.id !== deleteTarget.id)
    : [];

  return (
    <aside
      ref={panelRef}
      aria-label={ES.calendar.leftPanel.title}
      className="flex h-full w-[220px] shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)]"
    >
      {/* Mini-month calendar */}
      <div
        aria-label={ES.calendar.leftPanel.miniCalendarLabel}
        className="border-b border-[var(--border-hairline)] px-3 py-3"
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[12px] font-semibold text-[var(--text-primary)]">
            {formatMonthTitle(displayMonth.year, displayMonth.month)}
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              aria-label={ES.calendar.leftPanel.prevMonth}
              onClick={() => shiftMonth(-1)}
              className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              aria-label={ES.calendar.leftPanel.nextMonth}
              onClick={() => shiftMonth(1)}
              className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="mb-1 grid grid-cols-7 text-center text-[10px] font-medium text-[var(--text-muted)]">
          {weekdayCodes.map((code) => (
            <span key={code} className="py-0.5">
              {ES.recurrence.weekdaysShort[code]}
            </span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-y-0.5 text-center">
          {monthDays.map((cell) => {
            const isSelected = cell.iso === anchorDate;
            const isToday = cell.iso === todayIso;
            const hasEvents = daysWithOccurrences.has(cell.iso);
            return (
              <button
                key={cell.iso}
                type="button"
                aria-label={cell.iso}
                aria-current={isToday ? "date" : undefined}
                onClick={() => setAnchorDate(cell.iso)}
                className={`relative mx-auto flex h-6 w-6 flex-col items-center justify-center rounded-full text-[11px] transition-colors ${
                  isSelected
                    ? "bg-[var(--accent-blue)] font-semibold text-white"
                    : isToday
                      ? "font-semibold text-[var(--accent-blue)] hover:bg-[var(--bg-hover)]"
                      : cell.inMonth
                        ? "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="leading-none">{cell.day}</span>
                {hasEvents && (
                  <span
                    className={`absolute bottom-0.5 h-1 w-1 rounded-full ${
                      isSelected ? "bg-white/90" : "bg-[var(--accent-blue)]"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Calendars List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <div className="mb-1.5 flex items-center justify-between px-1.5">
          <span className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
            {ES.calendar.leftPanel.title}
          </span>
        </div>

        <ul className="space-y-0.5">
          {calendars.map((cal) => {
            const accentCss = resolveCalendarColorCss(cal.color);
            const isMenuOpen = openMenuId === cal.id;
            const isLastCalendar = calendars.length <= 1;
            return (
              <li
                key={cal.id}
                className="group relative flex items-center gap-1 rounded-[5px] px-1.5 py-1 hover:bg-[var(--bg-hover)]"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <CustomCheckbox
                    color={accentCss}
                    checked={cal.visible}
                    aria-label={cal.name}
                    onChange={() => handleToggleVisibility(cal)}
                    className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded-[3px]"
                  />
                  <span className="truncate text-[12.5px] text-[var(--text-primary)]">
                    {cal.name}
                  </span>
                </label>

                <button
                  type="button"
                  aria-label={`${ES.calendar.leftPanel.calendarOptions}: ${cal.name}`}
                  aria-haspopup="menu"
                  aria-expanded={isMenuOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenuId(isMenuOpen ? null : cal.id);
                  }}
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-opacity hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] ${
                    isMenuOpen
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                  }`}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>

                {isMenuOpen && (
                  <div
                    role="menu"
                    onClick={(e) => e.stopPropagation()}
                    className="absolute top-full right-1 z-30 mt-1 w-[196px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[12px] shadow-xl"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuId(null);
                        setRenameTarget(cal);
                        setRenameDraft(cal.name);
                        setRenameError(null);
                      }}
                      className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Pencil className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>{ES.calendar.leftPanel.rename}</span>
                    </button>

                    <div className="my-1 border-t border-[var(--border-hairline)] pt-1.5 px-2 pb-1">
                      <span className="mb-1.5 block text-[11px] font-medium text-[var(--text-muted)]">
                        {ES.calendar.leftPanel.color}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {SEMANTIC_COLORS.map((color) => {
                          const active = cal.color === color;
                          return (
                            <button
                              key={color}
                              type="button"
                              aria-label={ES.settings.colors[color]}
                              aria-pressed={active}
                              onClick={() => {
                                void updateCalendar({ id: cal.id, color });
                              }}
                              style={{
                                backgroundColor: `var(--color-${color}-tag-bg)`,
                              }}
                              className={`flex h-4 w-4 items-center justify-center rounded-full border ${
                                active
                                  ? "border-[var(--text-primary)]"
                                  : "border-transparent hover:scale-110"
                              }`}
                            >
                              <span
                                style={{
                                  backgroundColor: `var(--color-${color}-text)`,
                                }}
                                className="h-2 w-2 rounded-full"
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExportIcs(cal)}
                      className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>{ES.calendar.leftPanel.exportIcs}</span>
                    </button>

                    <div className="my-1 border-t border-[var(--border-hairline)]" />

                    <button
                      type="button"
                      role="menuitem"
                      disabled={isLastCalendar}
                      title={
                        isLastCalendar
                          ? ES.calendar.leftPanel.cannotDeleteLast
                          : undefined
                      }
                      onClick={() => openDeleteModal(cal)}
                      className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[var(--color-red-text)] hover:bg-[var(--color-red-surface-bg)] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{ES.calendar.leftPanel.delete}</span>
                    </button>
                    {isLastCalendar && (
                      <p className="px-2 pt-0.5 pb-1 text-[10.5px] leading-snug text-[var(--text-muted)]">
                        {ES.calendar.leftPanel.cannotDeleteLast}
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <div className="mt-3 space-y-1 border-t border-[var(--border-hairline)] pt-2.5">
          <button
            type="button"
            onClick={() => {
              setIsCreateOpen(true);
              setCreateName("");
              setCreateColor("blue");
              setCreateDesc("");
              setCreateError(null);
            }}
            className="flex w-full items-center gap-2 rounded-[5px] px-1.5 py-1.5 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{ES.calendar.leftPanel.newCalendar}</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".ics,text/calendar"
            aria-label={ES.calendar.leftPanel.importIcs}
            onChange={(e) => void handleImportFileChange(e)}
            className="sr-only"
          />
          <button
            type="button"
            disabled={!defaultImportCalendarId}
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full items-center gap-2 rounded-[5px] px-1.5 py-1.5 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{ES.calendar.leftPanel.importIcs}</span>
          </button>
        </div>
      </div>

      {/* Create Calendar Modal */}
      {isCreateOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={ES.calendar.leftPanel.createTitle}
          onClick={() => setIsCreateOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleCreateSubmit(e)}
            className="w-full max-w-[360px] rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                {ES.calendar.leftPanel.createTitle}
              </h3>
              <button
                type="button"
                aria-label={ES.common.close}
                onClick={() => setIsCreateOpen(false)}
                className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={createName}
              onChange={(e) => {
                setCreateName(e.target.value);
                if (createError) setCreateError(null);
              }}
              placeholder={ES.calendar.leftPanel.namePlaceholder}
              className="mt-3 h-9 w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            />
            {createError && (
              <p className="mt-1 text-[11.5px] text-[var(--color-red-text)]">
                {createError}
              </p>
            )}
            <div className="mt-3">
              <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                {ES.calendar.leftPanel.color}
              </span>
              <div className="flex flex-wrap gap-2">
                {SEMANTIC_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={ES.settings.colors[color]}
                    aria-pressed={createColor === color}
                    onClick={() => setCreateColor(color)}
                    style={{ backgroundColor: `var(--color-${color}-tag-bg)` }}
                    className={`flex h-6 w-6 items-center justify-center rounded-full border ${
                      createColor === color
                        ? "border-[var(--text-primary)] scale-110"
                        : "border-transparent"
                    }`}
                  >
                    <span
                      style={{ backgroundColor: `var(--color-${color}-text)` }}
                      className="h-2.5 w-2.5 rounded-full"
                    />
                  </button>
                ))}
              </div>
            </div>
            <input
              type="text"
              value={createDesc}
              onChange={(e) => setCreateDesc(e.target.value)}
              placeholder={ES.calendar.leftPanel.descriptionPlaceholder}
              className="mt-3 h-8 w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="h-8 rounded-[6px] px-3 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                {ES.common.cancel}
              </button>
              <button
                type="submit"
                className="h-8 rounded-[6px] bg-[var(--accent-blue)] px-3 text-[12.5px] font-medium text-white"
              >
                {ES.common.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Calendar Modal */}
      {renameTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={ES.calendar.leftPanel.renameTitle}
          onClick={() => setRenameTarget(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleRenameSubmit(e)}
            className="w-full max-w-[340px] rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                {ES.calendar.leftPanel.renameTitle}
              </h3>
              <button
                type="button"
                aria-label={ES.common.close}
                onClick={() => setRenameTarget(null)}
                className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={renameDraft}
              onChange={(e) => {
                setRenameDraft(e.target.value);
                if (renameError) setRenameError(null);
              }}
              placeholder={ES.calendar.leftPanel.namePlaceholder}
              className="mt-3 h-9 w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            />
            {renameError && (
              <p className="mt-1 text-[11.5px] text-[var(--color-red-text)]">
                {renameError}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="h-8 rounded-[6px] px-3 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                {ES.common.cancel}
              </button>
              <button
                type="submit"
                className="h-8 rounded-[6px] bg-[var(--accent-blue)] px-3 text-[12.5px] font-medium text-white"
              >
                {ES.common.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Calendar Modal */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={ES.calendar.leftPanel.deleteModalTitle}
          onClick={() => setDeleteTarget(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                {ES.calendar.leftPanel.deleteModalTitle}
              </h3>
              <button
                type="button"
                aria-label={ES.common.close}
                onClick={() => setDeleteTarget(null)}
                className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">
              {deleteTarget.name}
            </p>

            <div className="mt-3 space-y-2 text-[12.5px]">
              <label className="flex cursor-pointer items-start gap-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5">
                <input
                  type="radio"
                  name="delete-calendar-mode"
                  checked={deleteMode === "moveTo"}
                  onChange={() => setDeleteMode("moveTo")}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <span className="block font-medium text-[var(--text-primary)]">
                    {ES.calendar.leftPanel.deleteMoveOption}
                  </span>
                  {deleteMode === "moveTo" && (
                    <select
                      aria-label={ES.calendar.leftPanel.deleteTargetLabel}
                      value={moveToCalendarId}
                      onChange={(e) => setMoveToCalendarId(e.target.value)}
                      className="h-7 w-full rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                    >
                      {otherCalendarsForDelete.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </label>

              <label className="flex cursor-pointer items-center gap-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5">
                <input
                  type="radio"
                  name="delete-calendar-mode"
                  checked={deleteMode === "trash"}
                  onChange={() => setDeleteMode("trash")}
                />
                <span className="font-medium text-[var(--text-primary)]">
                  {ES.calendar.leftPanel.deleteTrashOption}
                </span>
              </label>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-8 rounded-[6px] px-3 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                {ES.common.cancel}
              </button>
              <button
                type="button"
                disabled={deleteMode === "moveTo" && !moveToCalendarId}
                onClick={() => void handleConfirmDelete()}
                className="h-8 rounded-[6px] bg-[var(--color-red-text)] px-3 text-[12.5px] font-medium text-white disabled:opacity-50"
              >
                {ES.calendar.leftPanel.deleteConfirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
