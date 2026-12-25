import { Node, mergeAttributes } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import {
  AlertCircle,
  Calendar as CalendarIcon,
  Repeat,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  createElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type { CalendarSearchHit } from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useAnchoredPopoverPosition } from "../../lib/anchoredPopover";
import {
  addDaysIso,
  formatCompactDate,
  getLocalTodayIso,
  resolveCalendarColors,
} from "../calendar/layoutUtils";

export interface CalendarEventEmbedOptions {
  onOpenTrash?: () => void;
}

function getSystemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function CalendarEventEmbedView({
  node,
  deleteNode,
  extension,
}: ReactNodeViewProps) {
  const uid = typeof node.attrs.uid === "string" ? node.attrs.uid.trim() : "";
  const item = useCalendarStore((s) =>
    uid ? s.itemsByUidCache[uid] : undefined
  );
  const calendars = useCalendarStore((s) => s.calendars);
  const itemsByUidCache = useCalendarStore((s) => s.itemsByUidCache);

  const lastRequestedUidRef = useRef<string | null>(null);
  const [lookupState, setLookupState] = useState<{
    uid: string;
    status: "loading" | "missing";
  } | null>(null);

  useEffect(() => {
    if (!uid || item) {
      lastRequestedUidRef.current = null;
      setLookupState((prev) => (prev === null ? prev : null));
      return;
    }
    if (lastRequestedUidRef.current === uid) {
      return;
    }
    if (typeof api.getCalendarItem !== "function") {
      lastRequestedUidRef.current = uid;
      setLookupState({ uid, status: "missing" });
      return;
    }

    lastRequestedUidRef.current = uid;
    let cancelled = false;
    setLookupState({ uid, status: "loading" });

    api
      .getCalendarItem(uid)
      .then((detail) => {
        if (cancelled) return;
        useCalendarStore
          .getState()
          .primeItemsCache([detail, ...detail.childTasks]);
        setLookupState(null);
      })
      .catch(() => {
        if (cancelled) return;
        setLookupState({ uid, status: "missing" });
      });

    return () => {
      cancelled = true;
      if (lastRequestedUidRef.current === uid) {
        lastRequestedUidRef.current = null;
      }
    };
  }, [uid, item]);

  const calendar = useMemo(
    () =>
      item ? calendars.find((cal) => cal.id === item.calendarId) : undefined,
    [calendars, item]
  );

  const childTaskCount = useMemo(() => {
    if (!item) return 0;
    if (typeof item.childTaskCount === "number") {
      return item.childTaskCount;
    }
    let count = 0;
    for (const candidate of Object.values(itemsByUidCache)) {
      if (candidate.kind === "vtodo" && candidate.relatedToUid === item.uid) {
        count += 1;
      }
    }
    return count;
  }, [item, itemsByUidCache]);

  const opts = extension.options as CalendarEventEmbedOptions;

  const isMissing =
    !uid ||
    (!item &&
      (typeof api.getCalendarItem !== "function" ||
        (lookupState?.uid === uid && lookupState.status === "missing")));

  if (isMissing) {
    return createElement(
      NodeViewWrapper,
      {
        as: "div",
        "data-type": "calendar-event-embed",
        "data-event-uid": uid,
        "data-missing": "true",
        contentEditable: false,
        className: "my-2 select-none",
      },
      createElement(
        "div",
        {
          "data-stop-pm-event": "true",
          className:
            "flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2 text-[12.5px] text-[var(--text-secondary)]",
        },
        createElement(
          "span",
          { className: "flex items-center gap-2" },
          createElement(AlertCircle, {
            className: "h-4 w-4 shrink-0 text-[var(--text-muted)]",
            strokeWidth: 1.75,
            "aria-hidden": "true",
          }),
          createElement("span", null, ES.calendar.editor.embedNotFound)
        ),
        createElement(
          "span",
          { className: "flex items-center gap-1.5" },
          createElement(
            "button",
            {
              type: "button",
              "data-stop-pm-event": "true",
              onClick: (e: MouseEvent<HTMLButtonElement>) => {
                e.preventDefault();
                e.stopPropagation();
                opts.onOpenTrash?.();
              },
              className:
                "inline-flex h-6 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
            },
            createElement(Trash2, {
              className: "h-3 w-3",
              strokeWidth: 1.75,
              "aria-hidden": "true",
            }),
            ES.calendar.editor.embedOpenTrash
          ),
          createElement(
            "button",
            {
              type: "button",
              "data-stop-pm-event": "true",
              onClick: (e: MouseEvent<HTMLButtonElement>) => {
                e.preventDefault();
                e.stopPropagation();
                deleteNode();
              },
              className:
                "inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-medium text-[var(--color-red-text)] transition-colors hover:bg-[var(--color-red-surface-bg)]",
            },
            ES.calendar.editor.embedRemove
          )
        )
      )
    );
  }

  if (!item) {
    return createElement(
      NodeViewWrapper,
      {
        as: "div",
        "data-type": "calendar-event-embed",
        "data-event-uid": uid,
        contentEditable: false,
        className: "my-2 select-none",
      },
      createElement(
        "div",
        {
          className:
            "rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-[12.5px] text-[var(--text-muted)]",
        },
        ES.sidePeek.calendar.loadingItem
      )
    );
  }

  const colors = resolveCalendarColors(item.colorOverride, calendar);
  const title = item.summary || ES.sidePeek.calendar.eventTitle;
  const startLabel = formatCompactDate(item.dtstart ?? item.due);
  const dateLabel = item.allDay
    ? `${startLabel} · ${ES.calendar.listView.allDayLabel}`
    : startLabel;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    useTabsStore.getState().openCalendarSidePeek(uid, { title });
  };

  return createElement(
    NodeViewWrapper,
    {
      as: "div",
      "data-type": "calendar-event-embed",
      "data-event-uid": uid,
      contentEditable: false,
      className: "my-2 select-none",
    },
    createElement(
      "button",
      {
        type: "button",
        "data-stop-pm-event": "true",
        "aria-label": `${title}${dateLabel ? ` — ${dateLabel}` : ""}`,
        onMouseDown: (e: MouseEvent<HTMLButtonElement>) => e.stopPropagation(),
        onClick: handleClick,
        className:
          "group flex w-full items-stretch overflow-hidden rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 text-left transition-colors hover:bg-[var(--bg-hover)]",
      },
      createElement("span", {
        "aria-hidden": "true",
        className: "w-[3px] shrink-0",
        style: { backgroundColor: colors.accent },
      }),
      createElement(
        "div",
        { className: "flex min-w-0 flex-1 items-center justify-between gap-3 px-3 py-2" },
        createElement(
          "div",
          { className: "min-w-0 flex-1" },
          createElement(
            "div",
            { className: "flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--text-primary)]" },
            createElement(CalendarIcon, {
              className: "h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]",
              strokeWidth: 1.75,
              "aria-hidden": "true",
            }),
            createElement("span", { className: "truncate" }, title),
            item.isRecurring &&
              createElement(Repeat, {
                className: "h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]",
                strokeWidth: 1.75,
                "aria-hidden": "true",
              })
          ),
          dateLabel &&
            createElement(
              "p",
              { className: "mt-0.5 truncate text-[12px] text-[var(--text-secondary)]" },
              dateLabel
            )
        ),
        childTaskCount > 0 &&
          createElement(
            "span",
            {
              className:
                "shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]",
            },
            ES.calendar.editor.linkedTasksCount(childTaskCount)
          )
      )
    )
  );
}

