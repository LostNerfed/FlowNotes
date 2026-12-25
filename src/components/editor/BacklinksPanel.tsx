import {
  Calendar as CalendarIcon,
  CheckSquare,
  ChevronRight,
  FileText,
  Repeat,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type { BacklinkHit, CalendarItemSummary } from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  formatCompactDate,
  resolveCalendarColors,
} from "../calendar/layoutUtils";
import { openNoteInTab } from "./WikiLinkNode";

export interface BacklinksPanelProps {
  noteId: string;
  updatedAt?: string;
}

export function BacklinksPanel({ noteId, updatedAt }: BacklinksPanelProps) {
  const tree = useWorkspaceStore((s) => s.tree);
  const calendars = useCalendarStore((s) => s.calendars);
  const [isOpen, setIsOpen] = useState(true);
  const [isCalendarOpen, setIsCalendarOpen] = useState(true);
  const [backlinks, setBacklinks] = useState<BacklinkHit[]>([]);
  const [calendarItems, setCalendarItems] = useState<CalendarItemSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const reqSeqRef = useRef(0);
  const calendarReqSeqRef = useRef(0);

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    let cancelled = false;

    if (!noteId || typeof api.getBacklinks !== "function") {
      setBacklinks([]);
      setIsLoading(false);
      setHasError(false);
      return;
    }

    setIsLoading(true);
    setHasError(false);

    api
      .getBacklinks(noteId)
      .then((hits) => {
        if (cancelled || seq !== reqSeqRef.current) return;
        setBacklinks(hits);
        setIsLoading(false);
      })
      .catch(() => {
        if (cancelled || seq !== reqSeqRef.current) return;
        setBacklinks([]);
        setHasError(true);
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [noteId, updatedAt, tree]);

  useEffect(() => {
    let cancelled = false;

    const loadCalendarLinks = () => {
      const seq = ++calendarReqSeqRef.current;
      if (!noteId || typeof api.getNoteCalendarItems !== "function") {
        setCalendarItems([]);
        return;
      }

      api
        .getNoteCalendarItems(noteId)
        .then((links) => {
          if (cancelled || seq !== calendarReqSeqRef.current) return;
          const mergedMap = new Map<string, CalendarItemSummary>();
          for (const item of [...links.events, ...links.tasks, ...links.linked]) {
            if (!mergedMap.has(item.uid)) {
              mergedMap.set(item.uid, item);
            }
          }
          const merged = [...mergedMap.values()];
          if (merged.length > 0) {
            useCalendarStore.getState().primeItemsCache(merged);
          }
          setCalendarItems(merged);
        })
        .catch(() => {
          if (cancelled || seq !== calendarReqSeqRef.current) return;
          setCalendarItems([]);
        });
    };

    loadCalendarLinks();

    let unlisten: (() => void) | undefined;
    if (typeof api.onCalendarChanged === "function") {
      api
        .onCalendarChanged(() => {
          if (!cancelled) {
            loadCalendarLinks();
          }
        })
        .then((fn) => {
          if (cancelled) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {
          // Running outside Tauri runtime
        });
    }

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [noteId, updatedAt, tree]);

  const calendarById = useMemo(
    () => new Map(calendars.map((c) => [c.id, c])),
    [calendars]
  );

  return (
    <section
      aria-label={ES.editor.backlinks}
      className="mt-10 border-t border-[var(--border-hairline)] pt-4"
    >
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex w-full items-center gap-2 rounded-[6px] px-1 py-1 text-left text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        <ChevronRight
          className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
            isOpen ? "rotate-90" : ""
          }`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span>{ES.editor.backlinks}</span>
        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
          {backlinks.length}
        </span>
      </button>

      {isOpen && (
        <div className="mt-2 space-y-1.5 pl-1">
          {isLoading && backlinks.length === 0 ? (
            <p className="px-2 py-1.5 text-[12.5px] text-[var(--text-muted)]">
              {ES.editor.backlinksLoading}
            </p>
          ) : hasError ? (
            <p className="px-2 py-1.5 text-[12.5px] text-[var(--color-red-text)]">
              {ES.editor.backlinksError}
            </p>
          ) : backlinks.length === 0 ? (
            <p className="px-2 py-1.5 text-[12.5px] text-[var(--text-muted)]">
              {ES.editor.noBacklinks}
            </p>
          ) : (
            backlinks.map((hit) => {
              const title = hit.sourceTitle || ES.editor.untitled;
              return (
                <button
                  key={hit.sourceNoteId}
                  type="button"
                  aria-label={`${ES.editor.backlinksOpenPrefix}: ${title}`}
                  onClick={(e) =>
                    openNoteInTab(
                      {
                        id: hit.sourceNoteId,
                        relPath: hit.sourceRelPath,
                        title,
                      },
                      e.metaKey || e.ctrlKey
                    )
                  }
                  className="block w-full rounded-[6px] border border-transparent px-2.5 py-2 text-left transition-colors hover:border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
                      <FileText
                        className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span className="truncate">{title}</span>
                    </span>
                    <span className="shrink-0 truncate text-[11px] text-[var(--text-muted)]">
                      {hit.sourceRelPath}
                    </span>
                  </div>
                  {hit.excerpt && (
                    <p className="mt-1 line-clamp-2 text-[12px] text-[var(--text-secondary)]">
                      {hit.excerpt}
                    </p>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}

      {/* Linked calendar events & tasks subsection */}
      <div className="mt-4 border-t border-[var(--border-hairline)]/60 pt-3">
        <button
          type="button"
          aria-expanded={isCalendarOpen}
          onClick={() => setIsCalendarOpen((prev) => !prev)}
          className="flex w-full items-center gap-2 rounded-[6px] px-1 py-1 text-left text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ChevronRight
            className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
              isCalendarOpen ? "rotate-90" : ""
            }`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{ES.editor.backlinksCalendarTitle}</span>
          <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
            {calendarItems.length}
          </span>
        </button>

        {isCalendarOpen && (
          <div className="mt-1.5 space-y-1 pl-1">
            {calendarItems.length === 0 ? (
              <p className="px-2 py-1 text-[12px] text-[var(--text-muted)]">
                {ES.editor.backlinksCalendarEmpty}
              </p>
            ) : (
              calendarItems.map((item) => {
                const colors = resolveCalendarColors(
                  item.colorOverride,
                  calendarById.get(item.calendarId)
                );
                const label =
                  item.summary ||
                  (item.kind === "vevent"
                    ? ES.sidePeek.calendar.eventTitle
                    : ES.sidePeek.calendar.taskTitle);
                const dateLabel = formatCompactDate(item.due ?? item.dtstart);
                const Icon = item.kind === "vevent" ? CalendarIcon : CheckSquare;

                return (
                  <button
                    key={item.uid}
                    type="button"
                    onClick={() =>
                      useTabsStore.getState().openCalendarSidePeek(item.uid, {
                        title: label,
                      })
                    }
                    className="flex w-full items-center justify-between gap-2 rounded-[6px] border border-transparent px-2.5 py-1.5 text-left transition-colors hover:border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-[var(--text-primary)]">
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: colors.accent }}
                      />
                      <Icon
                        className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span className="truncate">{label}</span>
                      {item.isRecurring && (
                        <Repeat
                          className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      )}
                    </span>
                    {dateLabel && (
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                        {dateLabel}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>
    </section>
  );
}
