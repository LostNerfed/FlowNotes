import {
  AlertTriangle,
  Bell,
  Calendar as CalendarIcon,
  Check,
  CheckSquare,
  Download,
  ExternalLink,
  FileText,
  Link2,
  MapPin,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import {
  SEMANTIC_COLORS,
  type AlarmDef,
  type CalendarItemDetail,
  type CalendarItemKind,
  type CalendarItemSummary,
  type LinkedNoteRef,
  type RecurrenceScope,
  type RecurrenceSpec,
  type SemanticColor,
  type UpdateCalendarItemInput,
} from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  NotionEditor,
  type RichBodyEditorHandle,
} from "../editor/NotionEditor";
import { flattenTreeNotes, openNoteInTab } from "../editor/WikiLinkNode";
import {
  addDaysIso,
  diffDaysIso,
  extractDatePart,
  formatCompactDate,
  getLocalTodayIso,
} from "./layoutUtils";
import {
  hasUnsupportedRruleTokens,
  RecurrenceBuilder,
} from "./RecurrenceBuilder";
import { RecurrenceScopeModal } from "./RecurrenceScopeModal";

export interface CalendarItemSidePeekProps {
  uid: string;
  occurrenceStart?: string;
  initialTitle?: string;
  onClose: () => void;
  onModalOpenChange?: (open: boolean) => void;
}

const TIMED_ALARM_PRESETS = [
  { value: "PT0M", label: ES.calendar.quickCreate.alarmAtStart },
  { value: "-PT5M", label: ES.calendar.quickCreate.alarm5Min },
  { value: "-PT15M", label: ES.calendar.quickCreate.alarm15Min },
  { value: "-PT30M", label: ES.calendar.quickCreate.alarm30Min },
  { value: "-PT1H", label: ES.calendar.quickCreate.alarm1Hour },
  { value: "-P1D", label: ES.calendar.quickCreate.alarm1Day },
] as const;

const ALL_DAY_ALARM_PRESETS = [
  { value: "PT9H", label: ES.calendar.quickCreate.alarmSameDay9 },
  { value: "-PT15H", label: ES.calendar.quickCreate.alarm1DayBefore9 },
  { value: "-PT39H", label: ES.calendar.quickCreate.alarm2DaysBefore9 },
] as const;

const COMMON_TIMEZONES = [
  "UTC",
  "America/Mexico_City",
  "America/Bogota",
  "America/Lima",
  "America/Santiago",
  "America/Argentina/Buenos_Aires",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/Madrid",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
] as const;

interface DraftState {
  kind: CalendarItemKind;
  summary: string;
  calendarId: string;
  allDay: boolean;
  dtstartDate: string;
  dtstartTime: string;
  dtendDate: string;
  dtendTime: string;
  dueDate: string;
  dueTime: string;
  durationMinutes: string;
  timezone: string;
  recurrence: RecurrenceSpec | null;
  location: string;
  url: string;
  priority: number;
  status: string;
  categories: string[];
  colorOverride: string | null;
  alarms: AlarmDef[];
  relatedToUid: string;
}

function extractTimePart(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback;
  const match = /T(\d{2}:\d{2})/.exec(raw.trim());
  return match ? match[1] : fallback;
}

function parseDurationToMinutes(raw: string | null | undefined): string {
  if (!raw) return "";
  const match = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(
    raw.trim()
  );
  if (!match) return "";
  const weeks = Number(match[1] ?? 0);
  const days = Number(match[2] ?? 0);
  const hours = Number(match[3] ?? 0);
  const minutes = Number(match[4] ?? 0);
  const total = weeks * 7 * 1440 + days * 1440 + hours * 60 + minutes;
  return total > 0 ? String(total) : "";
}

function formatMinutesToDuration(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return `PT${parsed}M`;
}

function detailToDraft(detail: CalendarItemDetail): DraftState {
  const startDate = extractDatePart(detail.dtstart) ?? "";
  let endDate = extractDatePart(detail.dtend) ?? "";
  if (detail.allDay && detail.kind === "vevent" && startDate && endDate) {
    // RFC 5545 all-day DTEND is exclusive; show inclusive date to user.
    if (endDate > startDate) {
      const inclusive = addDaysIso(endDate, -1);
      endDate = inclusive >= startDate ? inclusive : startDate;
    }
  }
  return {
    kind: detail.kind,
    summary: detail.summary,
    calendarId: detail.calendarId,
    allDay: detail.allDay,
    dtstartDate: startDate,
    dtstartTime: extractTimePart(detail.dtstart, "09:00"),
    dtendDate: endDate || startDate,
    dtendTime: extractTimePart(detail.dtend, "10:00"),
    dueDate: extractDatePart(detail.due) ?? "",
    dueTime: extractTimePart(detail.due, "18:00"),
    durationMinutes: parseDurationToMinutes(detail.duration),
    timezone: detail.timezone ?? "",
    recurrence: detail.recurrence ? { ...detail.recurrence } : null,
    location: detail.location ?? "",
    url: detail.url ?? "",
    priority: detail.priority ?? 0,
    status:
      detail.status ||
      (detail.kind === "vtodo" ? "NEEDS-ACTION" : "CONFIRMED"),
    categories: [...detail.categories],
    colorOverride: detail.colorOverride,
    alarms: detail.alarms.map((a) => ({ ...a })),
    relatedToUid: detail.relatedToUid ?? "",
  };
}

function occurrenceDraft(detail: CalendarItemDetail, occurrenceStart?: string) {
  if (!occurrenceStart) return detailToDraft(detail);
  const store = useCalendarStore.getState();
  const occurrence = detail.overrides.find(o => o.occurrenceStart === occurrenceStart) ??
    store.occurrences.find(o => o.uid === detail.uid && o.occurrenceStart === occurrenceStart);
  if (occurrence) return detailToDraft({ ...detail, ...occurrence, dtstart: occurrence.start, dtend: occurrence.end });
  const task = store.allTasks.find(t => t.uid === detail.uid && t.activeOccurrenceStart === occurrenceStart);
  return detailToDraft(task ? { ...detail, ...task } : detail);
}