/**
 * Atomic TipTap block node representing `<!-- fn-event:<uid> -->`.
 */
export const CalendarEventEmbedNode = Node.create<CalendarEventEmbedOptions>({
  name: "calendarEventEmbed",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addOptions() {
    return {
      onOpenTrash: undefined,
    };
  },

  addAttributes() {
    return {
      uid: {
        default: "",
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-event-uid")?.trim() ?? "",
        renderHTML: (attributes: { uid?: string }) => ({
          "data-event-uid":
            typeof attributes.uid === "string" ? attributes.uid.trim() : "",
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="calendar-event-embed"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "calendar-event-embed" }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalendarEventEmbedView, {
      stopEvent: ({ event }) => {
        const target = event.target;
        if (target instanceof Element) {
          return Boolean(target.closest("[data-stop-pm-event]"));
        }
        return false;
      },
    });
  },
});

export interface EventEmbedPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  noteId: string;
  anchorRect?: DOMRect | null;
  onSelectEvent: (uid: string) => void;
}

/**
 * Compact 2-tab popover opened by `/evento`: create a new VEVENT linked to the
 * active note, or pick an existing VEVENT to embed as `<!-- fn-event:<uid> -->`.
 */
export function EventEmbedPopover({
  isOpen,
  onClose,
  noteId,
  anchorRect = null,
  onSelectEvent,
}: EventEmbedPopoverProps) {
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
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchSeqRef = useRef(0);
  const { containerRef, style: popoverStyle } =
    useAnchoredPopoverPosition<HTMLDivElement>(isOpen, anchorRect, {
      fallbackWidth: 372,
      fallbackHeight: 420,
    });

  const [tab, setTab] = useState<"create" | "link">("create");
  const [summary, setSummary] = useState("");
  const [date, setDate] = useState(getLocalTodayIso());
  const [allDay, setAllDay] = useState(false);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [calendarId, setCalendarId] = useState(defaultCalendarId);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<CalendarSearchHit[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTab("create");
    setSummary("");
    setDate(getLocalTodayIso());
    setAllDay(false);
    setStartTime("09:00");
    setEndTime("10:00");
    setSearchQuery("");
    setSearchResults([]);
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
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (tab === "link") {
      searchInputRef.current?.focus();
    }
  }, [isOpen, tab]);

  useEffect(() => {
    if (!isOpen || !calendarId) {
      if (isOpen && defaultCalendarId) {
        setCalendarId(defaultCalendarId);
      }
    }
  }, [isOpen, calendarId, defaultCalendarId]);

  useEffect(() => {
    if (!isOpen || tab !== "link") return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      return;
    }
    if (typeof api.searchCalendarItems !== "function") return;
    const seq = ++searchSeqRef.current;
    const timer = window.setTimeout(() => {
      api
        .searchCalendarItems(trimmed, 15)
        .then((hits) => {
          if (seq !== searchSeqRef.current) return;
          setSearchResults(hits.filter((h) => h.kind === "vevent"));
        })
        .catch(() => {
          if (seq !== searchSeqRef.current) return;
          setSearchResults([]);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [isOpen, tab, searchQuery]);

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

  const existingEvents = useMemo(() => {
    if (searchQuery.trim().length > 0) {
      return searchResults.map((hit) => ({
        uid: hit.uid,
        summary: hit.summary || hit.uid,
        dtstart: hit.dtstart,
        allDay: hit.allDay,
        isRecurring: hit.isRecurring,
      }));
    }
    const map = new Map<
      string,
      {
        uid: string;
        summary: string;
        dtstart: string | null;
        allDay: boolean;
        isRecurring: boolean;
      }
    >();
    for (const item of Object.values(itemsByUidCache)) {
      if (item.kind === "vevent" && !map.has(item.uid)) {
        map.set(item.uid, {
          uid: item.uid,
          summary: item.summary || item.uid,
          dtstart: item.dtstart,
          allDay: item.allDay,
          isRecurring: item.isRecurring,
        });
      }
    }
    for (const occ of occurrences) {
      if (occ.kind === "vevent" && !map.has(occ.uid)) {
        map.set(occ.uid, {
          uid: occ.uid,
          summary: occ.summary || occ.uid,
          dtstart: occ.start,
          allDay: occ.allDay,
          isRecurring: occ.isRecurring,
        });
      }
    }
    return [...map.values()].sort((a, b) =>
      a.summary.localeCompare(b.summary, "es")
    );
  }, [searchQuery, searchResults, itemsByUidCache, occurrences]);

  if (!isOpen) return null;

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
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
      const created = await createItem({
        calendarId: targetCalendar,
        kind: "vevent",
        summary: trimmed,
        dtstart: allDay ? date : `${date}T${startTime}:00`,
        dtend: allDay ? addDaysIso(date, 1) : `${date}T${endTime}:00`,
        allDay,
        timezone: allDay
          ? null
          : (config?.defaultTimezone ?? getSystemTimezone()),
        sourceNoteId: noteId,
      });
      if (created) {
        useWorkspaceStore
          .getState()
          .addToast(ES.calendar.toast.itemCreated, "success");
        onSelectEvent(created.uid);
        onClose();
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handlePickExisting = async (uid: string) => {
    if (
      !useCalendarStore.getState().itemsByUidCache[uid] &&
      typeof api.getCalendarItem === "function"
    ) {
      try {
        const detail = await api.getCalendarItem(uid);
        useCalendarStore
          .getState()
          .primeItemsCache([detail, ...detail.childTasks]);
      } catch {
        // Insert anyway; NodeView will display missing state if deleted
      }
    }
    onSelectEvent(uid);
    onClose();
  };

  return createElement(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": ES.editor.slash.calendarEventTitle,
      onClick: onClose,
      className: anchorRect
        ? "fixed inset-0 z-50 bg-black/15"
        : "fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4",
    },
    createElement(
      "div",
      {
        ref: containerRef,
        style: popoverStyle,
        onClick: (e: MouseEvent<HTMLDivElement>) => e.stopPropagation(),
        className: `flex w-[372px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl ${
          anchorRect ? "" : "max-h-[calc(100vh-24px)]"
        }`,
      },
      // Header tabs
      createElement(
        "div",
        {
          className:
            "flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3 py-2",
        },
        createElement(
          "div",
          {
            role: "tablist",
            className:
              "inline-flex rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5",
          },
          createElement(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": tab === "create",
              onClick: () => setTab("create"),
              className: `h-6 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors ${
                tab === "create"
                  ? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`,
            },
            ES.calendar.editor.createNewEvent
          ),
          createElement(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": tab === "link",
              onClick: () => setTab("link"),
              className: `h-6 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors ${
                tab === "link"
                  ? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`,
            },
            ES.calendar.editor.linkExistingEvent
          )
        ),
        createElement(
          "button",
          {
            type: "button",
            "aria-label": ES.common.close,
            onClick: onClose,
            className:
              "flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
          },
          createElement(X, { className: "h-4 w-4", strokeWidth: 1.75 })
        )
      ),
      tab === "create"
        ? createElement(
            "form",
            {
              onSubmit: (e: FormEvent<HTMLFormElement>) =>
                void handleCreateSubmit(e),
              className: "min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-[12.5px]",
            },
            createElement(
              "div",
              null,
              createElement("input", {
                ref: titleInputRef,
                type: "text",
                autoFocus: true,
                value: summary,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                  setSummary(e.target.value);
                  if (validationError) setValidationError(null);
                },
                placeholder: ES.calendar.quickCreate.titlePlaceholder,
                "aria-label": ES.calendar.quickCreate.titlePlaceholder,
                className:
                  "w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] font-medium text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]",
              }),
              validationError &&
                createElement(
                  "p",
                  { className: "mt-1 text-[11.5px] text-[var(--color-red-text)]" },
                  validationError
                )
            ),
            createElement(
              "div",
              { className: "flex items-center gap-3" },
              createElement(
                "div",
                { className: "flex flex-1 flex-col gap-1" },
                createElement(
                  "label",
                  {
                    htmlFor: `${baseId}-evt-date`,
                    className: "text-[11.5px] font-medium text-[var(--text-secondary)]",
                  },
                  ES.calendar.quickCreate.dateLabel
                ),
                createElement("input", {
                  id: `${baseId}-evt-date`,
                  type: "date",
                  value: date,
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                    setDate(e.target.value),
                  className:
                    "h-8 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]",
                })
              ),
              createElement(
                "label",
                {
                  className:
                    "mt-4 flex cursor-pointer items-center gap-1.5 text-[12.5px] text-[var(--text-primary)]",
                },
                createElement("input", {
                  type: "checkbox",
                  checked: allDay,
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                    setAllDay(e.target.checked),
                }),
                ES.calendar.quickCreate.allDayLabel
              )
            ),
            !allDay &&
              createElement(
                "div",
                { className: "grid grid-cols-2 gap-2.5" },
                createElement(
                  "div",
                  { className: "flex flex-col gap-1" },
                  createElement(
                    "label",
                    {
                      htmlFor: `${baseId}-evt-start`,
                      className:
                        "text-[11.5px] font-medium text-[var(--text-secondary)]",
                    },
                    ES.calendar.quickCreate.startTimeLabel
                  ),
                  createElement("input", {
                    id: `${baseId}-evt-start`,
                    type: "time",
                    value: startTime,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                      const nextStart = e.target.value;
                      setStartTime(nextStart);
                      if (nextStart && endTime && endTime <= nextStart) {
                        const m = /^(\d{2}):(\d{2})$/.exec(nextStart);
                        if (m) {
                          const h = Number(m[1]);
                          const min = Number(m[2]);
                          setEndTime(
                            h >= 23
                              ? "23:59"
                              : `${String(h + 1).padStart(2, "0")}:${String(min).padStart(2, "0")}`
                          );
                        }
                      }
                    },
                    className:
                      "h-8 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]",
                  })
                ),
                createElement(
                  "div",
                  { className: "flex flex-col gap-1" },
                  createElement(
                    "label",
                    {
                      htmlFor: `${baseId}-evt-end`,
                      className:
                        "text-[11.5px] font-medium text-[var(--text-secondary)]",
                    },
                    ES.calendar.quickCreate.endTimeLabel
                  ),
                  createElement("input", {
                    id: `${baseId}-evt-end`,
                    type: "time",
                    value: endTime,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                      setEndTime(e.target.value),
                    className:
                      "h-8 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]",
                  })
                )
              ),
            createElement(
              "div",
              { className: "flex items-center justify-between gap-2" },
              createElement(
                "label",
                {
                  htmlFor: `${baseId}-evt-cal`,
                  className: "text-[12px] font-medium text-[var(--text-secondary)]",
                },
                ES.calendar.quickCreate.calendarLabel
              ),
              createElement(
                "select",
                {
                  id: `${baseId}-evt-cal`,
                  value: calendarId,
                  onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                    setCalendarId(e.target.value),
                  className:
                    "h-7 max-w-[200px] rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]",
                },
                calendars.map((cal) =>
                  createElement(
                    "option",
                    {
                      key: cal.id,
                      value: cal.id,
                      disabled: Boolean(cal.caldav?.readOnly),
                    },
                    cal.caldav?.readOnly
                      ? `${cal.name} (${ES.calendar.leftPanel.readOnlyBadge})`
                      : cal.name
                  )
                )
              )
            ),
            createElement(
              "div",
              { className: "flex justify-end gap-2 pt-1" },
              createElement(
                "button",
                {
                  type: "button",
                  onClick: onClose,
                  className:
                    "h-8 rounded-[6px] px-3 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                },
                ES.common.cancel
              ),
              createElement(
                "button",
                {
                  type: "submit",
                  disabled: isSaving || !defaultCalendarId,
                  className:
                    "h-8 rounded-[6px] bg-[var(--accent-blue)] px-3.5 text-[12.5px] font-medium text-white hover:opacity-95 disabled:opacity-50",
                },
                ES.calendar.quickCreate.save
              )
            )
          )
        : createElement(
            "div",
            { className: "flex min-h-0 flex-1 flex-col overflow-hidden p-3" },
            createElement(
              "div",
              { className: "relative mb-2.5" },
              createElement(Search, {
                className:
                  "pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]",
                strokeWidth: 1.75,
                "aria-hidden": "true",
              }),
              createElement("input", {
                ref: searchInputRef,
                type: "text",
                value: searchQuery,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                  setSearchQuery(e.target.value),
                placeholder: ES.calendar.editor.searchEventPlaceholder,
                "aria-label": ES.calendar.editor.searchEventPlaceholder,
                className:
                  "h-8 w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pr-2.5 pl-8 text-[12.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]",
              })
            ),
            createElement(
              "div",
              { className: "max-h-[240px] flex-1 space-y-1 overflow-y-auto" },
              existingEvents.length === 0
                ? createElement(
                    "p",
                    {
                      className:
                        "px-2 py-4 text-center text-[12px] text-[var(--text-muted)]",
                    },
                    ES.calendar.editor.noEventsMatch
                  )
                : existingEvents.map((ev) =>
                    createElement(
                      "button",
                      {
                        key: ev.uid,
                        type: "button",
                        onClick: () => void handlePickExisting(ev.uid),
                        className:
                          "flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]",
                      },
                      createElement(
                        "span",
                        { className: "flex min-w-0 items-center gap-1.5" },
                        createElement(CalendarIcon, {
                          className:
                            "h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]",
                          strokeWidth: 1.75,
                          "aria-hidden": "true",
                        }),
                        createElement("span", { className: "truncate" }, ev.summary),
                        ev.isRecurring &&
                          createElement(Repeat, {
                            className:
                              "h-3 w-3 shrink-0 text-[var(--text-muted)]",
                            strokeWidth: 1.75,
                            "aria-hidden": "true",
                          })
                      ),
                      ev.dtstart &&
                        createElement(
                          "span",
                          {
                            className:
                              "shrink-0 text-[11px] text-[var(--text-muted)]",
                          },
                          formatCompactDate(ev.dtstart)
                        )
                    )
                  )
            )
          )
    )
  );
}
