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
  AppConfig,
  HistorySnapshotMeta,
  NoteDocument,
  TagDef,
  TrashEntry,
  VaultSummary,
} from "../../../lib/types";
import { useCalendarStore } from "../../../stores/calendarStore";
import { useTabsStore } from "../../../stores/tabsStore";
import { useThemeStore } from "../../../stores/themeStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  getDesktopPlatform: vi.fn().mockResolvedValue("macos"),
  listTrash: vi.fn(),
  restoreTrashEntry: vi.fn(),
  purgeTrashEntry: vi.fn(),
  exportVaultZip: vi.fn(),
  listNoteHistory: vi.fn(),
  readHistorySnapshot: vi.fn(),
  restoreNoteHistory: vi.fn(),
  listTags: vi.fn(),
  saveTags: vi.fn(),
  updateAppConfig: vi.fn(),
  selectOrCreateVault: vi.fn(),
  getAppConfig: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  readNote: vi.fn(),
  saveNote: vi.fn(),
  listCalendars: vi.fn(),
  listCalendarOccurrences: vi.fn(),
  listUnscheduledTasks: vi.fn(),
  listOverdueTasks: vi.fn(),
  updateCalendarPreferences: vi.fn(),
  openDialog: vi.fn(),
  saveDialog: vi.fn(),
}));

vi.mock("../../../lib/ipc", () => ({
  api: mocks,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...args: unknown[]) => mocks.openDialog(...args),
  save: (...args: unknown[]) => mocks.saveDialog(...args),
}));

import { HistoryDrawer } from "../../editor/HistoryDrawer";
import { SettingsModal } from "../SettingsModal";
import { TrashView } from "../TrashView";

const SAMPLE_CONFIG: AppConfig = {
  activeVaultPath: "/Users/tester/Documents/FlowNotes",
  recentVaults: ["/Users/tester/Documents/FlowNotes"],
  theme: "light",
  sidebarCollapsed: false,
  backupRetentionDays: 14,
  backupsDir: null,
};

const SAMPLE_VAULT: VaultSummary = {
  name: "FlowNotes",
  path: "/Users/tester/Documents/FlowNotes",
  noteCount: 12,
  needsRebuild: false,
};

const SAMPLE_NOTE: NoteDocument = {
  meta: {
    id: "01NOTE1",
    relPath: "Docencia/Clase 01.md",
    title: "Clase 01",
    icon: "📘",
    cover: null,
    tags: [],
    favorite: false,
    fullWidth: false,
    fontStyle: "sans",
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-20T01:00:00Z",
  },
  body: "Contenido actual",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getVaultTree.mockResolvedValue([]);
  mocks.listRecentNotes.mockResolvedValue([]);
  mocks.listFavorites.mockResolvedValue([]);
  mocks.listTags.mockResolvedValue([]);
  mocks.listCalendars.mockResolvedValue({
    version: 1,
    defaultTimezone: "America/Mexico_City",
    displayTimezone: null,
    weekStartsOn: "monday",
    calendars: [],
  });
  mocks.listCalendarOccurrences.mockResolvedValue([]);
  mocks.listUnscheduledTasks.mockResolvedValue([]);
  mocks.listOverdueTasks.mockResolvedValue([]);
  useCalendarStore.getState().resetForVaultChange();
  mocks.getAppConfig.mockResolvedValue(SAMPLE_CONFIG);
  mocks.exportVaultZip.mockResolvedValue(4096);

  useThemeStore.setState({ mode: "light", resolvedTheme: "light" });
  useTabsStore.setState({
    tabs: [],
    activeTabId: null,
    sidePeek: null,
  });
  useWorkspaceStore.setState({
    vault: SAMPLE_VAULT,
    config: SAMPLE_CONFIG,
    tree: [],
    recents: [],
    favorites: [],
    tags: [],
    activeNote: SAMPLE_NOTE,
    isLoading: false,
    isSaving: false,
    isDirty: false,
    externalConflict: false,
    error: null,
    toasts: [],
  });
});

afterEach(() => {
  cleanup();
});

