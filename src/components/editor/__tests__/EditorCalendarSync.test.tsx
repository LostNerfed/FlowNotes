import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";
import type {
  CalendarChangeEvent,
  CalendarConfigState,
  CalendarItemDetail,
  CalendarItemSummary,
  CalendarSearchHit,
  NoteCalendarLinks,
  NoteDocument,
  NoteTaskSyncEvent,
  TreeNode,
} from "../../../lib/types";
import { useCalendarStore } from "../../../stores/calendarStore";
import { useTabsStore } from "../../../stores/tabsStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  noteTaskSyncListeners: new Set<(event: NoteTaskSyncEvent) => void>(),
  calendarChangeListeners: new Set<(event: CalendarChangeEvent) => void>(),
  saveNote: vi.fn(),
  saveAsset: vi.fn(),
  readNote: vi.fn(),
  createNote: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
  getAppConfig: vi.fn(),
  selectOrCreateVault: vi.fn(),
  getBacklinks: vi.fn(),
  getNoteCalendarItems: vi.fn(),
  listCalendars: vi.fn(),
  listCalendarOccurrences: vi.fn(),
  listUnscheduledTasks: vi.fn(),
  listOverdueTasks: vi.fn(),
  getCalendarItem: vi.fn(),
  createCalendarItem: vi.fn(),
  searchCalendarItems: vi.fn(),
  resolveVaultAssetUrl: vi.fn((src: string) => src),
}));

vi.mock("../../../lib/ipc", () => ({
  api: {
    saveNote: mocks.saveNote,
    saveAsset: mocks.saveAsset,
    readNote: mocks.readNote,
    createNote: mocks.createNote,
    getVaultTree: mocks.getVaultTree,
    listRecentNotes: mocks.listRecentNotes,
    listFavorites: mocks.listFavorites,
    listTags: mocks.listTags,
    getAppConfig: mocks.getAppConfig,
    selectOrCreateVault: mocks.selectOrCreateVault,
    getBacklinks: mocks.getBacklinks,
    getNoteCalendarItems: mocks.getNoteCalendarItems,
    listCalendars: mocks.listCalendars,
    listCalendarOccurrences: mocks.listCalendarOccurrences,
    listUnscheduledTasks: mocks.listUnscheduledTasks,
    listOverdueTasks: mocks.listOverdueTasks,
    getCalendarItem: mocks.getCalendarItem,
    createCalendarItem: mocks.createCalendarItem,
    searchCalendarItems: mocks.searchCalendarItems,
    onVaultChanged: vi.fn().mockResolvedValue(() => {}),
    onCalendarAlarmFired: vi.fn().mockResolvedValue(() => {}),
    onCalendarChanged: vi.fn((cb: (event: CalendarChangeEvent) => void) => {
      mocks.calendarChangeListeners.add(cb);
      return Promise.resolve(() => {
        mocks.calendarChangeListeners.delete(cb);
      });
    }),
    onNoteTaskSynced: vi.fn((cb: (event: NoteTaskSyncEvent) => void) => {
      mocks.noteTaskSyncListeners.add(cb);
      return Promise.resolve(() => {
        mocks.noteTaskSyncListeners.delete(cb);
      });
    }),
  },
  resolveVaultAssetUrl: mocks.resolveVaultAssetUrl,
}));

import App from "../../../App";
import {
  markdownToTipTapDoc,
  stripCalendarTaskMarkers,
  tipTapDocToMarkdown,
} from "../../../lib/markdownCodec";
import { BacklinksPanel } from "../BacklinksPanel";
import { EventEmbedPopover } from "../CalendarEventEmbedNode";
import { BlockHandle, stripCalendarUidsFromJson } from "../BlockHandle";
import { NotionEditor, applyNoteTaskSyncPatch } from "../NotionEditor";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import { CalendarTaskItem } from "../CalendarTaskItemView";
import { CalendarEventEmbedNode } from "../CalendarEventEmbedNode";
import { WikiLinkNode } from "../WikiLinkNode";
import {
  SLASH_PLUGIN_KEY,
  createSlashCommandExtension,
  filterSlashItems,
} from "../SlashMenu";
import { WIKI_LINK_PLUGIN_KEY, createWikiLinkSuggestionExtension } from "../WikiLinkSuggestion";

const SAMPLE_CONFIG: CalendarConfigState = {
  version: 1,
  defaultTimezone: "America/Mexico_City",
  displayTimezone: null,
  weekStartsOn: "monday",
  calendars: [
    {
      id: "cal-personal",
      name: "Personal",
      color: "blue",
      visible: true,
      isDefault: true,
      description: "",
      sortOrder: 0,
      caldav: null,
    },
    {
      id: "cal-readonly",
      name: "Feriados",
      color: "gray",
      visible: true,
      isDefault: false,
      description: "",
      sortOrder: 1,
      caldav: {
        accountId: "acc-1",
        collectionHref: "/holidays",
        ctag: null,
        syncToken: null,
        readOnly: true,
      },
    },
  ],
};

function makeNote(overrides?: Partial<NoteDocument["meta"]> & { body?: string }): NoteDocument {
  const { body = "", ...metaOverrides } = overrides ?? {};
  return {
    meta: {
      id: "01NOTE_CAL",
      relPath: "Notas/Plan.md",
      title: "Plan",
      icon: null,
      cover: null,
      tags: [],
      favorite: false,
      fullWidth: false,
      fontStyle: "sans",
      createdAt: "2026-12-20T10:00:00Z",
      updatedAt: "2026-12-20T10:00:00Z",
      ...metaOverrides,
    },
    body,
  };
}

