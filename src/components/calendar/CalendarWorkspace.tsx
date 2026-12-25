import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import type {
  CalendarDef,
  CalendarOccurrence,
  RecurrenceScope,
  WeekStart,
} from "../../lib/types";
import {
  type CalendarKindFilter,
  type CalendarViewMode,
  filterCalendarOccurrences,
  type QuickCreateState,
  useCalendarStore,
} from "../../stores/calendarStore";
import { CalendarLeftPanel } from "./CalendarLeftPanel";
import { CalendarListView } from "./CalendarListView";
import { CalendarMonthView } from "./CalendarMonthView";
import { CalendarTasksPanel } from "./CalendarTasksPanel";
import { CalendarTimeGrid } from "./CalendarTimeGrid";
import { QuickCreatePopover } from "./QuickCreatePopover";
import { RecurrenceScopeModal } from "./RecurrenceScopeModal";

export interface PendingScopeAction {
  mode: "edit" | "delete";
  rruleChanged?: boolean;
  itemTitle?: string;
  onSelect: (scope: RecurrenceScope) => void;
  onCancel?: () => void;
}

export interface CalendarViewRenderContext {
  activeView: CalendarViewMode;
  anchorDate: string;
  rangeStart: string;
  rangeEnd: string;
  weekStartsOn: WeekStart;
  occurrences: CalendarOccurrence[];
  calendars: CalendarDef[];
  onRequestScopeAction: (action: PendingScopeAction) => void;
  onOpenQuickCreate: (
    initial?: Partial<Omit<QuickCreateState, "isOpen">>,
    anchorRect?: DOMRect | null
  ) => void;
}

export interface CalendarTasksPanelRenderContext {
  onRequestScopeAction: (action: PendingScopeAction) => void;
  onOpenQuickCreate: (
    initial?: Partial<Omit<QuickCreateState, "isOpen">>,
    anchorRect?: DOMRect | null
  ) => void;
}

export interface CalendarWorkspaceProps {
  onOpenSettings?: () => void;
  renderView?: (context: CalendarViewRenderContext) => ReactNode;
  renderTasksPanel?: (context: CalendarTasksPanelRenderContext) => ReactNode;
  pendingScopeAction?: PendingScopeAction | null;
  onClearPendingScopeAction?: () => void;
  shortcutsDisabled?: boolean;
}

function parseIsoDate(dateIso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateIso);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function toIsoDate(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getPeriodRange(
  view: CalendarViewMode,
  anchorDate: string,
  weekStartsOn: WeekStart,
  listExtraDays = 0
): { rangeStart: string; rangeEnd: string } {
  const dt = parseIsoDate(anchorDate);
  if (view === "day") {
    const iso = toIsoDate(dt);
    return { rangeStart: iso, rangeEnd: iso };
  }
  if (view === "week") {
    const jsDay = dt.getDay();
    const offset = weekStartsOn === "sunday" ? jsDay : (jsDay + 6) % 7;
    const start = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - offset);
    const end = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + 6
    );
    return { rangeStart: toIsoDate(start), rangeEnd: toIsoDate(end) };
  }
  if (view === "month") {
    const first = new Date(dt.getFullYear(), dt.getMonth(), 1);
    const jsDay = first.getDay();
    const offset = weekStartsOn === "sunday" ? jsDay : (jsDay + 6) % 7;
    const start = new Date(dt.getFullYear(), dt.getMonth(), 1 - offset);
    const end = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + 41
    );
    return { rangeStart: toIsoDate(start), rangeEnd: toIsoDate(end) };
  }
  // list: anchorDate through +29 days (+ any extra 30-day pages loaded)
  const end = new Date(
    dt.getFullYear(),
    dt.getMonth(),
    dt.getDate() + 29 + Math.max(0, listExtraDays)
  );
  return { rangeStart: toIsoDate(dt), rangeEnd: toIsoDate(end) };
}

