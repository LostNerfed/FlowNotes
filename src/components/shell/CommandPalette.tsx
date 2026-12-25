import {
  Calendar as CalendarIcon,
  CheckSquare,
  FilePlus,
  FileText,
  Search,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { folderBreadcrumb, formatErrorMessage } from "../../lib/format";
import { api } from "../../lib/ipc";
import type { CalendarSearchHit, NoteMeta, SearchHit } from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { formatCompactDate, resolveCalendarColors } from "../calendar/layoutUtils";

export interface CommandPaletteNoteTarget {
  id: string;
  relPath: string;
  title: string;
  icon: string | null;
}

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  recents?: NoteMeta[];
  onOpenNote?: (
    target: CommandPaletteNoteTarget,
    options?: { newTab?: boolean }
  ) => void;
  onOpenCalendarItem?: (
    hit: CalendarSearchHit,
    options?: { newTab?: boolean }
  ) => void;
  onCreatePage?: (
    title: string,
    options?: { newTab?: boolean }
  ) => Promise<void> | void;
}

const SEARCH_DEBOUNCE_MS = 80;
const SEARCH_LIMIT = 20;
const CALENDAR_SEARCH_LIMIT = 10;

export function CommandPalette({
  isOpen,
  onClose,
  recents: recentsProp,
  onOpenNote,
  onOpenCalendarItem,
  onCreatePage,
}: CommandPaletteProps) {
  const storeRecents = useWorkspaceStore((s) => s.recents);
  const calendars = useCalendarStore((s) => s.calendars);
  const recents = recentsProp ?? storeRecents;

  const calendarById = useMemo(
    () => new Map(calendars.map((c) => [c.id, c])),
    [calendars]
  );

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchHit[]>([]);
  const [calendarResults, setCalendarResults] = useState<CalendarSearchHit[]>([]);
  const [committedQuery, setCommittedQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isCreatingRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setResults([]);
    setCalendarResults([]);
    setCommittedQuery("");
    setIsSearching(false);
    setIsCreating(false);
    isCreatingRef.current = false;
    setSearchError(null);
    setSelectedIndex(0);
    window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  }, [isOpen]);

  const trimmedQuery = query.trim();

  useEffect(() => {
    if (!isOpen || trimmedQuery.length === 0) {
      setResults([]);
      setCalendarResults([]);
      setCommittedQuery("");
      setIsSearching(false);
      setSearchError(null);
      return;
    }

    let cancelled = false;
    setResults([]);
    setCalendarResults([]);
    setCommittedQuery("");
    setIsSearching(true);
    setSearchError(null);

    const timer = window.setTimeout(() => {
      Promise.allSettled([
        api.searchVault(trimmedQuery, SEARCH_LIMIT),
        api.searchCalendarItems(trimmedQuery, CALENDAR_SEARCH_LIMIT),
      ]).then(([vaultOutcome, calOutcome]) => {
        if (cancelled) return;
        const vaultFailed = vaultOutcome.status === "rejected";
        const calFailed = calOutcome.status === "rejected";
        if (vaultFailed && calFailed) {
          setResults([]);
          setCalendarResults([]);
          setCommittedQuery("");
          setSearchError(formatErrorMessage(vaultOutcome.reason));
          setIsSearching(false);
          return;
        }
        setResults(vaultOutcome.status === "fulfilled" ? vaultOutcome.value : []);
        setCalendarResults(
          calOutcome.status === "fulfilled" ? calOutcome.value : []
        );
        setCommittedQuery(trimmedQuery);
        setSelectedIndex(0);
        setIsSearching(false);
      });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, trimmedQuery]);

  const hasFreshResults =
    trimmedQuery.length > 0 &&
    committedQuery === trimmedQuery &&
    !isSearching &&
    !searchError;

  const displayHits: SearchHit[] = useMemo(() => {
    if (trimmedQuery.length === 0) {
      return recents.slice(0, SEARCH_LIMIT).map((note) => ({
        noteId: note.id,
        relPath: note.relPath,
        title: note.title,
        icon: note.icon,
        excerpt: "",
      }));
    }
    return hasFreshResults ? results : [];
  }, [trimmedQuery, recents, hasFreshResults, results]);

  const displayCalendarHits: CalendarSearchHit[] = useMemo(
    () => (hasFreshResults ? calendarResults : []),
    [hasFreshResults, calendarResults]
  );

  const hasExactTitleMatch = useMemo(() => {
    if (!hasFreshResults) return false;
    const normalized = trimmedQuery.toLowerCase();
    return displayHits.some(
      (hit) => hit.title.trim().toLowerCase() === normalized
    );
  }, [hasFreshResults, displayHits, trimmedQuery]);

  const showCreateOption = hasFreshResults && !hasExactTitleMatch;
  const calendarOffset = displayHits.length;
  const createIndex = displayHits.length + displayCalendarHits.length;
  const totalOptions =
    displayHits.length +
    displayCalendarHits.length +
    (showCreateOption ? 1 : 0);
  const activeIndex =
    totalOptions === 0 ? -1 : Math.min(selectedIndex, totalOptions - 1);

  if (!isOpen) {
    return null;
  }

  const openHit = (hit: SearchHit, newTab: boolean) => {
    const target: CommandPaletteNoteTarget = {
      id: hit.noteId,
      relPath: hit.relPath,
      title: hit.title || ES.editor.untitled,
      icon: hit.icon,
    };

    if (onOpenNote) {
      onOpenNote(target, { newTab });
    } else {
      const prevTabId = useTabsStore.getState().activeTabId;
      const nextTabId = useTabsStore.getState().openTab({
        kind: "note",
        noteId: target.id,
        relPath: target.relPath,
        title: target.title,
        icon: target.icon,
        inNewTab: newTab,
      });
      if (
        prevTabId === nextTabId &&
        useWorkspaceStore.getState().activeNote?.meta.id !== target.id
      ) {
        void useWorkspaceStore.getState().openNote(target.id);
      }
    }
    onClose();
  };

  const openCalendarHit = (hit: CalendarSearchHit, newTab: boolean) => {
    if (onOpenCalendarItem) {
      onOpenCalendarItem(hit, { newTab });
    } else {
      if (newTab) {
        useTabsStore.getState().openTab({
          kind: "agenda",
          title: ES.tabs.calendarTitle,
          closable: true,
        });
      }
      useTabsStore.getState().openCalendarSidePeek(hit.uid, {
        title: hit.summary,
      });
    }
    onClose();
  };

  const triggerCreatePage = async (newTab: boolean) => {
    if (!trimmedQuery || isCreatingRef.current) return;
    isCreatingRef.current = true;
    setIsCreating(true);
    try {
      if (onCreatePage) {
        await onCreatePage(trimmedQuery, { newTab });
      } else {
        const created = await useWorkspaceStore
          .getState()
          .createNote("", trimmedQuery);
        if (created) {
          useTabsStore.getState().openTab({
            kind: "note",
            noteId: created.meta.id,
            relPath: created.meta.relPath,
            title: created.meta.title,
            icon: created.meta.icon,
            inNewTab: newTab,
          });
        }
      }
      onClose();
    } finally {
      isCreatingRef.current = false;
      setIsCreating(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (totalOptions > 0) {
        setSelectedIndex((prev) => (prev + 1) % totalOptions);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (totalOptions > 0) {
        setSelectedIndex((prev) => (prev - 1 + totalOptions) % totalOptions);
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const newTab = event.metaKey || event.ctrlKey;
      if (activeIndex >= 0 && activeIndex < displayHits.length) {
        openHit(displayHits[activeIndex], newTab);
      } else if (
        activeIndex >= calendarOffset &&
        activeIndex < calendarOffset + displayCalendarHits.length
      ) {
        openCalendarHit(displayCalendarHits[activeIndex - calendarOffset], newTab);
      } else if (showCreateOption && activeIndex === createIndex) {
        void triggerCreatePage(newTab);
      }
    }
  };

  const createLabel = `${ES.search.createPagePrefix} '${trimmedQuery}'`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ES.search.dialogLabel}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-[12vh]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[580px] overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl"
      >
        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-3.5 py-2.5">
          <Search
            className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
            strokeWidth={1.75}
          />
          <input
            ref={inputRef}
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={ES.search.placeholder}
            aria-label={ES.search.placeholder}
            className="h-7 min-w-0 flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <span className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
            {ES.search.shortcutHint}
          </span>
          <button
            type="button"
            aria-label={ES.common.close}
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>

        {/* Results List */}
        <div className="max-h-[360px] overflow-y-auto p-2">
          <div className="px-2 py-1 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
            {trimmedQuery.length === 0
              ? ES.search.recentsHeader
              : ES.search.resultsHeader}
          </div>

          {searchError && (
            <p className="px-2 py-2 text-[12.5px] text-[var(--color-red-text)]">
              {searchError}
            </p>
          )}

          {isSearching && displayHits.length === 0 && (
            <p className="px-2 py-3 text-[13px] text-[var(--text-muted)]">
              {ES.search.searching}
            </p>
          )}

          {!isSearching &&
            displayHits.length === 0 &&
            displayCalendarHits.length === 0 &&
            !showCreateOption &&
            !searchError && (
              <p className="px-2 py-4 text-center text-[13px] text-[var(--text-secondary)]">
                {ES.search.empty}
              </p>
            )}

          <div role="listbox" aria-label={ES.search.resultsHeader} className="space-y-0.5">
            {displayHits.map((hit, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={hit.noteId}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={(e) => openHit(hit, e.metaKey || e.ctrlKey)}
                  className={`flex w-full items-start gap-2.5 rounded-[6px] px-2.5 py-2 text-left transition-colors ${
                    isSelected
                      ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center text-[var(--text-secondary)]">
                    {hit.icon ? (
                      <span className="text-sm leading-none">{hit.icon}</span>
                    ) : (
                      <FileText className="h-4 w-4" strokeWidth={1.75} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                        {hit.title || ES.editor.untitled}
                      </span>
                      <span className="shrink-0 truncate text-[11.5px] text-[var(--text-muted)]">
                        {folderBreadcrumb(hit.relPath)}
                      </span>
                    </div>
                    {hit.excerpt && (
                      <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                        {hit.excerpt}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}

            {displayCalendarHits.length > 0 && (
              <div className="pt-2">
                <div className="px-2 py-1 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                  {ES.calendar.search.sectionHeader}
                </div>
                {displayCalendarHits.map((hit, calIdx) => {
                  const optionIdx = calendarOffset + calIdx;
                  const isSelected = optionIdx === activeIndex;
                  const cal = calendarById.get(hit.calendarId);
                  const colors = resolveCalendarColors(hit.colorOverride, cal);
                  const dateLabel = formatCompactDate(hit.dtstart || hit.due);
                  return (
                    <button
                      key={hit.uid}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setSelectedIndex(optionIdx)}
                      onClick={(e) =>
                        openCalendarHit(hit, e.metaKey || e.ctrlKey)
                      }
                      className={`flex w-full items-start gap-2.5 rounded-[6px] px-2.5 py-2 text-left transition-colors ${
                        isSelected
                          ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                          : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <span
                        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center"
                        style={{ color: colors.accent }}
                      >
                        {hit.kind === "vtodo" ? (
                          <CheckSquare className="h-4 w-4" strokeWidth={1.75} />
                        ) : (
                          <CalendarIcon className="h-4 w-4" strokeWidth={1.75} />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                              {hit.summary || ES.editor.untitled}
                            </span>
                            <span className="shrink-0 rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                              {hit.kind === "vtodo"
                                ? ES.calendar.search.taskBadge
                                : ES.calendar.search.eventBadge}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                            {dateLabel && <span>{dateLabel}</span>}
                            {cal && <span>{cal.name}</span>}
                          </span>
                        </div>
                        {hit.excerpt && (
                          <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                            {hit.excerpt}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {showCreateOption && (
              <button
                type="button"
                role="option"
                disabled={isCreating}
                aria-selected={activeIndex === createIndex}
                onMouseEnter={() => setSelectedIndex(createIndex)}
                onClick={(e) =>
                  void triggerCreatePage(e.metaKey || e.ctrlKey)
                }
                className={`flex w-full items-center gap-2.5 rounded-[6px] px-2.5 py-2 text-left transition-colors disabled:opacity-50 ${
                  activeIndex === createIndex
                    ? "bg-[var(--bg-hover)] text-[var(--accent-blue)]"
                    : "text-[var(--accent-blue)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FilePlus className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate text-[13.5px] font-medium">
                  {createLabel}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Footer hints */}
        <div className="flex flex-wrap items-center gap-4 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
          <span>{ES.search.hintNavigate}</span>
          <span>{ES.search.hintOpen}</span>
          <span>{ES.search.hintNewTab}</span>
          <span>{ES.search.hintClose}</span>
        </div>
      </div>
    </div>
  );
}