describe("SafetyViews", () => {
  it("TrashView displays original path and restores entry on button click", async () => {
    const entries: TrashEntry[] = [
      {
        id: "trash-1",
        kind: "note",
        name: "Borrador.md",
        originalRelPath: "Proyectos/Borrador.md",
        deletedAt: "2026-12-20T10:00:00Z",
      },
    ];
    mocks.listTrash.mockResolvedValue(entries);
    mocks.restoreTrashEntry.mockResolvedValue("Proyectos/Borrador.md");

    render(<TrashView isOpen={true} onClose={vi.fn()} />);

    expect(
      await screen.findByText(/Proyectos\/Borrador\.md/)
    ).toBeInTheDocument();

    const restoreBtn = screen.getByRole("button", { name: ES.trash.restore });
    fireEvent.click(restoreBtn);

    await waitFor(() => {
      expect(mocks.restoreTrashEntry).toHaveBeenCalledWith("trash-1");
      expect(mocks.getVaultTree).toHaveBeenCalled();
    });
  });

  it("TrashView requires confirmation before permanently purging an entry", async () => {
    const entries: TrashEntry[] = [
      {
        id: "trash-2",
        kind: "folder",
        name: "Archivo",
        originalRelPath: "Archivo",
        deletedAt: "2026-12-20T10:00:00Z",
      },
    ];
    mocks.listTrash.mockResolvedValue(entries);
    mocks.purgeTrashEntry.mockResolvedValue(undefined);

    render(<TrashView isOpen={true} onClose={vi.fn()} />);

    const deleteBtn = await screen.findByRole("button", {
      name: ES.trash.deleteForever,
    });
    fireEvent.click(deleteBtn);

    expect(mocks.purgeTrashEntry).not.toHaveBeenCalled();
    expect(screen.getByText(ES.trash.confirmPurgeMessage)).toBeInTheDocument();

    const confirmBtn = screen.getByRole("button", { name: ES.common.confirm });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mocks.purgeTrashEntry).toHaveBeenCalledWith("trash-2");
    });
  });

  it("SettingsModal exports vault zip on demand and updates theme and pastel tags", async () => {
    const initialTags: TagDef[] = [
      { id: "tag-docencia", name: "Docencia", color: "blue" },
    ];
    mocks.listTags.mockResolvedValue(initialTags);
    mocks.updateAppConfig.mockImplementation(async (patch) => {
      const current = useWorkspaceStore.getState().config ?? SAMPLE_CONFIG;
      return {
        ...current,
        ...patch,
      };
    });
    mocks.saveTags.mockResolvedValue(undefined);
    mocks.saveDialog.mockResolvedValue("/Users/tester/Desktop/flownotes-backup.zip");
    mocks.exportVaultZip.mockResolvedValue(2048);

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    await screen.findByDisplayValue("Docencia");

    fireEvent.click(
      screen.getByRole("button", { name: ES.settings.themeDark })
    );
    await waitFor(() => {
      expect(mocks.updateAppConfig).toHaveBeenCalledWith({ theme: "dark" });
    });

    fireEvent.click(
      screen.getByRole("button", { name: ES.settings.exportZip.action })
    );
    await waitFor(() => {
      expect(mocks.saveDialog).toHaveBeenCalled();
      expect(mocks.exportVaultZip).toHaveBeenCalledWith(
        "/Users/tester/Desktop/flownotes-backup.zip"
      );
    });
    expect(
      useWorkspaceStore
        .getState()
        .toasts.some((t) => t.message === ES.settings.exportZip.successToast("2.0 KB") || t.message.startsWith("Copia exportada"))
    ).toBe(true);

    const newTagInput = screen.getByPlaceholderText(
      ES.settings.tagNamePlaceholder
    );
    fireEvent.change(newTagInput, { target: { value: "Investigación" } });
    fireEvent.click(screen.getByRole("button", { name: ES.settings.addTag }));

    fireEvent.click(screen.getByRole("button", { name: ES.settings.saveTags }));

    await waitFor(() => {
      expect(mocks.saveTags).toHaveBeenCalledWith([
        { id: "tag-docencia", name: "Docencia", color: "blue" },
        expect.objectContaining({ name: "Investigación" }),
      ]);
    });
    expect(
      useWorkspaceStore
        .getState()
        .toasts.some((t) => t.message === ES.settings.tagsSavedToast)
    ).toBe(true);
  });

  it("SettingsModal reloads new Vault tags on Vault switch, resets tabsStore, and avoids false success toast on saveTags failure", async () => {
    const vaultATags: TagDef[] = [
      { id: "tag-a", name: "TagVaultA", color: "green" },
    ];
    const vaultBTags: TagDef[] = [
      { id: "tag-b", name: "TagVaultB", color: "purple" },
    ];
    const vaultB: VaultSummary = {
      name: "VaultB",
      path: "/Users/tester/VaultB",
      noteCount: 3,
      needsRebuild: false,
    };

    useTabsStore.setState({
      tabs: [
        {
          id: "tab-note-1",
          kind: "note",
          title: "Nota de Vault A",
          noteId: "01VAULTA",
          relPath: "Nota.md",
          closable: true,
        },
      ],
      activeTabId: "tab-note-1",
      sidePeek: { kind: "note", noteId: "01VAULTA", title: "Nota de Vault A" },
    });

    mocks.listTags
      .mockResolvedValueOnce(vaultATags)
      .mockResolvedValue(vaultBTags);
    mocks.openDialog.mockResolvedValue("/Users/tester/VaultB");
    mocks.selectOrCreateVault.mockResolvedValue(vaultB);
    mocks.getAppConfig.mockResolvedValue({
      ...SAMPLE_CONFIG,
      activeVaultPath: "/Users/tester/VaultB",
    });
    mocks.saveTags.mockRejectedValue(new Error("Write failed"));

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    expect(await screen.findByDisplayValue("TagVaultA")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: ES.settings.changeVault })
    );

    expect(await screen.findByDisplayValue("TagVaultB")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("TagVaultA")).not.toBeInTheDocument();
    expect(useTabsStore.getState().tabs).toEqual([]);
    expect(useTabsStore.getState().activeTabId).toBeNull();
    expect(useTabsStore.getState().sidePeek).toBeNull();

    // Failed saveTags must NOT show tagsSavedToast
    fireEvent.click(screen.getByRole("button", { name: ES.settings.saveTags }));
    await waitFor(() => {
      expect(mocks.saveTags).toHaveBeenCalledWith(vaultBTags);
    });
    expect(
      useWorkspaceStore
        .getState()
        .toasts.some((t) => t.message === ES.settings.tagsSavedToast)
    ).toBe(false);
    expect(
      useWorkspaceStore.getState().toasts.some((t) => t.variant === "error")
    ).toBe(true);
  });

  it("HistoryDrawer lists snapshots, previews snapshot content, and restores selected version", async () => {
    const snapshots: HistorySnapshotMeta[] = [
      {
        id: "snap-1",
        noteId: "01NOTE1",
        createdAt: "2026-12-20T00:30:00Z",
        sizeBytes: 512,
      },
    ];
    const restoredDoc: NoteDocument = {
      ...SAMPLE_NOTE,
      body: "Contenido histórico restaurado",
    };

    mocks.listNoteHistory.mockResolvedValue(snapshots);
    mocks.readHistorySnapshot.mockResolvedValue(
      "---\nid: 01NOTE1\ntitle: Clase 01\n---\n\nContenido histórico restaurado"
    );
    mocks.restoreNoteHistory.mockResolvedValue(restoredDoc);

    render(<HistoryDrawer isOpen={true} onClose={vi.fn()} />);

    const snapshotBtn = await screen.findByRole("button", {
      name: /snap-1|2026|512/i,
    });
    fireEvent.click(snapshotBtn);

    await waitFor(() => {
      expect(mocks.readHistorySnapshot).toHaveBeenCalledWith(
        "01NOTE1",
        "snap-1"
      );
    });
    expect(
      await screen.findByText(/Contenido histórico restaurado/)
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: ES.history.restoreVersion })
    );

    await waitFor(() => {
      expect(mocks.restoreNoteHistory).toHaveBeenCalledWith(
        "01NOTE1",
        "snap-1"
      );
      expect(useWorkspaceStore.getState().activeNote?.body).toBe(
        "Contenido histórico restaurado"
      );
    });
  });

  it("HistoryDrawer ignores out-of-order snapshot previews and suppresses success toast when saveActiveNote fails", async () => {
    const snapshots: HistorySnapshotMeta[] = [
      {
        id: "snap-a",
        noteId: "01NOTE1",
        createdAt: "2026-12-20T00:30:00Z",
        sizeBytes: 100,
      },
      {
        id: "snap-b",
        noteId: "01NOTE1",
        createdAt: "2026-12-20T00:45:00Z",
        sizeBytes: 200,
      },
    ];

    let resolveSnapA!: (val: string) => void;
    let resolveSnapB!: (val: string) => void;
    mocks.listNoteHistory.mockResolvedValue(snapshots);
    mocks.readHistorySnapshot
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveSnapA = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveSnapB = resolve;
          })
      );
    mocks.saveNote.mockRejectedValue(new Error("Disk full"));

    render(<HistoryDrawer isOpen={true} onClose={vi.fn()} />);

    const btnA = await screen.findByRole("button", { name: /snap-a/i });
    const btnB = screen.getByRole("button", { name: /snap-b/i });

    fireEvent.click(btnA);
    fireEvent.click(btnB);

    await act(async () => {
      resolveSnapB("Contenido B más reciente");
      await Promise.resolve();
    });
    expect(
      await screen.findByText("Contenido B más reciente")
    ).toBeInTheDocument();

    // Slow response for A arrives later and must be ignored
    await act(async () => {
      resolveSnapA("Contenido A obsoleto");
      await Promise.resolve();
    });
    expect(screen.getByText("Contenido B más reciente")).toBeInTheDocument();
    expect(
      screen.queryByText("Contenido A obsoleto")
    ).not.toBeInTheDocument();

    // Manual snapshot failure must NOT emit snapshotSavedToast
    fireEvent.click(
      screen.getByRole("button", { name: ES.history.createSnapshot })
    );
    await waitFor(() => {
      expect(mocks.saveNote).toHaveBeenCalled();
    });
    expect(
      useWorkspaceStore
        .getState()
        .toasts.some((t) => t.message === ES.history.snapshotSavedToast)
    ).toBe(false);
  });

  it("SettingsModal disables Add Tag input and button while tags are loading", async () => {
    let resolveTags!: (tags: TagDef[]) => void;
    mocks.listTags.mockReturnValueOnce(
      new Promise<TagDef[]>((resolve) => {
        resolveTags = resolve;
      })
    );

    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const input = screen.getByPlaceholderText(ES.settings.tagNamePlaceholder);
    const addBtn = screen.getByRole("button", { name: ES.settings.addTag });
    expect(input).toBeDisabled();
    expect(addBtn).toBeDisabled();

    await act(async () => {
      resolveTags([{ id: "t1", name: "Cargada", color: "blue" }]);
      await Promise.resolve();
    });

    expect(await screen.findByDisplayValue("Cargada")).toBeInTheDocument();
    expect(input).not.toBeDisabled();
    fireEvent.change(input, { target: { value: "Nueva" } });
    expect(addBtn).not.toBeDisabled();
  });

  it("TrashView refreshes calendarStore when restoring a calendarItem entry", async () => {
    const refreshSpy = vi.spyOn(
      useCalendarStore.getState(),
      "refreshLoadedWindow"
    );
    const entries: TrashEntry[] = [
      {
        id: "trash-cal-1",
        kind: "calendarItem",
        name: "evt-1.ics",
        originalRelPath: ".flownotes/calendars/docencia/evt-1.ics",
        deletedAt: "2026-12-20T10:00:00Z",
      },
    ];
    mocks.listTrash.mockResolvedValue(entries);
    mocks.restoreTrashEntry.mockResolvedValue(
      ".flownotes/calendars/docencia/evt-1.ics"
    );

    render(<TrashView isOpen={true} onClose={vi.fn()} />);

    expect(
      await screen.findByText(/\.flownotes\/calendars\/docencia\/evt-1\.ics/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: ES.trash.restore }));

    await waitFor(() => {
      expect(mocks.restoreTrashEntry).toHaveBeenCalledWith("trash-cal-1");
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });
    refreshSpy.mockRestore();
  });
});