export function formatPeriodTitle(
  view: CalendarViewMode,
  anchorDate: string,
  weekStartsOn: WeekStart
): string {
  const dt = parseIsoDate(anchorDate);
  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  if (view === "day") {
    return capitalize(
      new Intl.DateTimeFormat("es", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(dt)
    );
  }
  if (view === "week") {
    const { rangeStart, rangeEnd } = getPeriodRange(
      "week",
      anchorDate,
      weekStartsOn
    );
    const startDt = parseIsoDate(rangeStart);
    const endDt = parseIsoDate(rangeEnd);
    const sameMonth =
      startDt.getMonth() === endDt.getMonth() &&
      startDt.getFullYear() === endDt.getFullYear();
    if (sameMonth) {
      const monthYear = capitalize(
        new Intl.DateTimeFormat("es", {
          month: "long",
          year: "numeric",
        }).format(startDt)
      );
      return `${startDt.getDate()} – ${endDt.getDate()} ${monthYear}`;
    }
    const fmt = new Intl.DateTimeFormat("es", {
      day: "numeric",
      month: "short",
    });
    return `${fmt.format(startDt)} – ${fmt.format(endDt)} ${endDt.getFullYear()}`;
  }
  return capitalize(
    new Intl.DateTimeFormat("es", {
      month: "long",
      year: "numeric",
    }).format(dt)
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest('[contenteditable="true"], [contenteditable=""]')
  );
}

const VIEW_TABS: ReadonlyArray<{ mode: CalendarViewMode; label: string }> = [
  { mode: "day", label: ES.calendar.views.day },
  { mode: "week", label: ES.calendar.views.week },
  { mode: "month", label: ES.calendar.views.month },
  { mode: "list", label: ES.calendar.views.list },
];

export function CalendarWorkspace({
  onOpenSettings = () => {},
  renderView,
  renderTasksPanel,
  pendingScopeAction = null,
  onClearPendingScopeAction,
  shortcutsDisabled = false,
}: CalendarWorkspaceProps) {
  const config = useCalendarStore((s) => s.config);
  const calendars = useCalendarStore((s) => s.calendars);
  const occurrences = useCalendarStore((s) => s.occurrences);
  const overdueTasks = useCalendarStore((s) => s.overdueTasks);
  const activeView = useCalendarStore((s) => s.activeView);
  const anchorDate = useCalendarStore((s) => s.anchorDate);
  const listExtraDays = useCalendarStore((s) => s.listExtraDays);
  const query = useCalendarStore((s) => s.query);
  const kindFilter = useCalendarStore((s) => s.kindFilter);
  const hideCompleted = useCalendarStore((s) => s.hideCompleted);
  const quickCreate = useCalendarStore((s) => s.quickCreate);
  const vaultEpoch = useCalendarStore((s) => s.vaultEpoch);

  const setActiveView = useCalendarStore((s) => s.setActiveView);
  const navigateAnchor = useCalendarStore((s) => s.navigateAnchor);
  const goToToday = useCalendarStore((s) => s.goToToday);
  const loadMoreListDays = useCalendarStore((s) => s.loadMoreListDays);
  const setQuery = useCalendarStore((s) => s.setQuery);
  const setKindFilter = useCalendarStore((s) => s.setKindFilter);
  const setHideCompleted = useCalendarStore((s) => s.setHideCompleted);
  const openQuickCreate = useCalendarStore((s) => s.openQuickCreate);
  const closeQuickCreate = useCalendarStore((s) => s.closeQuickCreate);
  const loadCalendarWindow = useCalendarStore((s) => s.loadCalendarWindow);

  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
  const [tasksPanelOpen, setTasksPanelOpen] = useState(true);
  const [quickCreateAnchorRect, setQuickCreateAnchorRect] =
    useState<DOMRect | null>(null);
  const [internalScopeAction, setInternalScopeAction] =
    useState<PendingScopeAction | null>(null);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!filtersOpen) return;
    function dismiss(event: PointerEvent) {
      if (!filtersRef.current?.contains(event.target as Node)) setFiltersOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [filtersOpen]);

  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  const weekStartsOn: WeekStart = config?.weekStartsOn ?? "monday";

  const { rangeStart, rangeEnd } = useMemo(
    () => getPeriodRange(activeView, anchorDate, weekStartsOn, listExtraDays),
    [activeView, anchorDate, weekStartsOn, listExtraDays]
  );

  const periodTitle = useMemo(
    () => formatPeriodTitle(activeView, anchorDate, weekStartsOn),
    [activeView, anchorDate, weekStartsOn]
  );

  const filteredOccurrences = useMemo(
    () =>
      filterCalendarOccurrences(occurrences, calendars, {
        query,
        kindFilter,
        hideCompleted,
      }),
    [occurrences, calendars, query, kindFilter, hideCompleted]
  );

  const activeScopeAction = pendingScopeAction ?? internalScopeAction;

  const dismissScopeAction = useCallback(() => {
    if (pendingScopeAction) {
      pendingScopeAction.onCancel?.();
      onClearPendingScopeAction?.();
    } else if (internalScopeAction) {
      internalScopeAction.onCancel?.();
      setInternalScopeAction(null);
    }
  }, [pendingScopeAction, internalScopeAction, onClearPendingScopeAction]);

  const handleRequestScopeAction = useCallback((action: PendingScopeAction) => {
    setInternalScopeAction(action);
  }, []);

  const handleOpenQuickCreate = useCallback(
    (
      initial?: Partial<Omit<QuickCreateState, "isOpen">>,
      anchorRect?: DOMRect | null
    ) => {
      setQuickCreateAnchorRect(anchorRect ?? null);
      openQuickCreate(initial);
    },
    [openQuickCreate]
  );

  // Load calendars, occurrences, and side tasks whenever window or vault changes.
  useEffect(() => {
    void loadCalendarWindow(rangeStart, rangeEnd);
  }, [rangeStart, rangeEnd, vaultEpoch, loadCalendarWindow]);

  // Workspace keyboard shortcuts
  useEffect(() => {
    if (shortcutsDisabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (activeScopeAction) {
          event.preventDefault();
          dismissScopeAction();
          return;
        }
        if (quickCreate.isOpen) {
          event.preventDefault();
          closeQuickCreate();
          return;
        }
        setFiltersOpen(false);
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (activeScopeAction || quickCreate.isOpen) return;
      if (
        isEditableTarget(event.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }

      const lower = event.key.toLowerCase();
      if (lower === "d") {
        event.preventDefault();
        setActiveView("day");
        return;
      }
      if (lower === "w") {
        event.preventDefault();
        setActiveView("week");
        return;
      }
      if (lower === "m") {
        event.preventDefault();
        setActiveView("month");
        return;
      }
      if (lower === "a") {
        event.preventDefault();
        setActiveView("list");
        return;
      }
      if (lower === "t") {
        event.preventDefault();
        goToToday();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        navigateAnchor(-1);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        navigateAnchor(1);
        return;
      }
      if (lower === "c") {
        event.preventDefault();
        handleOpenQuickCreate(
          { defaultKind: "vevent", date: anchorDate },
          newButtonRef.current?.getBoundingClientRect() ?? null
        );
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    shortcutsDisabled,
    activeScopeAction,
    quickCreate.isOpen,
    dismissScopeAction,
    closeQuickCreate,
    setActiveView,
    goToToday,
    navigateAnchor,
    handleOpenQuickCreate,
    anchorDate,
  ]);

  const hasActiveFilters =
    query.trim().length > 0 || kindFilter !== "all" || hideCompleted;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top Toolbar (48px) */}
      <header className="flex h-[48px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            aria-label={ES.calendar.toggleLeftPanel}
            aria-pressed={leftPanelOpen}
            onClick={() => setLeftPanelOpen((prev) => !prev)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelLeft className="h-4 w-4" strokeWidth={1.75} />
          </button>

          <div className="ml-1 flex items-center rounded-[6px] border border-[var(--border-hairline)]">
            <button
              type="button"
              aria-label={ES.calendar.previousPeriod}
              onClick={() => navigateAnchor(-1)}
              className="flex h-7 w-7 items-center justify-center rounded-l-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={goToToday}
              className="h-7 border-x border-[var(--border-hairline)] px-2.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {ES.calendar.today}
            </button>
            <button
              type="button"
              aria-label={ES.calendar.nextPeriod}
              onClick={() => navigateAnchor(1)}
              className="flex h-7 w-7 items-center justify-center rounded-r-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>

          <h1 className="ml-2 truncate text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
            {periodTitle}
          </h1>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Segmented view selector */}
          <div
            role="group"
            aria-label={ES.calendar.title}
            className="inline-flex rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5"
          >
            {VIEW_TABS.map((tab) => {
              const active = activeView === tab.mode;
              return (
                <button
                  key={tab.mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setActiveView(tab.mode)}
                  className={`h-6 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div ref={filtersRef} className="relative">
            <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)} className="flex h-7 items-center gap-1 rounded-[5px] px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
              <SlidersHorizontal size={14} />{ES.calendar.filterButton}
              {hasActiveFilters && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-blue)]" />}
            </button>
            {filtersOpen && <div className="absolute right-0 top-full z-40 mt-1.5 grid w-56 grid-cols-[1fr_auto_auto] gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 shadow-lg">

            <div className="relative col-span-full flex items-center">
              <Search
                className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-[var(--text-muted)]"
                strokeWidth={1.75}
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={ES.calendar.searchPlaceholder}
                className="h-7 w-full rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pr-2 pl-7 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]"
              />
            </div>

            <select
              aria-label={ES.calendar.filtersLabel}
              value={kindFilter}
              onChange={(e) =>
                setKindFilter(e.target.value as CalendarKindFilter)
              }
              className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            >
              <option value="all">{ES.calendar.kindFilter.all}</option>
              <option value="vevent">{ES.calendar.kindFilter.vevent}</option>
              <option value="vtodo">{ES.calendar.kindFilter.vtodo}</option>
            </select>

            <button
              type="button"
              aria-pressed={hideCompleted}
              title={
                hideCompleted
                  ? ES.calendar.showCompleted
                  : ES.calendar.hideCompleted
              }
              onClick={() => setHideCompleted(!hideCompleted)}
              className={`flex h-7 w-7 items-center justify-center rounded-[5px] border transition-colors ${
                hideCompleted
                  ? "border-[var(--accent-blue)] bg-[var(--bg-subtle)] text-[var(--accent-blue)]"
                  : "border-[var(--border-hairline)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                aria-label={ES.calendar.clearFilters}
                title={ES.calendar.clearFilters}
                onClick={() => {
                  setQuery("");
                  setKindFilter("all");
                  setHideCompleted(false);
                }}
                className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            </div>}
          </div>
          <button type="button" title={ES.calendar.leftPanel.preferences} aria-label={ES.calendar.leftPanel.preferences} onClick={onOpenSettings} className="grid h-7 w-7 place-items-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
            <Settings size={16} strokeWidth={1.75} />
          </button>

          <button
            ref={newButtonRef}
            type="button"
            onClick={() =>
              handleOpenQuickCreate(
                { defaultKind: "vevent", date: anchorDate },
                newButtonRef.current?.getBoundingClientRect() ?? null
              )
            }
            className="flex h-7 items-center gap-1 rounded-[6px] bg-[var(--accent-blue)] px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-95"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
            <span>{ES.calendar.newItem}</span>
          </button>

          <button
            type="button"
            aria-label={ES.calendar.toggleTasksPanel}
            aria-pressed={tasksPanelOpen}
            onClick={() => setTasksPanelOpen((prev) => !prev)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelRight className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </header>

      {/* Main 3-panel body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {leftPanelOpen && (
          <CalendarLeftPanel
            escapeDisabled={
              shortcutsDisabled ||
              quickCreate.isOpen ||
              Boolean(activeScopeAction)
            }
          />
        )}

        <section
          aria-label={ES.calendar.views[activeView]}
          className="min-w-0 flex-1 overflow-auto bg-[var(--bg-canvas)]"
        >
          {renderView ? (
            renderView({
              activeView,
              anchorDate,
              rangeStart,
              rangeEnd,
              weekStartsOn,
              occurrences: filteredOccurrences,
              calendars,
              onRequestScopeAction: handleRequestScopeAction,
              onOpenQuickCreate: handleOpenQuickCreate,
            })
          ) : activeView === "day" || activeView === "week" ? (
            <CalendarTimeGrid
              mode={activeView}
              anchorDate={anchorDate}
              weekStartsOn={weekStartsOn}
              occurrences={filteredOccurrences}
              calendars={calendars}
              onRequestScopeAction={handleRequestScopeAction}
              onOpenQuickCreate={handleOpenQuickCreate}
            />
          ) : activeView === "month" ? (
            <CalendarMonthView
              anchorDate={anchorDate}
              weekStartsOn={weekStartsOn}
              occurrences={filteredOccurrences}
              calendars={calendars}
              onRequestScopeAction={handleRequestScopeAction}
              onOpenQuickCreate={handleOpenQuickCreate}
              escapeDisabled={
                shortcutsDisabled ||
                quickCreate.isOpen ||
                Boolean(activeScopeAction)
              }
            />
          ) : (
            <CalendarListView
              anchorDate={anchorDate}
              rangeStart={rangeStart}
              rangeEnd={rangeEnd}
              occurrences={filteredOccurrences}
              calendars={calendars}
              overdueTasks={overdueTasks}
              onLoadMoreDays={loadMoreListDays}
            />
          )}
        </section>

        {tasksPanelOpen && (
          <aside
            aria-label={ES.calendar.tasksPanel.title}
            className="flex h-full w-[260px] shrink-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-sidebar)]"
          >
            {renderTasksPanel ? (
              renderTasksPanel({
                onRequestScopeAction: handleRequestScopeAction,
                onOpenQuickCreate: handleOpenQuickCreate,
              })
            ) : (
              <CalendarTasksPanel
                onRequestScopeAction={handleRequestScopeAction}
              />
            )}
          </aside>
        )}
      </div>

      {/* QuickCreatePopover */}
      <QuickCreatePopover
        isOpen={quickCreate.isOpen}
        onClose={() => {
          setQuickCreateAnchorRect(null);
          closeQuickCreate();
        }}
        initialKind={quickCreate.defaultKind}
        initialDate={quickCreate.date ?? anchorDate}
        initialStartTime={quickCreate.startTime}
        initialEndTime={quickCreate.endTime}
        initialAllDay={quickCreate.allDay}
        initialRelatedToUid={quickCreate.relatedToUid}
        initialSourceNoteId={quickCreate.sourceNoteId}
        anchorRect={quickCreateAnchorRect}
        escapeDisabled={shortcutsDisabled || Boolean(activeScopeAction)}
      />

      {/* RecurrenceScopeModal */}
      <RecurrenceScopeModal
        isOpen={Boolean(activeScopeAction)}
        mode={activeScopeAction?.mode ?? "edit"}
        rruleChanged={activeScopeAction?.rruleChanged}
        itemTitle={activeScopeAction?.itemTitle}
        escapeDisabled={shortcutsDisabled}
        onSelect={(scope) => {
          const action = activeScopeAction;
          if (pendingScopeAction) {
            onClearPendingScopeAction?.();
          } else {
            setInternalScopeAction(null);
          }
          action?.onSelect(scope);
        }}
        onCancel={dismissScopeAction}
      />
    </div>
  );
}