function normalizeRecurrenceKey(spec: RecurrenceSpec | null): string {
  if (!spec) return "";
  if (hasUnsupportedRruleTokens(spec.rawRrule)) {
    return spec.rawRrule!.trim().toUpperCase();
  }
  const parts = [
    `FREQ=${spec.frequency.toUpperCase()}`,
    `INTERVAL=${Math.max(1, spec.interval || 1)}`,
  ];
  if (spec.daysOfWeek.length > 0) {
    const sorted = [
      ...new Set(spec.daysOfWeek.map((d) => d.trim().toUpperCase())),
    ].sort();
    parts.push(`BYDAY=${sorted.join(",")}`);
  }
  if (spec.until) {
    parts.push(`UNTIL=${spec.until.trim()}`);
  } else if (spec.count !== null && spec.count !== undefined) {
    parts.push(`COUNT=${spec.count}`);
  }
  return parts.join(";");
}

function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function CalendarItemSidePeek({
  uid,
  occurrenceStart,
  initialTitle,
  onClose,
  onModalOpenChange,
}: CalendarItemSidePeekProps) {
  const baseId = useId();
  const calendars = useCalendarStore((s) => s.calendars);
  const config = useCalendarStore((s) => s.config);
  const occurrences = useCalendarStore((s) => s.occurrences);
  const itemsByUidCache = useCalendarStore((s) => s.itemsByUidCache);
  const loadCalendars = useCalendarStore((s) => s.loadCalendars);
  const getItem = useCalendarStore((s) => s.getItem);
  const createItem = useCalendarStore((s) => s.createItem);
  const updateItem = useCalendarStore((s) => s.updateItem);
  const deleteItem = useCalendarStore((s) => s.deleteItem);
  const toggleTaskCompletion = useCalendarStore((s) => s.toggleTaskCompletion);

  const openCalendarSidePeek = useTabsStore((s) => s.openCalendarSidePeek);
  const vaultTags = useWorkspaceStore((s) => s.tags);
  const tree = useWorkspaceStore((s) => s.tree);

  const [detail, setDetail] = useState<CalendarItemDetail | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [childTaskDraft, setChildTaskDraft] = useState("");
  const [isAddingChildTask, setIsAddingChildTask] = useState(false);
  const [scopeModal, setScopeModal] = useState<{
    mode: "edit" | "delete";
    rruleChanged: boolean;
  } | null>(null);

  const originalDraft = useRef<DraftState | null>(null);
  const activeUidRef = useRef(uid);
  const contentHashRef = useRef<string | null | undefined>(null);
  const bodyQueue = useRef(Promise.resolve());
  activeUidRef.current = uid;
  const bodyEditorRef = useRef<RichBodyEditorHandle | null>(null);
  const bodySaveSeqRef = useRef(0);
  const inFlightBodySavesRef = useRef(0);
  const lastSentBodyRef = useRef<{ seq: number; body: string } | null>(null);

  useEffect(() => {
    onModalOpenChange?.(scopeModal !== null);
  }, [scopeModal, onModalOpenChange]);

  useEffect(() => {
    return () => {
      onModalOpenChange?.(false);
    };
  }, [onModalOpenChange]);

  useEffect(() => {
    if (calendars.length === 0) {
      void loadCalendars();
    }
  }, [calendars.length, loadCalendars]);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setNotFound(false);
    setDetail(null);
    contentHashRef.current = null;
    setDraft(null);
    setNewCategory("");
    setChildTaskDraft("");
    setScopeModal(null);
    lastSentBodyRef.current = null;

    getItem(uid).then((loaded) => {
      if (cancelled) return;
      if (!loaded) {
        setNotFound(true);
        setIsLoading(false);
        return;
      }
      setDetail(loaded);
      contentHashRef.current = loaded.contentHash;
      originalDraft.current = occurrenceDraft(loaded, occurrenceStart);
      setDraft(originalDraft.current);
      setIsLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [uid, occurrenceStart, getItem]);

  const isRecurring = Boolean(
    detail && (detail.recurrence !== null || detail.rdates.length > 0)
  );
  const hasLinksOrChildren = Boolean(
    detail &&
      (detail.childTasks.length > 0 ||
        detail.linkedNotes.length > 0 ||
        Boolean(detail.sourceNoteId))
  );

  const currentCalendar = useMemo(
    () => calendars.find((c) => c.id === (draft?.calendarId ?? detail?.calendarId)),
    [calendars, draft?.calendarId, detail?.calendarId]
  );
  const isReadOnly = Boolean(currentCalendar?.caldav?.readOnly);
  const isKindChangeDisabled = isReadOnly || isRecurring || hasLinksOrChildren;

  const timezoneOptions = useMemo(() => {
    const set = new Set<string>(COMMON_TIMEZONES);
    if (config?.defaultTimezone) set.add(config.defaultTimezone);
    if (config?.displayTimezone) set.add(config.displayTimezone);
    if (draft?.timezone) set.add(draft.timezone);
    return [...set].sort();
  }, [config?.defaultTimezone, config?.displayTimezone, draft?.timezone]);

  const parentEventOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const occ of occurrences) {
      if (occ.kind === "vevent" && occ.uid !== uid && !map.has(occ.uid)) {
        map.set(occ.uid, occ.summary || occ.uid);
      }
    }
    for (const item of Object.values(itemsByUidCache)) {
      if (item.kind === "vevent" && item.uid !== uid && !map.has(item.uid)) {
        map.set(item.uid, item.summary || item.uid);
      }
    }
    return [...map.entries()]
      .map(([eventUid, summary]) => ({ uid: eventUid, summary }))
      .sort((a, b) => a.summary.localeCompare(b.summary, "es"));
  }, [occurrences, itemsByUidCache, uid]);

  const mergedLinkedNotes = useMemo<LinkedNoteRef[]>(() => {
    if (!detail) return [];
    const list = [...detail.linkedNotes];
    if (
      detail.sourceNoteId &&
      !list.some((n) => n.noteId === detail.sourceNoteId)
    ) {
      const flat = flattenTreeNotes(tree);
      const match = flat.find((n) => n.id === detail.sourceNoteId);
      if (match) {
        list.unshift({
          noteId: match.id,
          relPath: match.relPath,
          title: match.title,
          role: "source",
        });
      }
    }
    return list.sort((a, b) => {
      const aOrigin =
        a.noteId === detail.sourceNoteId || a.role === "source" ? 0 : 1;
      const bOrigin =
        b.noteId === detail.sourceNoteId || b.role === "source" ? 0 : 1;
      return aOrigin - bOrigin;
    });
  }, [detail, tree]);

  const rruleChanged = useMemo(() => {
    if (!detail || !draft) return false;
    return (
      normalizeRecurrenceKey(detail.recurrence) !==
      normalizeRecurrenceKey(draft.recurrence)
    );
  }, [detail, draft]);

  const detailUid = detail?.uid ?? null;
  const handleBodyChange = useCallback(
    (md: string) => {
      if (!detailUid || isReadOnly) return;
      const saveSeq = ++bodySaveSeqRef.current;
      inFlightBodySavesRef.current += 1;
      lastSentBodyRef.current = { seq: saveSeq, body: md };
      const initialHash = contentHashRef.current;
      const sendBody = () => updateItem({
        uid: detailUid,
        ...(isRecurring ? { scope: "all" as const } : {}),
        ...(contentHashRef.current && activeUidRef.current === detailUid ? { expectedContentHash: contentHashRef.current } : initialHash ? { expectedContentHash: initialHash } : {}),
        bodyMd: md,
      });
      // Preserve the existing local autosave path, and serialize versioned
      // writes to the same item so they cannot invalidate each other.
      const work = initialHash
        ? bodyQueue.current.then(sendBody)
        : sendBody();
      const completion = work.then((updated) => {
          if (updated && activeUidRef.current === updated.uid) contentHashRef.current = updated.contentHash;

          if (
            updated &&
            activeUidRef.current === updated.uid &&
            bodySaveSeqRef.current === saveSeq &&
            (bodyEditorRef.current?.getPendingBody() ?? null) === null
          ) {
            setDetail((prev) =>
              prev
                ? {
                    ...prev,
                    contentHash: updated.contentHash,
                    bodyMd: updated.bodyMd,
                    descConflict: updated.descConflict,
                  }
                : updated
            );
          }
        })
        .finally(() => {
          inFlightBodySavesRef.current = Math.max(
            0,
            inFlightBodySavesRef.current - 1
          );
          if (lastSentBodyRef.current?.seq === saveSeq) {
            lastSentBodyRef.current = null;
          }
        });
      if (initialHash) bodyQueue.current = completion.then(() => {}, () => {});
    },
    [detailUid, isRecurring, isReadOnly, updateItem]
  );

  const buildDateFields = (d: DraftState) => {
    if (d.kind === "vevent") {
      const startDate = d.dtstartDate || getLocalTodayIso();
      const endDate = d.dtendDate || startDate;
      const dtstart = d.allDay
        ? startDate
        : `${startDate}T${d.dtstartTime || "09:00"}:00`;
      const dtend = d.allDay
        ? addDaysIso(endDate >= startDate ? endDate : startDate, 1)
        : `${endDate >= startDate ? endDate : startDate}T${d.dtendTime || "10:00"}:00`;
      return { dtstart, dtend, due: null, duration: null };
    }

    const dtstart = d.dtstartDate
      ? d.allDay
        ? d.dtstartDate
        : `${d.dtstartDate}T${d.dtstartTime || "09:00"}:00`
      : null;
    const due = d.dueDate
      ? d.allDay
        ? d.dueDate
        : `${d.dueDate}T${d.dueTime || "18:00"}:00`
      : null;
    const duration = formatMinutesToDuration(d.durationMinutes);
    // RFC 5545 invariant: never send DTEND together with DURATION on a VTODO.
    return { dtstart, dtend: null, due, duration };
  };

  const commitSave = async (scope?: RecurrenceScope) => {
    if (!detail || !draft || isReadOnly) return;
    setIsSaving(true);
    try {
      const { dtstart, dtend, due, duration } = buildDateFields(draft);
      const effectiveTz = draft.allDay ? null : draft.timezone || null;
      const pendingBody = bodyEditorRef.current?.getPendingBody() ?? null;
      const shouldSendBody = pendingBody !== null || detail.descConflict;
      const latestBodyMd =
        pendingBody ??
        (inFlightBodySavesRef.current > 0
          ? lastSentBodyRef.current?.body ?? null
          : null) ??
        detail.bodyMd;
      const preSaveBodySeq = bodySaveSeqRef.current;

      if (draft.kind !== detail.kind && !isKindChangeDisabled) {
        bodyEditorRef.current?.cancelPendingBodyFlush();
        const created = await createItem({
          calendarId: draft.calendarId,
          kind: draft.kind,
          summary: draft.summary.trim() || ES.editor.untitled,
          bodyMd: latestBodyMd,
          location: draft.location.trim() || null,
          url: draft.url.trim() || null,
          dtstart,
          dtend,
          due,
          duration,
          allDay: draft.allDay,
          timezone: effectiveTz,
          status: draft.status,
          priority: draft.priority,
          recurrence: draft.recurrence,
          relatedToUid:
            draft.kind === "vtodo" ? draft.relatedToUid || null : null,
          sourceNoteId: null,
          linkedNoteIds: [],
          categories: draft.categories,
          colorOverride: draft.colorOverride,
          alarms: draft.alarms,
        });
        if (!created) {
          return;
        }
        const deleted = detail.contentHash
          ? await deleteItem(detail.uid, undefined, undefined, contentHashRef.current ?? detail.contentHash)
          : await deleteItem(detail.uid);
        if (!deleted) {
          await deleteItem(created.uid);
          useWorkspaceStore
            .getState()
            .addToast(ES.sidePeek.calendar.kindConvertDeleteError, "error");
          return;
        }
        useWorkspaceStore
          .getState()
          .addToast(ES.sidePeek.calendar.saveSuccess, "success");
        openCalendarSidePeek(created.uid, { title: created.summary });
        return;
      }

      if (pendingBody !== null) {
        bodyEditorRef.current?.cancelPendingBodyFlush();
      }
      const sentBodySeq = shouldSendBody ? ++bodySaveSeqRef.current : preSaveBodySeq;

      function formFields(d: DraftState): Partial<UpdateCalendarItemInput> {
        return {
          calendarId: d.calendarId,
          summary: d.summary.trim() || ES.editor.untitled,
          location: d.location.trim() || null,
          url: d.url.trim() || null,
          ...buildDateFields(d),
          allDay: d.allDay,
          timezone: d.allDay ? null : d.timezone || null,
          status: d.status,
          priority: d.priority,
          recurrence: d.recurrence,
          relatedToUid: d.kind === "vtodo" ? d.relatedToUid || null : null,
          categories: d.categories,
          colorOverride: d.colorOverride,
          alarms: d.alarms,
        };
      }
      const fields = formFields(draft);
      // An occurrence edit must not send unedited master dates or reset an override.
      if (scope && originalDraft.current) {
        const before = formFields(originalDraft.current);
        for (const key of Object.keys(fields) as (keyof UpdateCalendarItemInput)[]) {
          if (JSON.stringify(fields[key]) === JSON.stringify(before[key])) delete fields[key];
        }
        if (scope === "all" && occurrenceStart) {
          const masterDates = buildDateFields(detailToDraft(detail));
          for (const key of ["dtstart", "dtend", "due"] as const) {
            const original = before[key], edited = fields[key], master = masterDates[key];
            if (original && edited && master) {
              const days = diffDaysIso(original.slice(0, 10), edited.slice(0, 10));
              fields[key] = addDaysIso(master.slice(0, 10), days) + edited.slice(10);
            }
          }
        }
      }
      if (contentHashRef.current && inFlightBodySavesRef.current > 0) await bodyQueue.current;
      const payload: UpdateCalendarItemInput = {
        uid: detail.uid,
        ...(contentHashRef.current ? { expectedContentHash: contentHashRef.current } : {}),
        ...fields,
        ...(shouldSendBody ? { bodyMd: latestBodyMd } : {}),
        ...(scope ? { scope } : {}),
        ...(scope && scope !== "all" ? { occurrenceStart: occurrenceStart ?? detail.dtstart ?? detail.due ?? undefined } : {}),
      };

      const updated = await updateItem(payload);
      if (updated && activeUidRef.current === detail.uid) {
        contentHashRef.current = updated.contentHash;
        if (updated.uid !== detail.uid) {
          useWorkspaceStore
            .getState()
            .addToast(ES.sidePeek.calendar.saveSuccess, "success");
          openCalendarSidePeek(updated.uid, {
            title: updated.summary,
            occurrenceStart: updated.dtstart ?? updated.due ?? undefined,
          });
          return;
        }
        const canAdoptBody = shouldSendBody
          ? bodySaveSeqRef.current === sentBodySeq &&
            (bodyEditorRef.current?.getPendingBody() ?? null) === null
          : inFlightBodySavesRef.current === 0 &&
            bodySaveSeqRef.current === preSaveBodySeq &&
            (bodyEditorRef.current?.getPendingBody() ?? null) === null;
        setDetail((prev) =>
          canAdoptBody || !prev
            ? updated
            : {
                ...updated,
                bodyMd: prev.bodyMd,
                descConflict: prev.descConflict,
              }
        );
        originalDraft.current = occurrenceDraft(updated, occurrenceStart);
        setDraft(originalDraft.current);
        useWorkspaceStore
          .getState()
          .addToast(ES.sidePeek.calendar.saveSuccess, "success");
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleRequestSave = () => {
    if (!detail || !draft || isReadOnly || isSaving) return;
    if (isRecurring) {
      setScopeModal({ mode: "edit", rruleChanged });
      return;
    }
    void commitSave();
  };

  const handleConfirmScope = (scope: RecurrenceScope) => {
    const mode = scopeModal?.mode;
    setScopeModal(null);
    if (!detail || !mode) return;
    if (mode === "edit") {
      void commitSave(scope);
      return;
    }
    const effectiveOcc =
      occurrenceStart ?? detail.dtstart ?? detail.due ?? undefined;
    bodyEditorRef.current?.cancelPendingBodyFlush();
    const deleteRequest = contentHashRef.current
      ? deleteItem(detail.uid, scope, effectiveOcc, contentHashRef.current)
      : deleteItem(detail.uid, scope, effectiveOcc);
    void deleteRequest.then((deleted) => {
      if (deleted) {
        useWorkspaceStore
          .getState()
          .addToast(ES.sidePeek.calendar.deleteSuccess, "success");
        onClose();
      }
    });
  };

  const handleRequestDelete = () => {
    if (!detail || isReadOnly) return;
    if (isRecurring) {
      setScopeModal({ mode: "delete", rruleChanged: false });
      return;
    }
    bodyEditorRef.current?.cancelPendingBodyFlush();
    const deleteRequest = contentHashRef.current
      ? deleteItem(detail.uid, undefined, undefined, contentHashRef.current)
      : deleteItem(detail.uid);
    void deleteRequest.then((deleted) => {
      if (deleted) {
        useWorkspaceStore
          .getState()
          .addToast(ES.sidePeek.calendar.deleteSuccess, "success");
        onClose();
      }
    });
  };

  const handleExportIcs = async () => {
    if (!detail) return;
    try {
      const ics = await api.exportIcs(undefined, detail.uid);
      const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const safeName = (draft?.summary || detail.summary || detail.uid).replace(
        /[\\/:*?"<>|]/g,
        "-"
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `${safeName}.ics`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      useWorkspaceStore
        .getState()
        .addToast(ES.calendar.toast.icsExported, "success");
    } catch {
      useWorkspaceStore.getState().addToast(ES.errors.generic, "error");
    }
  };

  const handleToggleChildTask = async (task: CalendarItemSummary) => {
    const nextCompleted = task.status.toUpperCase() !== "COMPLETED";
    const result = await toggleTaskCompletion(
      task.uid,
      task.overdueOccurrenceStart ?? null,
      nextCompleted
    );
    if (result && activeUidRef.current === uid) {
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              childTasks: prev.childTasks.map((t) =>
                t.uid === task.uid
                  ? { ...t, status: result.item.status }
                  : t
              ),
            }
          : prev
      );
    }
  };

  const handleAddChildTask = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = childTaskDraft.trim();
    if (!trimmed || !detail || isReadOnly || isAddingChildTask) return;
    setIsAddingChildTask(true);
    try {
      const created = await createItem({
        calendarId: detail.calendarId,
        kind: "vtodo",
        summary: trimmed,
        relatedToUid: detail.uid,
        allDay: true,
        dtstart: null,
        dtend: null,
        due: null,
      });
      if (created && activeUidRef.current === detail.uid) {
        setChildTaskDraft("");
        const summary: CalendarItemSummary = {
          uid: created.uid,
          calendarId: created.calendarId,
          kind: "vtodo",
          summary: created.summary,
          dtstart: created.dtstart,
          dtend: created.dtend,
          due: created.due,
          allDay: created.allDay,
          timezone: created.timezone,
          status: created.status,
          priority: created.priority,
          isRecurring: false,
          relatedToUid: created.relatedToUid,
          sourceNoteId: created.sourceNoteId,
          categories: created.categories,
          colorOverride: created.colorOverride,
          overdueOccurrenceStart: null,
          missedCount: 0,
        };
        setDetail((prev) =>
          prev ? { ...prev, childTasks: [...prev.childTasks, summary] } : prev
        );
      }
    } finally {
      setIsAddingChildTask(false);
    }
  };

  const handleAddCategory = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || !draft) return;
    if (
      draft.categories.some((c) => c.toLowerCase() === trimmed.toLowerCase())
    ) {
      setNewCategory("");
      return;
    }
    setDraft({ ...draft, categories: [...draft.categories, trimmed] });
    setNewCategory("");
  };

  const handleAddAlarm = () => {
    if (!draft) return;
    const defaultTrigger = draft.allDay ? "PT9H" : "-PT15M";
    setDraft({
      ...draft,
      alarms: [
        ...draft.alarms,
        { trigger: defaultTrigger, relatedEnd: false, description: null },
      ],
    });
  };

  const headerTitle =
    draft?.summary || detail?.summary || initialTitle || ES.tabs.calendarTitle;

  const alarmPresets = draft?.allDay
    ? ALL_DAY_ALARM_PRESETS
    : TIMED_ALARM_PRESETS;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-elevated)]">
      {/* Header */}
      <header className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4">
        <div className="flex min-w-0 items-center gap-2">
          {draft?.kind === "vtodo" ? (
            <CheckSquare
              className="h-4 w-4 shrink-0 text-[var(--accent-blue)]"
              strokeWidth={1.75}
            />
          ) : (
            <CalendarIcon
              className="h-4 w-4 shrink-0 text-[var(--accent-blue)]"
              strokeWidth={1.75}
            />
          )}
          <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
            {headerTitle}
          </span>
          {isReadOnly && (
            <span className="shrink-0 rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
              {ES.calendar.leftPanel.readOnlyBadge}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {detail && (
            <>
              <button
                type="button"
                aria-label={ES.sidePeek.calendar.exportIcs}
                title={ES.sidePeek.calendar.exportIcs}
                onClick={() => void handleExportIcs()}
                className="flex h-7 items-center gap-1 rounded-[5px] px-2 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span className="hidden sm:inline">
                  {ES.sidePeek.calendar.exportIcs}
                </span>
              </button>
              <button
                type="button"
                aria-label={ES.sidePeek.calendar.deleteItem}
                title={ES.sidePeek.calendar.deleteItem}
                disabled={isReadOnly}
                onClick={handleRequestDelete}
                className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--color-red-surface-bg)] hover:text-[var(--color-red-text)] disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label={ES.sidePeek.close}
            title={ES.sidePeek.close}
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        {isLoading ? (
          <p className="text-[13px] text-[var(--text-muted)]">
            {ES.sidePeek.calendar.loadingItem}
          </p>
        ) : notFound || !detail || !draft ? (
          <p className="text-[13px] text-[var(--color-red-text)]">
            {ES.sidePeek.calendar.notFound}
          </p>
        ) : (
          <div className="space-y-5 text-[12.5px]">
            {/* Conflict notice */}
            {detail.descConflict && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[6px] border border-[var(--color-yellow-text)]/25 bg-[var(--color-yellow-surface-bg)] px-3 py-2 text-[12px] text-[var(--text-primary)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-yellow-text)]" />
                <span>{ES.sidePeek.calendar.descConflictNotice}</span>
              </div>
            )}

            {/* Title */}
            <input
              type="text"
              disabled={isReadOnly}
              aria-label={ES.sidePeek.calendar.titlePlaceholder}
              value={draft.summary}
              onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              placeholder={ES.sidePeek.calendar.titlePlaceholder}
              className="w-full border-b border-transparent bg-transparent pb-1 text-[20px] font-bold tracking-tight text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--border-hairline)] disabled:opacity-70"
            />

            {/* Properties Grid */}
            <div className="space-y-3 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3.5">
              {/* Kind toggle */}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                    {ES.sidePeek.calendar.kindLabel}
                  </span>
                  <div
                    role="group"
                    aria-label={ES.sidePeek.calendar.kindLabel}
                    title={
                      hasLinksOrChildren && !isReadOnly && !isRecurring
                        ? ES.sidePeek.calendar.kindLockedHint
                        : undefined
                    }
                    className="inline-flex rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5"
                  >
                    <button
                      type="button"
                      disabled={isKindChangeDisabled}
                      aria-pressed={draft.kind === "vevent"}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          kind: "vevent",
                          dtstartDate:
                            draft.dtstartDate || draft.dueDate || getLocalTodayIso(),
                          dtendDate:
                            draft.dtendDate ||
                            draft.dtstartDate ||
                            draft.dueDate ||
                            getLocalTodayIso(),
                          status: "CONFIRMED",
                        })
                      }
                      className={`rounded-[4px] px-2.5 py-0.5 text-[12px] font-medium transition-colors disabled:opacity-50 ${
                        draft.kind === "vevent"
                          ? "bg-[var(--accent-blue)] text-white"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {ES.sidePeek.calendar.eventTitle}
                    </button>
                    <button
                      type="button"
                      disabled={isKindChangeDisabled}
                      aria-pressed={draft.kind === "vtodo"}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          kind: "vtodo",
                          dueDate: draft.dueDate || draft.dtstartDate,
                          status: "NEEDS-ACTION",
                        })
                      }
                      className={`rounded-[4px] px-2.5 py-0.5 text-[12px] font-medium transition-colors disabled:opacity-50 ${
                        draft.kind === "vtodo"
                          ? "bg-[var(--accent-blue)] text-white"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {ES.sidePeek.calendar.taskTitle}
                    </button>
                  </div>
                </div>
                {hasLinksOrChildren && !isReadOnly && !isRecurring && (
                  <p className="text-right text-[11px] text-[var(--text-muted)]">
                    {ES.sidePeek.calendar.kindLockedHint}
                  </p>
                )}
              </div>

              {/* Calendar */}
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor={`${baseId}-calendar`}
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  {ES.sidePeek.calendar.calendarLabel}
                </label>
                <select
                  id={`${baseId}-calendar`}
                  disabled={isReadOnly}
                  value={draft.calendarId}
                  onChange={(e) =>
                    setDraft({ ...draft, calendarId: e.target.value })
                  }
                  className="h-7 max-w-[220px] rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)] disabled:opacity-50"
                >
                  {calendars.map((cal) => (
                    <option
                      key={cal.id}
                      value={cal.id}
                      disabled={Boolean(cal.caldav?.readOnly)}
                    >
                      {cal.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* All day */}
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor={`${baseId}-allday`}
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  {ES.sidePeek.calendar.allDayLabel}
                </label>
                <input
                  id={`${baseId}-allday`}
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={draft.allDay}
                  onChange={(e) =>
                    setDraft({ ...draft, allDay: e.target.checked })
                  }
                />
              </div>

              {/* Dates / Times */}
              {draft.kind === "vevent" ? (
                <div className="space-y-2 border-t border-[var(--border-hairline)] pt-2.5">
                  <div className="grid grid-cols-[1fr_auto] items-center gap-2">
                    <label
                      htmlFor={`${baseId}-ev-start-date`}
                      className="text-[12px] text-[var(--text-secondary)]"
                    >
                      {ES.calendar.quickCreate.startTimeLabel}
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id={`${baseId}-ev-start-date`}
                        type="date"
                        disabled={isReadOnly}
                        aria-label={`${ES.sidePeek.calendar.scheduledStartLabel} (fecha)`}
                        value={draft.dtstartDate}
                        onChange={(e) =>
                          setDraft({ ...draft, dtstartDate: e.target.value })
                        }
                        className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                      />
                      {!draft.allDay && (
                        <input
                          type="time"
                          disabled={isReadOnly}
                          aria-label={`${ES.sidePeek.calendar.scheduledStartLabel} (hora)`}
                          value={draft.dtstartTime}
                          onChange={(e) =>
                            setDraft({ ...draft, dtstartTime: e.target.value })
                          }
                          className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                        />
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-[1fr_auto] items-center gap-2">
                    <label
                      htmlFor={`${baseId}-ev-end-date`}
                      className="text-[12px] text-[var(--text-secondary)]"
                    >
                      {ES.calendar.quickCreate.endTimeLabel}
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id={`${baseId}-ev-end-date`}
                        type="date"
                        disabled={isReadOnly}
                        aria-label={`${ES.calendar.quickCreate.endTimeLabel} (fecha)`}
                        value={draft.dtendDate}
                        onChange={(e) =>
                          setDraft({ ...draft, dtendDate: e.target.value })
                        }
                        className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                      />
                      {!draft.allDay && (
                        <input
                          type="time"
                          disabled={isReadOnly}
                          aria-label={`${ES.calendar.quickCreate.endTimeLabel} (hora)`}
                          value={draft.dtendTime}
                          onChange={(e) =>
                            setDraft({ ...draft, dtendTime: e.target.value })
                          }
                          className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                        />
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 border-t border-[var(--border-hairline)] pt-2.5">
                  {/* DUE */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                      {ES.sidePeek.calendar.dueLabel}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="date"
                        disabled={isReadOnly}
                        aria-label={`${ES.sidePeek.calendar.dueLabel} (fecha)`}
                        value={draft.dueDate}
                        onChange={(e) =>
                          setDraft({ ...draft, dueDate: e.target.value })
                        }
                        className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                      />
                      {!draft.allDay && (
                        <input
                          type="time"
                          disabled={isReadOnly}
                          aria-label={`${ES.sidePeek.calendar.dueLabel} (hora)`}
                          value={draft.dueTime}
                          onChange={(e) =>
                            setDraft({ ...draft, dueTime: e.target.value })
                          }
                          className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                        />
                      )}
                      {draft.dueDate && !isReadOnly && (
                        <button
                          type="button"
                          aria-label={`${ES.common.delete} ${ES.sidePeek.calendar.dueLabel}`}
                          onClick={() => setDraft({ ...draft, dueDate: "" })}
                          className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Optional DTSTART */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                      {ES.sidePeek.calendar.scheduledStartLabel}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="date"
                        disabled={isReadOnly}
                        aria-label={`${ES.sidePeek.calendar.scheduledStartLabel} (fecha)`}
                        value={draft.dtstartDate}
                        onChange={(e) =>
                          setDraft({ ...draft, dtstartDate: e.target.value })
                        }
                        className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                      />
                      {!draft.allDay && (
                        <input
                          type="time"
                          disabled={isReadOnly}
                          aria-label={`${ES.sidePeek.calendar.scheduledStartLabel} (hora)`}
                          value={draft.dtstartTime}
                          onChange={(e) =>
                            setDraft({ ...draft, dtstartTime: e.target.value })
                          }
                          className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                        />
                      )}
                      {draft.dtstartDate && !isReadOnly && (
                        <button
                          type="button"
                          aria-label={`${ES.common.delete} ${ES.sidePeek.calendar.scheduledStartLabel}`}
                          onClick={() =>
                            setDraft({ ...draft, dtstartDate: "" })
                          }
                          className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Optional Duration (minutes) — never sends dtend */}
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={`${baseId}-duration`}
                      className="text-[12px] font-medium text-[var(--text-secondary)]"
                    >
                      {ES.sidePeek.calendar.durationLabel}
                    </label>
                    <input
                      id={`${baseId}-duration`}
                      type="number"
                      min={0}
                      step={5}
                      disabled={isReadOnly}
                      value={draft.durationMinutes}
                      onChange={(e) =>
                        setDraft({ ...draft, durationMinutes: e.target.value })
                      }
                      placeholder="30"
                      className="h-7 w-24 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-right text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                    />
                  </div>
                </div>
              )}

              {/* Timezone */}
              {!draft.allDay && (
                <div className="flex items-center justify-between gap-3">
                  <label
                    htmlFor={`${baseId}-tz`}
                    className="text-[12px] font-medium text-[var(--text-secondary)]"
                  >
                    {ES.sidePeek.calendar.timezoneLabel}
                  </label>
                  <select
                    id={`${baseId}-tz`}
                    disabled={isReadOnly}
                    value={draft.timezone}
                    onChange={(e) =>
                      setDraft({ ...draft, timezone: e.target.value })
                    }
                    className="h-7 max-w-[220px] rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                  >
                    <option value="">UTC</option>
                    {timezoneOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Recurrence */}
              <div className="border-t border-[var(--border-hairline)] pt-2.5">
                <RecurrenceBuilder
                  value={draft.recurrence}
                  onChange={(recurrence) => setDraft({ ...draft, recurrence })}
                  anchorDate={draft.dtstartDate || draft.dueDate || undefined}
                  disabled={isReadOnly}
                  compact
                />
              </div>

              {/* Status & Priority */}
              <div className="grid grid-cols-2 gap-2.5 border-t border-[var(--border-hairline)] pt-2.5">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`${baseId}-status`}
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    {ES.sidePeek.calendar.statusLabel}
                  </label>
                  <select
                    id={`${baseId}-status`}
                    disabled={isReadOnly}
                    value={draft.status}
                    onChange={(e) =>
                      setDraft({ ...draft, status: e.target.value })
                    }
                    className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                  >
                    {draft.kind === "vevent" ? (
                      <>
                        <option value="CONFIRMED">
                          {ES.sidePeek.calendar.statusConfirmed}
                        </option>
                        <option value="TENTATIVE">
                          {ES.sidePeek.calendar.statusTentative}
                        </option>
                        <option value="CANCELLED">
                          {ES.sidePeek.calendar.statusCancelled}
                        </option>
                      </>
                    ) : (
                      <>
                        <option value="NEEDS-ACTION">
                          {ES.sidePeek.calendar.statusNeedsAction}
                        </option>
                        <option value="IN-PROCESS">
                          {ES.sidePeek.calendar.statusInProcess}
                        </option>
                        <option value="COMPLETED">
                          {ES.sidePeek.calendar.statusCompleted}
                        </option>
                        <option value="CANCELLED">
                          {ES.sidePeek.calendar.statusCancelled}
                        </option>
                      </>
                    )}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor={`${baseId}-priority`}
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    {ES.sidePeek.calendar.priorityLabel}
                  </label>
                  <select
                    id={`${baseId}-priority`}
                    disabled={isReadOnly}
                    value={draft.priority}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        priority: Number.parseInt(e.target.value, 10) || 0,
                      })
                    }
                    className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                  >
                    <option value={0}>
                      {ES.sidePeek.calendar.priorityNone}
                    </option>
                    <option value={1}>
                      {ES.sidePeek.calendar.priorityHigh}
                    </option>
                    <option value={5}>
                      {ES.sidePeek.calendar.priorityMedium}
                    </option>
                    <option value={9}>
                      {ES.sidePeek.calendar.priorityLow}
                    </option>
                    {![0, 1, 5, 9].includes(draft.priority) && (
                      <option value={draft.priority}>
                        {draft.priority}
                      </option>
                    )}
                  </select>
                </div>
              </div>

              {/* Location */}
              <div className="flex items-center gap-2">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  type="text"
                  disabled={isReadOnly}
                  aria-label={ES.sidePeek.calendar.locationLabel}
                  value={draft.location}
                  onChange={(e) =>
                    setDraft({ ...draft, location: e.target.value })
                  }
                  placeholder={ES.sidePeek.calendar.locationPlaceholder}
                  className="h-7 min-w-0 flex-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]"
                />
              </div>

              {/* URL */}
              <div className="flex items-center gap-2">
                <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  type="url"
                  disabled={isReadOnly}
                  aria-label={ES.sidePeek.calendar.urlLabel}
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  placeholder={ES.sidePeek.calendar.urlPlaceholder}
                  className="h-7 min-w-0 flex-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]"
                />
                {isSafeExternalUrl(draft.url) && (
                  <a
                    href={draft.url.trim()}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={ES.sidePeek.calendar.urlLabel}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>

              {/* Parent Event selector (VTODO mode) */}
              {draft.kind === "vtodo" && (
                <div className="flex items-center justify-between gap-3">
                  <label
                    htmlFor={`${baseId}-parent`}
                    className="text-[12px] font-medium text-[var(--text-secondary)]"
                  >
                    {ES.sidePeek.calendar.parentEventLabel}
                  </label>
                  <select
                    id={`${baseId}-parent`}
                    disabled={isReadOnly}
                    value={draft.relatedToUid}
                    onChange={(e) =>
                      setDraft({ ...draft, relatedToUid: e.target.value })
                    }
                    className="h-7 max-w-[220px] rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                  >
                    <option value="">
                      {ES.sidePeek.calendar.noParentEvent}
                    </option>
                    {draft.relatedToUid &&
                      !parentEventOptions.some(
                        (o) => o.uid === draft.relatedToUid
                      ) && (
                        <option value={draft.relatedToUid}>
                          {draft.relatedToUid}
                        </option>
                      )}
                    {parentEventOptions.map((ev) => (
                      <option key={ev.uid} value={ev.uid}>
                        {ev.summary}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Categories / tags */}
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-2.5">
                <span className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                  {ES.sidePeek.calendar.categoriesLabel}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {draft.categories.map((cat) => (
                    <span
                      key={cat}
                      className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11.5px] text-[var(--text-primary)] border border-[var(--border-hairline)]"
                    >
                      <span>{cat}</span>
                      {!isReadOnly && (
                        <button
                          type="button"
                          aria-label={`${ES.common.delete} ${cat}`}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              categories: draft.categories.filter(
                                (c) => c !== cat
                              ),
                            })
                          }
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
                {!isReadOnly && (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddCategory(newCategory);
                        }
                      }}
                      placeholder={ES.sidePeek.calendar.categoriesPlaceholder}
                      className="h-7 min-w-0 flex-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]"
                    />
                    <button
                      type="button"
                      onClick={() => handleAddCategory(newCategory)}
                      disabled={!newCategory.trim()}
                      className="h-7 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {!isReadOnly && vaultTags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {vaultTags
                      .filter(
                        (tag) =>
                          !draft.categories.some(
                            (c) => c.toLowerCase() === tag.name.toLowerCase()
                          )
                      )
                      .map((tag) => (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => handleAddCategory(tag.name)}
                          className="rounded-[4px] bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          + {tag.name}
                        </button>
                      ))}
                  </div>
                )}
              </div>

              {/* VALARM reminders */}
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-2.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                    <Bell className="h-3.5 w-3.5" />
                    <span>{ES.sidePeek.calendar.alarmsLabel}</span>
                  </span>
                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={handleAddAlarm}
                      className="text-[11.5px] font-medium text-[var(--accent-blue)] hover:underline"
                    >
                      + {ES.sidePeek.calendar.addAlarm}
                    </button>
                  )}
                </div>
                {draft.alarms.map((alarm, index) => {
                  const hasPreset = alarmPresets.some(
                    (p) => p.value === alarm.trigger
                  );
                  return (
                    <div
                      key={`${alarm.trigger}-${index}`}
                      className="flex items-center gap-1.5"
                    >
                      <select
                        disabled={isReadOnly}
                        aria-label={`${ES.sidePeek.calendar.alarmsLabel} ${index + 1}`}
                        value={alarm.trigger}
                        onChange={(e) => {
                          const next = draft.alarms.map((a, i) =>
                            i === index ? { ...a, trigger: e.target.value } : a
                          );
                          setDraft({ ...draft, alarms: next });
                        }}
                        className="h-7 min-w-0 flex-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
                      >
                        {!hasPreset && (
                          <option value={alarm.trigger}>{alarm.trigger}</option>
                        )}
                        {alarmPresets.map((preset) => (
                          <option key={preset.value} value={preset.value}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                      {!isReadOnly && (
                        <button
                          type="button"
                          aria-label={ES.sidePeek.calendar.removeAlarm}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              alarms: draft.alarms.filter(
                                (_, i) => i !== index
                              ),
                            })
                          }
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--color-red-text)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Color override */}
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-2.5">
                <span className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                  {ES.sidePeek.calendar.colorOverrideLabel}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isReadOnly}
                    aria-label={ES.sidePeek.calendar.colorDefault}
                    aria-pressed={draft.colorOverride === null}
                    onClick={() => setDraft({ ...draft, colorOverride: null })}
                    className={`rounded-[4px] border px-2 py-0.5 text-[11px] transition-colors ${
                      draft.colorOverride === null
                        ? "border-[var(--accent-blue)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                        : "border-[var(--border-hairline)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {ES.sidePeek.calendar.colorDefault}
                  </button>
                  {SEMANTIC_COLORS.map((color: SemanticColor) => {
                    const selected = draft.colorOverride === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        disabled={isReadOnly}
                        aria-label={ES.settings.colors[color]}
                        aria-pressed={selected}
                        onClick={() =>
                          setDraft({ ...draft, colorOverride: color })
                        }
                        style={{ backgroundColor: `var(--color-${color}-text)` }}
                        className={`flex h-5 w-5 items-center justify-center rounded-full transition-transform ${
                          selected
                            ? "ring-2 ring-[var(--text-primary)] ring-offset-1 ring-offset-[var(--bg-subtle)]"
                            : "hover:scale-110"
                        }`}
                      >
                        {selected && <Check className="h-3 w-3 text-white" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Save button */}
            {!isReadOnly && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleRequestSave}
                  className="h-8 rounded-[6px] bg-[var(--accent-blue)] px-4 text-[12.5px] font-medium text-white transition-opacity hover:opacity-95 disabled:opacity-50"
                >
                  {ES.common.save}
                </button>
              </div>
            )}

            {/* Child tasks */}
              <section className="space-y-2 border-t border-[var(--border-hairline)] pt-4">
                <h3 className="text-[12px] font-semibold tracking-[0.02em] text-[var(--text-secondary)] uppercase">
                  {draft.kind === "vtodo" ? ES.tasks.subtasks : ES.sidePeek.calendar.childTasksTitle}
                </h3>

                {detail.childTasks.length === 0 ? (
                  <p className="text-[12px] text-[var(--text-muted)]">
                    {draft.kind === "vtodo" ? ES.tasks.emptySubtasks : ES.sidePeek.calendar.emptyChildTasks}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {detail.childTasks.map((task) => {
                      const completed =
                        task.status.toUpperCase() === "COMPLETED";
                      return (
                        <li
                          key={task.uid}
                          className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 hover:bg-[var(--bg-hover)]"
                        >
                          <input
                            type="checkbox"
                            aria-label={task.summary}
                            checked={completed}
                            disabled={isReadOnly}
                            onChange={() => void handleToggleChildTask(task)}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              openCalendarSidePeek(task.uid, {
                                title: task.summary,
                              })
                            }
                            className={`min-w-0 flex-1 truncate text-left text-[12.5px] ${
                              completed
                                ? "text-[var(--text-muted)] line-through"
                                : "text-[var(--text-primary)]"
                            }`}
                          >
                            {task.summary}
                          </button>
                          {(task.due || task.dtstart) && (
                            <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                              {formatCompactDate(task.due ?? task.dtstart)}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {!isReadOnly && (
                  <form
                    onSubmit={(e) => void handleAddChildTask(e)}
                    className="flex items-center gap-1.5 pt-1"
                  >
                    <input
                      type="text"
                      value={childTaskDraft}
                      onChange={(e) => setChildTaskDraft(e.target.value)}
                      placeholder={ES.sidePeek.calendar.childTaskPlaceholder}
                      className="h-7 min-w-0 flex-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue)]"
                    />
                    <button
                      type="submit"
                      disabled={!childTaskDraft.trim() || isAddingChildTask}
                      className="flex h-7 shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{ES.sidePeek.calendar.addChildTask}</span>
                    </button>
                  </form>
                )}
              </section>

            {/* Linked Pages */}
            <section className="space-y-2 border-t border-[var(--border-hairline)] pt-4">
              <h3 className="text-[12px] font-semibold tracking-[0.02em] text-[var(--text-secondary)] uppercase">
                {ES.sidePeek.calendar.linkedNotesTitle}
              </h3>

              {mergedLinkedNotes.length === 0 ? (
                <p className="text-[12px] text-[var(--text-muted)]">
                  {ES.sidePeek.calendar.emptyLinkedNotes}
                </p>
              ) : (
                <ul className="space-y-1">
                  {mergedLinkedNotes.map((note) => {
                    const isOrigin =
                      note.noteId === detail.sourceNoteId ||
                      note.role === "source";
                    return (
                      <li key={`${note.noteId}-${note.role}`}>
                        <button
                          type="button"
                          onClick={(e) =>
                            openNoteInTab(
                              {
                                id: note.noteId,
                                relPath: note.relPath,
                                title: note.title,
                              },
                              e.metaKey || e.ctrlKey
                            )
                          }
                          className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <FileText
                            className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                            strokeWidth={1.75}
                          />
                          <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--text-primary)]">
                            {note.title || ES.editor.untitled}
                          </span>
                          {isOrigin && (
                            <span className="shrink-0 rounded-[4px] bg-[var(--color-blue-tag-bg)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--color-blue-text)]">
                              {ES.sidePeek.calendar.sourceNoteBadge}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Rich Body Editor (X-FLOWNOTES-BODY-MD) */}
            <section className="space-y-2 border-t border-[var(--border-hairline)] pt-4 pb-6">
              <h3 className="text-[12px] font-semibold tracking-[0.02em] text-[var(--text-secondary)] uppercase">
                {ES.sidePeek.calendar.notesBodyLabel}
              </h3>
              <NotionEditor
                key={detail.uid}
                bodyOnly
                bodyEditorRef={bodyEditorRef}
                bodyItemKey={detail.uid}
                initialBody={detail.bodyMd}
                onBodyChange={handleBodyChange}
                allowCalendarBlocks={false}
              />
            </section>
          </div>
        )}
      </div>

      {/* Nested Recurrence Scope Modal */}
      <RecurrenceScopeModal
        isOpen={scopeModal !== null}
        mode={scopeModal?.mode ?? "edit"}
        rruleChanged={scopeModal?.rruleChanged ?? false}
        itemTitle={draft?.summary || detail?.summary}
        onSelect={handleConfirmScope}
        onCancel={() => setScopeModal(null)}
      />
    </div>
  );
}
