import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MoveResult,
  NoteDocument,
  NoteTaskSyncPatch,
  RenameResult,
} from "../../lib/types";

const mocks = vi.hoisted(() => ({
  getAppConfig: vi.fn(),
  updateAppConfig: vi.fn(),
  selectOrCreateVault: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
  saveTags: vi.fn(),
  readNote: vi.fn(),
  saveNote: vi.fn(),
  createNote: vi.fn(),
  createFolder: vi.fn(),
  renameNode: vi.fn(),
  moveNode: vi.fn(),
  moveToTrash: vi.fn(),
}));

vi.mock("../../lib/ipc", () => ({
  api: mocks,
}));

import { useWorkspaceStore } from "../workspaceStore";

function makeDoc(id: string, relPath: string, title: string, body: string): NoteDocument {
  return {
    meta: {
      id,
      relPath,
      title,
      icon: null,
      cover: null,
      tags: [],
      favorite: false,
      fullWidth: false,
      fontStyle: "sans",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    },
    body,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("workspaceStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getVaultTree.mockResolvedValue([]);
    mocks.listRecentNotes.mockResolvedValue([]);
    mocks.listFavorites.mockResolvedValue([]);
    mocks.listTags.mockResolvedValue([]);
    useWorkspaceStore.setState({
      vault: null,
      config: null,
      tree: [],
      recents: [],
      favorites: [],
      tags: [],
      activeNote: null,
      isLoading: false,
      isSaving: false,
      isDirty: false,
      externalConflict: false,
      error: null,
      toasts: [],
    });
  });

  it("reloads active note on renameNode when active note is in rewrittenNotes and clean", async () => {
    const original = makeDoc("01SRC", "Indice.md", "Indice", "Ver [[Old]]");
    const rewritten = makeDoc("01SRC", "Indice.md", "Indice", "Ver [[New]]");
    useWorkspaceStore.setState({ activeNote: original, isDirty: false });

    const renameResult: RenameResult = {
      node: {
        id: "01TARGET",
        name: "New",
        relPath: "New.md",
        isFolder: false,
        icon: null,
        favorite: false,
        children: [],
      },
      updatedRelPath: "New.md",
      updatedTitle: "New",
      rewrittenNotes: ["Indice.md"],
    };
    mocks.renameNode.mockResolvedValue(renameResult);
    mocks.readNote.mockResolvedValue(rewritten);

    await useWorkspaceStore.getState().renameNode("Old.md", "New", true);

    expect(mocks.readNote).toHaveBeenCalledWith("01SRC");
    expect(useWorkspaceStore.getState().activeNote?.body).toBe("Ver [[New]]");
    expect(useWorkspaceStore.getState().externalConflict).toBe(false);
  });

  it("flags externalConflict on renameNode when active note is dirty and in rewrittenNotes", async () => {
    const original = makeDoc("01SRC", "Indice.md", "Indice", "Borrador [[Old]]");
    useWorkspaceStore.setState({ activeNote: original, isDirty: true });

    mocks.renameNode.mockResolvedValue({
      node: {
        id: "01TARGET",
        name: "New",
        relPath: "New.md",
        isFolder: false,
        icon: null,
        favorite: false,
        children: [],
      },
      updatedRelPath: "New.md",
      updatedTitle: "New",
      rewrittenNotes: ["Indice.md"],
    } satisfies RenameResult);

    await useWorkspaceStore.getState().renameNode("Old.md", "New", true);

    expect(mocks.readNote).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().activeNote?.body).toBe("Borrador [[Old]]");
    expect(useWorkspaceStore.getState().externalConflict).toBe(true);
  });

  it("reloads active note on moveNode when active note is in rewrittenNotes (clean vs dirty)", async () => {
    const original = makeDoc("01SRC", "Indice.md", "Indice", "Ver [[Curso/Clase]]");
    const rewritten = makeDoc("01SRC", "Indice.md", "Indice", "Ver [[Archivo/Clase]]");
    useWorkspaceStore.setState({ activeNote: original, isDirty: false });

    const moveResult: MoveResult = {
      node: {
        id: "01MOVED",
        name: "Clase",
        relPath: "Archivo/Clase.md",
        isFolder: false,
        icon: null,
        favorite: false,
        children: [],
      },
      rewrittenNotes: ["Indice.md"],
    };
    mocks.moveNode.mockResolvedValue(moveResult);
    mocks.readNote.mockResolvedValue(rewritten);

    await useWorkspaceStore.getState().moveNode("Curso/Clase.md", "Archivo", true);
    expect(mocks.readNote).toHaveBeenCalledWith("01SRC");
    expect(useWorkspaceStore.getState().activeNote?.body).toBe("Ver [[Archivo/Clase]]");
    expect(useWorkspaceStore.getState().externalConflict).toBe(false);

    mocks.readNote.mockClear();
    useWorkspaceStore.setState({ activeNote: original, isDirty: true, externalConflict: false });
    await useWorkspaceStore.getState().moveNode("Curso/Clase.md", "Archivo", true);
    expect(mocks.readNote).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().externalConflict).toBe(true);
  });

  it("cancels in-flight openNote when setActiveNote, createNote, openVault or moveToTrash runs", async () => {
    const noteA = makeDoc("01A", "A.md", "A", "Body A");
    const noteB = makeDoc("01B", "B.md", "B", "Body B");
    const noteCreated = makeDoc("01NEW", "New.md", "New", "Body New");

    // 1. setActiveNote
    const d1 = deferred<NoteDocument>();
    mocks.readNote.mockReturnValueOnce(d1.promise);
    const p1 = useWorkspaceStore.getState().openNote("01A");
    useWorkspaceStore.getState().setActiveNote(noteB);
    d1.resolve(noteA);
    await p1;
    expect(useWorkspaceStore.getState().activeNote).toEqual(noteB);
    expect(useWorkspaceStore.getState().isLoading).toBe(false);

    // 2. createNote
    const d2 = deferred<NoteDocument>();
    mocks.readNote.mockReturnValueOnce(d2.promise);
    mocks.createNote.mockResolvedValueOnce(noteCreated);
    const p2 = useWorkspaceStore.getState().openNote("01A");
    await useWorkspaceStore.getState().createNote("", "New");
    d2.resolve(noteA);
    await p2;
    expect(useWorkspaceStore.getState().activeNote).toEqual(noteCreated);
    expect(useWorkspaceStore.getState().isLoading).toBe(false);

    // 3. openVault
    const d3 = deferred<NoteDocument>();
    mocks.readNote.mockReturnValueOnce(d3.promise);
    mocks.selectOrCreateVault.mockResolvedValueOnce({
      name: "Vault2",
      path: "/tmp/vault2",
      noteCount: 0,
      needsRebuild: false,
    });
    const p3 = useWorkspaceStore.getState().openNote("01A");
    await useWorkspaceStore.getState().openVault("/tmp/vault2");
    d3.resolve(noteA);
    await p3;
    expect(useWorkspaceStore.getState().activeNote).toBeNull();
    expect(useWorkspaceStore.getState().isLoading).toBe(false);

    // 4. moveToTrash clearing activeNote
    useWorkspaceStore.setState({ activeNote: noteB, isDirty: false });
    const d4 = deferred<NoteDocument>();
    mocks.readNote.mockReturnValueOnce(d4.promise);
    mocks.moveToTrash.mockResolvedValueOnce({
      id: "trash-1",
      kind: "note",
      name: "B",
      originalRelPath: "B.md",
      deletedAt: "2026-12-20T00:00:00Z",
    });
    const p4 = useWorkspaceStore.getState().openNote("01A");
    await useWorkspaceStore.getState().moveToTrash("note", "01B");
    d4.resolve(noteA);
    await p4;
    expect(useWorkspaceStore.getState().activeNote).toBeNull();
    expect(useWorkspaceStore.getState().isLoading).toBe(false);
  });

  it("clears sidebar state immediately on openVault, skips mismatched vaultEpoch saves, and guards handleVaultChanged", async () => {
    const noteA = makeDoc("01A", "A.md", "A", "Body A");
    useWorkspaceStore.setState({
      vault: {
        name: "Vault1",
        path: "/tmp/vault1",
        noteCount: 1,
        needsRebuild: false,
      },
      tree: [
        {
          id: "01A",
          name: "A",
          relPath: "A.md",
          isFolder: false,
          icon: null,
          favorite: false,
          children: [],
        },
      ],
      recents: [noteA.meta],
      favorites: [noteA.meta],
      tags: [{ id: "t1", name: "Tag1", color: "blue" }],
      activeNote: noteA,
      isDirty: false,
    });

    // openVault clears tree/recents/favorites/tags BEFORE selectOrCreateVault resolves
    const dVault = deferred<{
      name: string;
      path: string;
      noteCount: number;
      needsRebuild: boolean;
    }>();
    mocks.selectOrCreateVault.mockReturnValueOnce(dVault.promise);
    const epochBefore = useWorkspaceStore.getState().vaultEpoch;
    const openPromise = useWorkspaceStore.getState().openVault("/tmp/vault2");

    expect(useWorkspaceStore.getState().tree).toEqual([]);
    expect(useWorkspaceStore.getState().recents).toEqual([]);
    expect(useWorkspaceStore.getState().favorites).toEqual([]);
    expect(useWorkspaceStore.getState().tags).toEqual([]);
    expect(useWorkspaceStore.getState().vaultEpoch).toBe(epochBefore + 1);

    // Mismatched expectedVaultEpoch skips saveNote IPC
    const skipped = await useWorkspaceStore.getState().saveActiveNote({
      snapshot: noteA,
      expectedVaultEpoch: epochBefore,
    });
    expect(skipped).toBeNull();
    expect(mocks.saveNote).not.toHaveBeenCalled();

    dVault.resolve({
      name: "Vault2",
      path: "/tmp/vault2",
      noteCount: 0,
      needsRebuild: false,
    });
    await openPromise;

    // handleVaultChanged ignores stale readNote when vaultEpoch or openNoteSeq changes mid-flight
    const noteB = makeDoc("01B", "B.md", "B", "Old B");
    const staleB = makeDoc("01B", "B.md", "B", "Stale B");
    const newerB = makeDoc("01B", "B.md", "B", "Newer B");
    useWorkspaceStore.setState({ activeNote: noteB, isDirty: false });
    const dRead = deferred<NoteDocument>();
    mocks.readNote.mockReturnValueOnce(dRead.promise);

    const watcherPromise = useWorkspaceStore.getState().handleVaultChanged([
      { kind: "modified", relPath: "B.md", noteId: "01B" },
    ]);
    await vi.waitFor(() => {
      expect(mocks.readNote).toHaveBeenCalledTimes(1);
    });
    useWorkspaceStore.getState().setActiveNote(newerB);
    dRead.resolve(staleB);
    await watcherPromise;
    expect(useWorkspaceStore.getState().activeNote?.body).toBe("Newer B");

    // Also ignores stale refreshSidebar if vaultEpoch changed during handleVaultChanged
    const dTree = deferred<never[]>();
    mocks.getVaultTree.mockReturnValueOnce(dTree.promise);
    const watcherPromise2 = useWorkspaceStore.getState().handleVaultChanged([
      { kind: "modified", relPath: "B.md", noteId: "01B" },
    ]);
    useWorkspaceStore.getState().cancelPendingFlushes();
    dTree.resolve([]);
    await watcherPromise2;
    expect(mocks.readNote).toHaveBeenCalledTimes(1);
  });

  it("saveActiveNote consumes SaveNoteResult, updates activeNote with result.note, and notifies calendarSyncPatches listeners", async () => {
    const initial = makeDoc(
      "01CAL",
      "Tareas.md",
      "Tareas",
      "- [x] Revisar diario <!-- fn-cal:uid-1 -->\n"
    );
    const normalized = makeDoc(
      "01CAL",
      "Tareas.md",
      "Tareas",
      "- [ ] Revisar diario <!-- fn-cal:uid-1 -->\n"
    );
    normalized.meta.updatedAt = "2026-12-22T12:00:00Z";
    const patch: NoteTaskSyncPatch = {
      noteId: "01CAL",
      uid: "uid-1",
      newUid: null,
      summary: "Revisar diario",
      checked: false,
    };

    const received: NoteTaskSyncPatch[][] = [];
    const unsubscribe = useWorkspaceStore
      .getState()
      .onCalendarSyncPatches((patches) => {
        received.push(patches);
      });

    useWorkspaceStore.setState({
      activeNote: initial,
      isDirty: true,
      lastCalendarSyncPatches: [],
    });
    mocks.saveNote.mockResolvedValueOnce({
      note: normalized,
      calendarSyncPatches: [patch],
    });

    const savedMeta = await useWorkspaceStore.getState().saveActiveNote();

    expect(savedMeta).toEqual(normalized.meta);
    expect(useWorkspaceStore.getState().activeNote).toEqual(normalized);
    expect(useWorkspaceStore.getState().lastCalendarSyncPatches).toEqual([patch]);
    expect(received).toEqual([[patch]]);

    unsubscribe();
    useWorkspaceStore.getState().clearCalendarSyncPatches();
    expect(useWorkspaceStore.getState().lastCalendarSyncPatches).toEqual([]);
  });

  it("ignores dirty handleVaultChanged echo when contentHash matches and flags conflict when it diverges", async () => {
    const doc = {
      ...makeDoc("01HASH", "Nota.md", "Nota", "Borrador local"),
      contentHash: "hash-v1",
    };
    useWorkspaceStore.setState({ activeNote: doc, isDirty: true, externalConflict: false });

    mocks.readNote.mockResolvedValueOnce({ ...doc, contentHash: "hash-v1" });
    await useWorkspaceStore.getState().handleVaultChanged([
      { kind: "modified", relPath: "Nota.md", noteId: "01HASH" },
    ]);
    expect(useWorkspaceStore.getState().externalConflict).toBe(false);

    mocks.readNote.mockResolvedValueOnce({
      ...doc,
      body: "Cambio externo real",
      contentHash: "hash-external",
    });
    await useWorkspaceStore.getState().handleVaultChanged([
      { kind: "modified", relPath: "Nota.md", noteId: "01HASH" },
    ]);
    expect(useWorkspaceStore.getState().externalConflict).toBe(true);
  });

  it("updates activeNote.contentHash on renameNode and advances ownHashTransitions via applyInternalContentHash", async () => {
    const initial = {
      ...makeDoc("01REN", "Vieja.md", "Vieja", "Contenido"),
      contentHash: "hash-1",
    };
    useWorkspaceStore.setState({ activeNote: initial, isDirty: false });

    mocks.renameNode.mockResolvedValueOnce({
      node: {
        id: "01REN",
        name: "Nueva",
        relPath: "Nueva.md",
        isFolder: false,
        icon: null,
        favorite: false,
        children: [],
      },
      updatedRelPath: "Nueva.md",
      updatedTitle: "Nueva",
      rewrittenNotes: [],
      updatedContentHash: "hash-2",
    } satisfies RenameResult);

    await useWorkspaceStore.getState().renameNode("Vieja.md", "Nueva", true);
    expect(useWorkspaceStore.getState().activeNote?.contentHash).toBe("hash-2");

    // Simulate a background task patch updating disk hash from hash-2 -> hash-3,
    // followed by a queued save carrying the older snapshot hash-2.
    useWorkspaceStore.getState().applyInternalContentHash("01REN", "hash-3");
    expect(useWorkspaceStore.getState().activeNote?.contentHash).toBe("hash-3");

    const queuedSnapshot = {
      ...useWorkspaceStore.getState().activeNote!,
      contentHash: "hash-2",
      body: "Contenido editado",
    };
    mocks.saveNote.mockResolvedValueOnce({
      note: { ...queuedSnapshot, contentHash: "hash-4" },
      calendarSyncPatches: [],
    });

    await useWorkspaceStore.getState().saveActiveNote({ snapshot: queuedSnapshot });
    expect(mocks.saveNote).toHaveBeenCalledWith(
      expect.objectContaining({ expectedContentHash: "hash-3" })
    );
  });
});