function makeDetail(overrides?: Partial<CalendarItemDetail>): CalendarItemDetail {
  return {
    uid: "01TASK@flownotes.local",
    calendarId: "cal-personal",
    kind: "vtodo",
    summary: "Entregar lab",
    description: "",
    bodyMd: "",
    descConflict: false,
    location: null,
    url: null,
    dtstart: null,
    dtend: null,
    due: "2026-12-25",
    duration: null,
    allDay: true,
    timezone: null,
    status: "NEEDS-ACTION",
    transp: null,
    priority: 0,
    percentComplete: null,
    completedAt: null,
    sequence: 0,
    recurrence: null,
    rdates: [],
    exdates: [],
    relatedToUid: null,
    sourceNoteId: "01NOTE_CAL",
    categories: [],
    colorOverride: null,
    alarms: [],
    overrides: [],
    childTasks: [],
    linkedNotes: [],
    ...overrides,
  };
}

function makeSummary(overrides?: Partial<CalendarItemSummary>): CalendarItemSummary {
  return {
    uid: "01EVT@flownotes.local",
    calendarId: "cal-personal",
    kind: "vevent",
    summary: "Clase de Cálculo",
    dtstart: "2026-12-23T10:00:00",
    dtend: "2026-12-23T11:30:00",
    due: null,
    allDay: false,
    timezone: "America/Mexico_City",
    status: "CONFIRMED",
    priority: 0,
    isRecurring: false,
    relatedToUid: null,
    sourceNoteId: "01NOTE_CAL",
    categories: [],
    colorOverride: null,
    overdueOccurrenceStart: null,
    missedCount: 0,
    ...overrides,
  };
}

function makeSearchHit(overrides?: Partial<CalendarSearchHit>): CalendarSearchHit {
  return {
    uid: "01EVT_FOUND@flownotes.local",
    calendarId: "cal-personal",
    kind: "vevent",
    summary: "Seminario IA",
    excerpt: "",
    dtstart: "2026-12-28T15:00:00",
    due: null,
    allDay: false,
    status: "CONFIRMED",
    isRecurring: true,
    colorOverride: null,
    ...overrides,
  };
}

function emptyLinks(noteId = "01NOTE_CAL"): NoteCalendarLinks {
  return { noteId, tasks: [], events: [], linked: [] };
}

describe("Task 10: Bidirectional Editor ↔ Calendar Integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.noteTaskSyncListeners.clear();
    mocks.calendarChangeListeners.clear();

    useTabsStore.getState().resetForVaultChange();
    useCalendarStore.getState().resetForVaultChange();
    useCalendarStore.setState({
      config: SAMPLE_CONFIG,
      calendars: SAMPLE_CONFIG.calendars,
      occurrences: [],
      unscheduledTasks: [],
      overdueTasks: [],
      itemsByUidCache: {},
    });
    useWorkspaceStore.setState({
      vault: {
        name: "TestVault",
        path: "/tmp/vault",
        noteCount: 1,
        needsRebuild: false,
      },
      config: {
        activeVaultPath: "/tmp/vault",
        recentVaults: ["/tmp/vault"],
        theme: "light",
        sidebarCollapsed: false,
        backupRetentionDays: 14,
        backupsDir: null,
      },
      tree: [],
      recents: [],
      favorites: [],
      tags: [],
      activeNote: null,
      isDirty: false,
      isSaving: false,
      externalConflict: false,
      toasts: [],
      lastCalendarSyncPatches: [],
    });

    mocks.getVaultTree.mockResolvedValue([]);
    mocks.listRecentNotes.mockResolvedValue([]);
    mocks.listFavorites.mockResolvedValue([]);
    mocks.listTags.mockResolvedValue([]);
    mocks.getBacklinks.mockResolvedValue([]);
    mocks.getNoteCalendarItems.mockResolvedValue(emptyLinks());
    mocks.listCalendars.mockResolvedValue(SAMPLE_CONFIG);
    mocks.listCalendarOccurrences.mockResolvedValue([]);
    mocks.listUnscheduledTasks.mockResolvedValue([]);
    mocks.listOverdueTasks.mockResolvedValue([]);
    mocks.searchCalendarItems.mockResolvedValue([]);
    mocks.getCalendarItem.mockRejectedValue(new Error("not found"));
    mocks.saveNote.mockImplementation(async (input) => ({
      note: {
        meta: {
          id: input.noteId,
          relPath: input.relPath,
          title: input.title,
          icon: input.icon,
          cover: input.cover,
          tags: input.tags,
          favorite: input.favorite,
          fullWidth: input.fullWidth,
          fontStyle: input.fontStyle,
          createdAt: "2026-12-20T10:00:00Z",
          updatedAt: "2026-12-20T10:05:00Z",
        },
        body: input.body,
      },
      calendarSyncPatches: [],
    }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  describe("markdownCodec round-trip & stripCalendarTaskMarkers", () => {
    it("round-trips fn-cal taskItem and fn-event calendarEventEmbed preserving formatting", () => {
      const md = [
        "- [x] **Entregar** lab con [[Guia]] <!-- fn-cal:01ABC@flownotes.local -->",
        "  - [ ] Subtarea local",
        "",
        "<!-- fn-event:01EVT@flownotes.local -->",
        "",
        "```md",
        "- [ ] Ejemplo <!-- fn-cal:IGNORED -->",
        "<!-- fn-event:IGNORED_EVT -->",
        "```",
      ].join("\n");

      const doc = markdownToTipTapDoc(md);
      const taskItem = doc.content?.[0]?.content?.[0];
      expect(taskItem?.type).toBe("taskItem");
      expect(taskItem?.attrs).toEqual({
        checked: true,
        calUid: "01ABC@flownotes.local",
      });
      const nestedTask = taskItem?.content?.[1]?.content?.[0];
      expect(nestedTask?.attrs).toEqual({ checked: false });

      const eventNode = doc.content?.[1];
      expect(eventNode).toEqual({
        type: "calendarEventEmbed",
        attrs: { uid: "01EVT@flownotes.local" },
      });

      const codeBlock = doc.content?.[2];
      expect(codeBlock?.type).toBe("codeBlock");

      const serialized = tipTapDocToMarkdown(doc);
      expect(serialized).toBe(md);
    });

    it("stripCalendarTaskMarkers removes fn-cal markers outside code fences and preserves line endings and fn-event", () => {
      const input =
        "- [ ] Comprar café <!-- fn-cal:01AAA@flownotes.local -->\r\n" +
        "- [x] Revisar [[Nota]]<!-- fn-cal:01BBB@flownotes.local -->\n" +
        "<!-- fn-event:01EVT@flownotes.local -->\r\n" +
        "```markdown\r\n" +
        "- [ ] Mantener <!-- fn-cal:KEEP_IN_FENCE -->\r\n" +
        "```\n" +
        "Texto suelto <!-- fn-cal:01CCC@flownotes.local --> final";

      const result = stripCalendarTaskMarkers(input);
      expect(result).toBe(
        "- [ ] Comprar café\r\n" +
          "- [x] Revisar [[Nota]]\n" +
          "<!-- fn-event:01EVT@flownotes.local -->\r\n" +
          "```markdown\r\n" +
          "- [ ] Mantener <!-- fn-cal:KEEP_IN_FENCE -->\r\n" +
          "```\n" +
          "Texto suelto final"
      );
    });
  });

  describe("Duplicate & Paste hygiene (Review Focus #3)", () => {
    it("strips fn-cal markers when duplicating a note via App", async () => {
      const tree: TreeNode[] = [
        {
          id: "01ORIG",
          name: "Proyecto",
          relPath: "Proyecto.md",
          isFolder: false,
          icon: null,
          favorite: false,
          children: [],
        },
      ];
      mocks.getAppConfig.mockResolvedValue({
        activeVaultPath: "/tmp/vault",
        recentVaults: ["/tmp/vault"],
        theme: "light",
        sidebarCollapsed: false,
        backupRetentionDays: 14,
        backupsDir: null,
      });
      mocks.selectOrCreateVault.mockResolvedValue({
        name: "TestVault",
        path: "/tmp/vault",
        noteCount: 1,
        needsRebuild: false,
      });
      mocks.getVaultTree.mockResolvedValue(tree);
      mocks.readNote.mockImplementation(async (id: string) =>
        makeNote({
          id,
          relPath: id === "01ORIG" ? "Proyecto.md" : "Proyecto (copia).md",
          title: id === "01ORIG" ? "Proyecto" : "Proyecto (copia)",
          body:
            "- [ ] Enviar informe <!-- fn-cal:01TASK@flownotes.local -->\n\n<!-- fn-event:01EVT@flownotes.local -->",
        })
      );
      mocks.createNote.mockResolvedValue(
        makeNote({
          id: "01COPY",
          relPath: "Proyecto (copia).md",
          title: "Proyecto (copia)",
          body: "",
        })
      );

      render(<App />);
      const nodeLabel = await screen.findByText("Proyecto");
      fireEvent.contextMenu(nodeLabel);
      const dupButton = await screen.findByRole("menuitem", {
        name: ES.sidebar.duplicate,
      });
      fireEvent.click(dupButton);

      await waitFor(() => {
        expect(mocks.saveNote).toHaveBeenCalledTimes(1);
      });
      const savedInput = mocks.saveNote.mock.calls[0][0];
      expect(savedInput.body).toContain("- [ ] Enviar informe");
      expect(savedInput.body).not.toContain("fn-cal:");
      expect(savedInput.body).toContain("<!-- fn-event:01EVT@flownotes.local -->");
    });

    it("strips calUid and fn-cal markers when pasting HTML or plain text into NotionEditor", async () => {
      vi.useFakeTimers();
      const note = makeNote({ body: "Inicio" });
      useWorkspaceStore.setState({ activeNote: note });

      const { container } = render(<NotionEditor note={note} />);
      const prose = container.querySelector(".ProseMirror") as HTMLElement;
      expect(prose).toBeTruthy();

      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          files: [],
          items: [],
          types: ["text/html", "text/plain"],
          getData: (mime: string) => {
            if (mime === "text/html") {
              return '<ul data-type="taskList"><li data-type="taskItem" data-checked="false" data-cal-uid="01PASTED@flownotes.local"><label><input type="checkbox"></label><div><p>Tarea pegada</p></div></li></ul>';
            }
            if (mime === "text/plain") {
              return "- [ ] Tarea pegada <!-- fn-cal:01PASTED@flownotes.local -->";
            }
            return "";
          },
        },
      });
      act(() => {
        prose.dispatchEvent(pasteEvent);
      });

      await act(async () => {
        vi.advanceTimersByTime(450);
      });

      expect(mocks.saveNote).toHaveBeenCalled();
      const latestBody = mocks.saveNote.mock.calls.at(-1)?.[0].body as string;
      expect(latestBody).toContain("Tarea pegada");
      expect(latestBody).not.toContain("01PASTED@flownotes.local");
      expect(latestBody).not.toContain("fn-cal:");
    });

    it("strips calUid on plain-text markdown paste as well", async () => {
      vi.useFakeTimers();
      const note = makeNote({ body: "Inicio" });
      useWorkspaceStore.setState({ activeNote: note });

      const { container } = render(<NotionEditor note={note} />);
      const prose = container.querySelector(".ProseMirror") as HTMLElement;

      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (mime: string) =>
            mime === "text/plain"
              ? "- [ ] Línea externa <!-- fn-cal:01EXT@flownotes.local -->"
              : "",
        },
      });
      act(() => {
        prose.dispatchEvent(pasteEvent);
      });

      await act(async () => {
        vi.advanceTimersByTime(450);
      });

      expect(mocks.saveNote).toHaveBeenCalled();
      const latestBody = mocks.saveNote.mock.calls.at(-1)?.[0].body as string;
      expect(latestBody).toContain("Línea externa");
      expect(latestBody).not.toContain("01EXT@flownotes.local");
      expect(latestBody).not.toContain("fn-cal:");
    });
  });

  describe("Task scheduling popover & live chip", () => {
    it("opens ScheduleTaskPopover from hover button, creates VTODO with sourceNoteId & relatedToUid, and shows live chip", async () => {
      const parentEvent = makeSummary({
        uid: "01PARENT_EVT@flownotes.local",
        summary: "Entrega Final",
        isRecurring: true,
      });
      mocks.searchCalendarItems.mockResolvedValue([
        makeSearchHit({
          uid: parentEvent.uid,
          summary: parentEvent.summary,
          isRecurring: true,
        }),
      ]);
      const createdTask = makeDetail({
        uid: "01NEW_TASK@flownotes.local",
        summary: "Terminar slides",
        due: "2026-12-26",
        allDay: true,
        relatedToUid: parentEvent.uid,
        sourceNoteId: "01NOTE_CAL",
        recurrence: {
          frequency: "WEEKLY",
          interval: 1,
          daysOfWeek: ["SA"],
          until: null,
          count: null,
          rawRrule: null,
        },
      });
      mocks.createCalendarItem.mockResolvedValue(createdTask);

      const note = makeNote({ body: "- [ ] Terminar slides" });
      useWorkspaceStore.setState({ activeNote: note });
      useCalendarStore.getState().primeItemsCache([parentEvent]);

      render(<NotionEditor note={note} />);

      const scheduleBtn = await screen.findByRole("button", {
        name: ES.calendar.editor.scheduleButtonLabel,
      });
      expect(scheduleBtn.querySelector("svg")).toBeInTheDocument();
      expect(scheduleBtn).not.toHaveTextContent("📅");
      fireEvent.click(scheduleBtn);

      const dialog = await screen.findByRole("dialog", {
        name: ES.calendar.editor.scheduleTask,
      });
      expect(dialog).toBeInTheDocument();

      // Read-only calendar option must be disabled
      const holidayOption = screen.getByRole("option", {
        name: /Feriados/,
      }) as HTMLOptionElement;
      expect(holidayOption.disabled).toBe(true);

      // Set date, recurrence, alarm, and related event
      fireEvent.change(screen.getByLabelText(ES.calendar.quickCreate.dateLabel), {
        target: { value: "2026-12-26" },
      });
      fireEvent.change(screen.getByLabelText(ES.recurrence.label), {
        target: { value: "WEEKLY" },
      });
      fireEvent.change(screen.getByLabelText(ES.calendar.quickCreate.alarmLabel), {
        target: { value: "PT9H" },
      });
      fireEvent.change(
        screen.getByLabelText(ES.calendar.editor.linkToEventLabel),
        { target: { value: parentEvent.uid } }
      );

      fireEvent.click(
        screen.getByRole("button", { name: ES.calendar.quickCreate.save })
      );

      await waitFor(() => {
        expect(mocks.createCalendarItem).toHaveBeenCalledTimes(1);
      });
      expect(mocks.createCalendarItem).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "vtodo",
          summary: "Terminar slides",
          sourceNoteId: "01NOTE_CAL",
          relatedToUid: parentEvent.uid,
          allDay: true,
          dtstart: "2026-12-26",
          due: "2026-12-26",
          alarms: [{ trigger: "PT9H", relatedEnd: false, description: null }],
        })
      );

      // Live chip appears and opens Side Peek on click
      const chip = await screen.findByRole("button", {
        name: /Terminar slides/,
      });
      expect(chip).toHaveAttribute("data-cal-chip", createdTask.uid);
      expect(chip.querySelector("svg")).toBeInTheDocument();
      expect(chip.closest("li")?.querySelector("label")).toHaveClass("h-[1.65em]");
      fireEvent.click(chip);
      expect(useTabsStore.getState().sidePeek).toEqual({
        kind: "calendarItem",
        uid: createdTask.uid,
        title: createdTask.summary,
      });
    });

    it("renders overdue styling on linked task chip when past due", async () => {
      const overdueTask = makeDetail({
        uid: "01OVERDUE@flownotes.local",
        summary: "Pagar factura",
        due: "2020-01-01",
        status: "NEEDS-ACTION",
      });
      useCalendarStore.getState().primeItemsCache([overdueTask]);
      const note = makeNote({
        body: "- [ ] Pagar factura <!-- fn-cal:01OVERDUE@flownotes.local -->",
      });
      useWorkspaceStore.setState({ activeNote: note });

      render(<NotionEditor note={note} />);
      const chip = await screen.findByRole("button", {
        name: /Pagar factura/,
      });
      expect(chip).toHaveAttribute("data-overdue", "true");
    });
  });

  describe("CalendarEventEmbedNode & /evento popover", () => {
    it("renders compact event card from cache, opens Side Peek on click, and shows missing state with Quitar / Abrir Papelera", async () => {
      const onOpenTrash = vi.fn();
      const evt = makeDetail({
        uid: "01EVT_CARD@flownotes.local",
        kind: "vevent",
        summary: "Reunión trimestral",
        dtstart: "2026-12-28T10:00:00",
        dtend: "2026-12-28T11:00:00",
        allDay: false,
        recurrence: {
          frequency: "MONTHLY",
          interval: 1,
          daysOfWeek: [],
          until: null,
          count: null,
          rawRrule: null,
        },
        childTasks: [
          makeSummary({
            uid: "01CHILD1@flownotes.local",
            kind: "vtodo",
            relatedToUid: "01EVT_CARD@flownotes.local",
          }),
        ],
      });
      useCalendarStore.getState().primeItemsCache([evt]);

      const note = makeNote({
        body: "<!-- fn-event:01EVT_CARD@flownotes.local -->\n\n<!-- fn-event:01MISSING@flownotes.local -->",
      });
      useWorkspaceStore.setState({ activeNote: note });

      render(<NotionEditor note={note} onOpenTrash={onOpenTrash} />);

      const card = await screen.findByRole("button", {
        name: /Reunión trimestral/,
      });
      expect(card).toHaveTextContent(ES.calendar.editor.linkedTasksCount(1));
      fireEvent.click(card);
      expect(useTabsStore.getState().sidePeek).toEqual({
        kind: "calendarItem",
        uid: evt.uid,
        title: evt.summary,
      });

      expect(
        await screen.findByText(ES.calendar.editor.embedNotFound)
      ).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", { name: ES.calendar.editor.embedOpenTrash })
      );
      expect(onOpenTrash).toHaveBeenCalledTimes(1);

      fireEvent.click(
        screen.getByRole("button", { name: ES.calendar.editor.embedRemove })
      );
      await waitFor(() => {
        expect(
          screen.queryByText(ES.calendar.editor.embedNotFound)
        ).not.toBeInTheDocument();
      });
    });

    it("hydrates an uncached event via deferred api.getCalendarItem without self-canceling or flashing missing", async () => {
      let resolveFetch!: (val: CalendarItemDetail) => void;
      mocks.getCalendarItem.mockImplementationOnce(
        () =>
          new Promise<CalendarItemDetail>((resolve) => {
            resolveFetch = resolve;
          })
      );

      const note = makeNote({
        body: "<!-- fn-event:01DEFERRED_OK@flownotes.local -->",
      });
      useWorkspaceStore.setState({ activeNote: note });

      render(<NotionEditor note={note} />);

      // Initial frame and while in-flight: must show loading, NOT "Evento no encontrado"
      expect(
        await screen.findByText(ES.sidePeek.calendar.loadingItem)
      ).toBeInTheDocument();
      expect(
        screen.queryByText(ES.calendar.editor.embedNotFound)
      ).not.toBeInTheDocument();
      expect(mocks.getCalendarItem).toHaveBeenCalledTimes(1);

      // Resolve deferred fetch: card must render and NOT stay stuck in loading
      await act(async () => {
        resolveFetch(
          makeDetail({
            uid: "01DEFERRED_OK@flownotes.local",
            kind: "vevent",
            summary: "Conferencia Anual",
            dtstart: "2026-12-30T14:00:00",
            dtend: "2026-12-30T16:00:00",
            allDay: false,
          })
        );
      });

      expect(
        await screen.findByRole("button", { name: /Conferencia Anual/ })
      ).toBeInTheDocument();
      expect(
        screen.queryByText(ES.sidePeek.calendar.loadingItem)
      ).not.toBeInTheDocument();
    });

    it("shows loading before deferred rejection and then displays Evento no encontrado with Quitar / Abrir Papelera", async () => {
      let rejectFetch!: (err: Error) => void;
      mocks.getCalendarItem.mockImplementationOnce(
        () =>
          new Promise<CalendarItemDetail>((_resolve, reject) => {
            rejectFetch = reject;
          })
      );
      const onOpenTrash = vi.fn();
      const note = makeNote({
        body: "<!-- fn-event:01DEFERRED_MISS@flownotes.local -->",
      });
      useWorkspaceStore.setState({ activeNote: note });

      render(<NotionEditor note={note} onOpenTrash={onOpenTrash} />);

      expect(
        await screen.findByText(ES.sidePeek.calendar.loadingItem)
      ).toBeInTheDocument();
      expect(
        screen.queryByText(ES.calendar.editor.embedNotFound)
      ).not.toBeInTheDocument();

      await act(async () => {
        rejectFetch(new Error("missing"));
      });

      expect(
        await screen.findByText(ES.calendar.editor.embedNotFound)
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: ES.calendar.editor.embedOpenTrash })
      );
      expect(onOpenTrash).toHaveBeenCalledTimes(1);
      fireEvent.click(
        screen.getByRole("button", { name: ES.calendar.editor.embedRemove })
      );
      await waitFor(() => {
        expect(
          screen.queryByText(ES.calendar.editor.embedNotFound)
        ).not.toBeInTheDocument();
      });
    });

    it("supports /evento slash command and EventEmbedPopover Crear nuevo / Vincular existente tabs", async () => {
      const hit = makeSearchHit();
      mocks.searchCalendarItems.mockResolvedValue([hit]);
      mocks.createCalendarItem.mockResolvedValue(
        makeDetail({
          uid: "01CREATED_EVT@flownotes.local",
          kind: "vevent",
          summary: "Kickoff Sprint",
          dtstart: "2026-12-29T09:00:00",
          dtend: "2026-12-29T10:00:00",
          allDay: false,
        })
      );

      expect(filterSlashItems("evento").some((item) => item.id === "calendarEvent")).toBe(true);
      expect(filterSlashItems("tarea").some((item) => item.id === "calendarTask")).toBe(true);
      expect(
        filterSlashItems("evento", { allowCalendarBlocks: false }).some(
          (item) => item.id === "calendarEvent"
        )
      ).toBe(false);
      expect(
        filterSlashItems("tarea", { allowCalendarBlocks: false }).some(
          (item) => item.id === "calendarTask"
        )
      ).toBe(false);

      const ext = createSlashCommandExtension({
        onStateChange: () => {},
        getKeyDownHandler: () => null,
        allowCalendarBlocks: true,
      });
      expect(ext.name).toBe("slashCommand");
      expect(SLASH_PLUGIN_KEY).toBeTruthy();

      const onSelectEvent = vi.fn();
      const onClose = vi.fn();
      const { rerender } = render(
        <EventEmbedPopover
          isOpen
          noteId="01NOTE_CAL"
          onClose={onClose}
          onSelectEvent={onSelectEvent}
        />
      );

      // Tab 1: Crear nuevo
      fireEvent.change(
        screen.getByPlaceholderText(ES.calendar.quickCreate.titlePlaceholder),
        { target: { value: "Kickoff Sprint" } }
      );
      fireEvent.click(
        screen.getByRole("button", { name: ES.calendar.quickCreate.save })
      );
      await waitFor(() => {
        expect(mocks.createCalendarItem).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: "vevent",
            summary: "Kickoff Sprint",
            sourceNoteId: "01NOTE_CAL",
          })
        );
      });
      expect(onSelectEvent).toHaveBeenCalledWith("01CREATED_EVT@flownotes.local");

      // Tab 2: Vincular existente
      rerender(
        <EventEmbedPopover
          isOpen
          noteId="01NOTE_CAL"
          onClose={onClose}
          onSelectEvent={onSelectEvent}
        />
      );
      fireEvent.click(
        screen.getByRole("tab", { name: ES.calendar.editor.linkExistingEvent })
      );
      fireEvent.change(
        screen.getByPlaceholderText(ES.calendar.editor.searchEventPlaceholder),
        { target: { value: "Seminario" } }
      );
      const foundBtn = await screen.findByRole("button", {
        name: /Seminario IA/,
      });
      fireEvent.click(foundBtn);
      await waitFor(() => {
        expect(onSelectEvent).toHaveBeenCalledWith(hit.uid);
      });
    });
  });

  describe("Surgical ProseMirror sync preserving cursor & unsaved edits (Review Focus #5)", () => {
    it("updates only the target TaskItem on calendar://note-task-synced (newUid) and calendarSyncPatches (checked: false) without losing unsaved text", async () => {
      vi.useFakeTimers();
      const note = makeNote({
        body:
          "Párrafo editable\n\n- [x] Revisar notas <!-- fn-cal:01SERIE@flownotes.local -->",
      });
      useWorkspaceStore.setState({ activeNote: note });

      const { container } = render(<NotionEditor note={note} />);
      const prose = container.querySelector(".ProseMirror") as HTMLElement;
      expect(prose).toBeTruthy();

      await act(async () => {
        await Promise.resolve();
      });

      // Edit the first paragraph so there are unsaved local edits
      const firstPara = prose.querySelector("p");
      expect(firstPara).toBeTruthy();
      act(() => {
        const range = document.createRange();
        range.setStart(firstPara!.firstChild!, 8);
        range.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        firstPara!.firstChild!.textContent = "Párrafo SIN GUARDAR editable";
        prose.dispatchEvent(new InputEvent("input", { bubbles: true }));
      });

      // Wait briefly (still before 400ms debounce so unsaved!)
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      expect(mocks.saveNote).not.toHaveBeenCalled();

      // Emit calendar://note-task-synced with newUid (following split) & checked: false
      await act(async () => {
        for (const listener of mocks.noteTaskSyncListeners) {
          listener({
            noteId: "01NOTE_CAL",
            uid: "01SERIE@flownotes.local",
            newUid: "01SERIE_SPLIT@flownotes.local",
            summary: "Revisar notas v2",
            checked: false,
          });
        }
      });

      const taskLi = container.querySelector('li[data-type="taskItem"]');
      expect(taskLi).toHaveAttribute("data-checked", "false");
      expect(taskLi).toHaveAttribute("data-cal-uid", "01SERIE_SPLIT@flownotes.local");
      expect(prose.textContent).toContain("Revisar notas v2");
      expect(prose.textContent).toContain("Párrafo SIN GUARDAR editable");

      // Now simulate save_note returning calendarSyncPatches flipping checked back to false
      mocks.saveNote.mockResolvedValueOnce({
        note: {
          ...note,
          body:
            "Párrafo SIN GUARDAR editable\n\n- [x] Revisar notas v2 <!-- fn-cal:01SERIE_SPLIT@flownotes.local -->",
        },
        calendarSyncPatches: [
          {
            noteId: "01NOTE_CAL",
            uid: "01SERIE_SPLIT@flownotes.local",
            newUid: null,
            summary: "Revisar notas v2",
            checked: false,
          },
        ],
      });

      await act(async () => {
        const checkbox = container.querySelector(
          'li[data-type="taskItem"] input[type="checkbox"]'
        ) as HTMLInputElement;
        fireEvent.click(checkbox);
      });
      expect(taskLi).toHaveAttribute("data-checked", "true");

      await act(async () => {
        vi.advanceTimersByTime(450);
        await Promise.resolve();
      });

      expect(mocks.saveNote).toHaveBeenCalledTimes(1);
      await act(async () => {
        await Promise.resolve();
      });

      expect(taskLi).toHaveAttribute("data-checked", "false");
      // Must NOT echo-loop another saveNote after applying calendarSyncPatches
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      expect(mocks.saveNote).toHaveBeenCalledTimes(1);
    });

    it("preserves exact ProseMirror cursor selection offset when syncing a taskItem before the cursor", () => {
      const editor = new Editor({
        extensions: [
          StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
          TaskList,
          CalendarTaskItem.configure({ nested: true, allowCalendarBlocks: true }),
          CalendarEventEmbedNode,
          WikiLinkNode,
        ],
        content: markdownToTipTapDoc(
          "- [ ] Corto <!-- fn-cal:01BEFORE@flownotes.local -->\n\nPárrafo posterior editable"
        ),
      });

      const targetOffsetInPara = "Párrafo ".length;
      let paraStart = 0;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.textContent.startsWith("Párrafo")) {
          paraStart = pos + 1;
          return false;
        }
        return true;
      });
      editor.commands.setTextSelection(paraStart + targetOffsetInPara);

      const applied = applyNoteTaskSyncPatch(editor, {
        noteId: "01NOTE_CAL",
        uid: "01BEFORE@flownotes.local",
        newUid: "01BEFORE_SPLIT@flownotes.local",
        summary: "Título mucho más largo actualizado",
        checked: true,
      });
      expect(applied).toBe(true);

      const afterFrom = editor.state.selection.from;
      const textBeforeCursor = editor.state.doc.textBetween(
        editor.state.selection.$from.start(),
        afterFrom
      );
      expect(textBeforeCursor).toBe("Párrafo ");
      expect(editor.state.selection.$from.parent.textContent).toBe(
        "Párrafo posterior editable"
      );

      const md = tipTapDocToMarkdown(editor.getJSON());
      expect(md).toBe(
        "- [x] Título mucho más largo actualizado <!-- fn-cal:01BEFORE_SPLIT@flownotes.local -->\n\nPárrafo posterior editable"
      );
      editor.destroy();
    });

    it("preserves bold marks and live WikiLink nodes when applyNoteTaskSyncPatch updates checked or markdown summary", () => {
      const editor = new Editor({
        extensions: [
          StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
          TaskList,
          CalendarTaskItem.configure({ nested: true, allowCalendarBlocks: true }),
          CalendarEventEmbedNode,
          WikiLinkNode,
        ],
        content: markdownToTipTapDoc(
          "- [x] **Entregar** lab con [[Guia]] <!-- fn-cal:01RICH@flownotes.local -->\n\nSiguiente párrafo"
        ),
      });

      // Toggle checked only; raw markdown summary matches existing serialized inline markdown
      const toggled = applyNoteTaskSyncPatch(editor, {
        noteId: "01NOTE_CAL",
        uid: "01RICH@flownotes.local",
        newUid: null,
        summary: "**Entregar** lab con [[Guia]]",
        checked: false,
      });
      expect(toggled).toBe(true);

      let hasBold = false;
      let wikiLinkTarget: string | null = null;
      editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((m) => m.type.name === "bold")) {
          hasBold = true;
        }
        if (node.type.name === "wikiLink") {
          wikiLinkTarget = node.attrs.target;
        }
        return true;
      });
      expect(hasBold).toBe(true);
      expect(wikiLinkTarget).toBe("Guia");
      expect(tipTapDocToMarkdown(editor.getJSON())).toBe(
        "- [ ] **Entregar** lab con [[Guia]] <!-- fn-cal:01RICH@flownotes.local -->\n\nSiguiente párrafo"
      );

      // Update summary with raw markdown: must parse back to bold + live wikiLink node
      const renamed = applyNoteTaskSyncPatch(editor, {
        noteId: "01NOTE_CAL",
        uid: "01RICH@flownotes.local",
        newUid: null,
        summary: "**Revisar** informe con [[Rubrica]]",
        checked: false,
      });
      expect(renamed).toBe(true);

      hasBold = false;
      wikiLinkTarget = null;
      editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((m) => m.type.name === "bold")) {
          hasBold = true;
        }
        if (node.type.name === "wikiLink") {
          wikiLinkTarget = node.attrs.target;
        }
        return true;
      });
      expect(hasBold).toBe(true);
      expect(wikiLinkTarget).toBe("Rubrica");
      expect(tipTapDocToMarkdown(editor.getJSON())).toBe(
        "- [ ] **Revisar** informe con [[Rubrica]] <!-- fn-cal:01RICH@flownotes.local -->\n\nSiguiente párrafo"
      );
      editor.destroy();
    });

    it("strips calUid recursively when BlockHandle duplicates a taskList or taskItem while keeping the original", () => {
      const editor = new Editor({
        extensions: [
          StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
          TaskList,
          CalendarTaskItem.configure({ nested: true, allowCalendarBlocks: true }),
          CalendarEventEmbedNode,
          WikiLinkNode,
        ],
        content: markdownToTipTapDoc(
          "- [ ] Tarea original <!-- fn-cal:01ORIG_TASK@flownotes.local -->"
        ),
      });

      const taskListNode = editor.state.doc.firstChild!;
      expect(taskListNode.type.name).toBe("taskList");
      const containerEl = document.createElement("div");
      const containerRef = { current: containerEl };
      render(<BlockHandle editor={editor} containerRef={containerRef} />);

      const cloned = stripCalendarUidsFromJson(
        taskListNode.toJSON() as Record<string, unknown>
      );
      editor
        .chain()
        .focus()
        .insertContentAt(taskListNode.nodeSize, cloned)
        .run();

      const taskItems: Array<{ text: string; calUid: string | null }> = [];
      editor.state.doc.descendants((node) => {
        if (node.type.name === "taskItem") {
          taskItems.push({
            text: node.textContent,
            calUid: node.attrs.calUid ?? null,
          });
        }
        return true;
      });
      expect(taskItems).toEqual([
        { text: "Tarea original", calUid: "01ORIG_TASK@flownotes.local" },
        { text: "Tarea original", calUid: null },
      ]);
      // Also verify standalone taskItem duplication strips calUid directly
      const singleTask = stripCalendarUidsFromJson(
        taskListNode.firstChild!.toJSON() as Record<string, unknown>
      );
      expect((singleTask.attrs as Record<string, unknown>).calUid).toBeNull();
      editor.destroy();
    });
  });

  describe("Pre-Flight Ruling PF-2: allowCalendarBlocks={false}", () => {
    it("hides /tarea, /evento, and the 📅 hover scheduling button inside bodyOnly mode", async () => {
      render(
        <NotionEditor
          bodyOnly
          allowCalendarBlocks={false}
          initialBody="- [ ] Subtarea del evento"
          onBodyChange={() => {}}
        />
      );

      await waitFor(() => {
        expect(screen.getByText("Subtarea del evento")).toBeInTheDocument();
      });
      expect(
        screen.queryByRole("button", {
          name: ES.calendar.editor.scheduleButtonLabel,
        })
      ).not.toBeInTheDocument();
      expect(
        filterSlashItems("tarea", { allowCalendarBlocks: false }).some(
          (i) => i.id === "calendarTask"
        )
      ).toBe(false);
      expect(
        filterSlashItems("evento", { allowCalendarBlocks: false }).some(
          (i) => i.id === "calendarEvent"
        )
      ).toBe(false);
      // [[WikiLinks]] stay active in bodyOnly mode
      expect(
        createWikiLinkSuggestionExtension({
          onStateChange: () => {},
          getKeyDownHandler: () => null,
        }).name
      ).toBe("wikiLinkSuggestion");
      expect(WIKI_LINK_PLUGIN_KEY).toBeTruthy();
    });
  });

  describe("BacklinksPanel calendar links subsection", () => {
    it("renders linked events and tasks, refreshes on calendar://changed, and opens Side Peek on click", async () => {
      const evt = makeSummary({
        uid: "01EVT_BL@flownotes.local",
        kind: "vevent",
        summary: "Clase Magistral",
      });
      const task = makeSummary({
        uid: "01TASK_BL@flownotes.local",
        kind: "vtodo",
        summary: "Leer capítulo 3",
        due: "2026-12-27",
        dtstart: null,
        isRecurring: true,
      });
      mocks.getNoteCalendarItems.mockResolvedValue({
        noteId: "01NOTE_CAL",
        events: [evt],
        tasks: [task],
        linked: [],
      });

      render(<BacklinksPanel noteId="01NOTE_CAL" />);

      expect(
        await screen.findByText(ES.editor.backlinksCalendarTitle)
      ).toBeInTheDocument();
      const evtBtn = await screen.findByRole("button", {
        name: /Clase Magistral/,
      });
      const taskBtn = await screen.findByRole("button", {
        name: /Leer capítulo 3/,
      });
      expect(evtBtn).toBeInTheDocument();
      expect(taskBtn).toBeInTheDocument();

      fireEvent.click(evtBtn);
      expect(useTabsStore.getState().sidePeek).toEqual({
        kind: "calendarItem",
        uid: evt.uid,
        title: evt.summary,
      });

      // Refresh on calendar://changed
      const updatedEvt = makeSummary({
        uid: "01EVT_BL@flownotes.local",
        summary: "Clase Magistral Editada",
      });
      mocks.getNoteCalendarItems.mockResolvedValue({
        noteId: "01NOTE_CAL",
        events: [updatedEvt],
        tasks: [task],
        linked: [],
      });
      await act(async () => {
        for (const listener of mocks.calendarChangeListeners) {
          listener({
            kind: "modified",
            calendarId: "cal-personal",
            uid: updatedEvt.uid,
            relPath: ".flownotes/calendar/personal/01EVT_BL.ics",
          });
        }
      });

      expect(
        await screen.findByRole("button", { name: /Clase Magistral Editada/ })
      ).toBeInTheDocument();
    });
  });
});
