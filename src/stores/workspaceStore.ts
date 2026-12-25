import { useCalendarStore } from "./calendarStore";
import { create } from "zustand";
import { ES } from "../i18n/es";
import { api } from "../lib/ipc";
import type {
  AppConfig,
  MoveResult,
  NoteDocument,
  NoteMeta,
  NoteTaskSyncPatch,
  RenameResult,
  SaveNoteInput,
  TagDef,
  TrashEntry,
  TrashKind,
  TreeNode,
  UpdateAppConfigInput,
  VaultChangeEvent,
  VaultSummary,
} from "../lib/types";

export type ToastVariant = "info" | "success" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  message: string;
  variant: ToastVariant;
  action?: ToastAction;
}

let toastSeq = 1;
let openNoteSeq = 0;
// Serialize guarded writes to a note so a debounced save does not race its own
// predecessor's content revision.
const saveTails = new Map<string, Promise<void>>();
const ownHashTransitions = new Map<string, Map<string, string>>();
function saveKey(epoch: number, noteId: string): string {
  return `${epoch}:${noteId}`;
}
function advanceOwnHash(key: string, hash: string): string {
  const transitions = ownHashTransitions.get(key);
  const visited = new Set<string>();
  while (transitions?.has(hash) && !visited.has(hash)) {
    visited.add(hash);
    hash = transitions.get(hash)!;
  }
  return hash;
}
function recordOwnHashTransition(key: string, fromHash: string, toHash: string): void {
  if (!fromHash || !toHash || fromHash === toHash) return;
  const transitions = ownHashTransitions.get(key) ?? new Map<string, string>();
  transitions.set(fromHash, toHash);
  if (transitions.size > 64) {
    const oldest = transitions.keys().next().value;
    if (oldest !== undefined) transitions.delete(oldest);
  }
  ownHashTransitions.set(key, transitions);
}
function isOwnKnownHash(key: string, currentHash: string, diskHash: string): boolean {
  return (
    diskHash === currentHash ||
    advanceOwnHash(key, diskHash) === advanceOwnHash(key, currentHash) ||
    advanceOwnHash(key, currentHash) === diskHash
  );
}
function isStaleContent(error: unknown): boolean {
  return /stale_content|stale revision|content.changed/i.test(typeof error === "string" ? error : error instanceof Error ? error.message : "");
}
const suppressedFlushNoteIds = new Set<string>();
const calendarSyncListeners = new Set<(patches: NoteTaskSyncPatch[]) => void>();

function matchesTrashTarget(
  note: NoteDocument,
  kind: TrashKind,
  targetIdOrPath: string
): boolean {
  const normCurrent = normalizeRelPath(note.meta.relPath);
  const normTarget = normalizeRelPath(targetIdOrPath);
  return (
    note.meta.id === targetIdOrPath ||
    normCurrent === normTarget ||
    (kind === "folder" && normCurrent.startsWith(`${normTarget}/`))
  );
}

function formatError(err: unknown): string {
  if (typeof err === "string" && err.trim().length > 0) return err;
  if (err instanceof Error && err.message.trim().length > 0) return err.message;
  return ES.errors.generic;
}

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
}

function remapMovedRelPath(
  currentRel: string,
  oldRoot: string,
  newRoot: string
): string | null {
  const normCurrent = normalizeRelPath(currentRel);
  const normOld = normalizeRelPath(oldRoot);
  const normNew = normalizeRelPath(newRoot);
  if (normCurrent === normOld) return normNew;
  const prefix = `${normOld}/`;
  if (normCurrent.startsWith(prefix)) {
    return `${normNew}/${normCurrent.slice(prefix.length)}`;
  }
  return null;
}

function buildSaveInput(
  doc: NoteDocument,
  forceSnapshot: boolean
): SaveNoteInput {
  return {
    noteId: doc.meta.id,
    relPath: doc.meta.relPath,
    title: doc.meta.title,
    icon: doc.meta.icon,
    cover: doc.meta.cover,
    tags: doc.meta.tags,
    favorite: doc.meta.favorite,
    fullWidth: doc.meta.fullWidth,
    fontStyle: doc.meta.fontStyle,
    body: doc.body,
    forceSnapshot,
    ...(doc.contentHash ? { expectedContentHash: doc.contentHash } : {}),
  };
}

function metaDraftMatches(a: NoteMeta, b: NoteMeta): boolean {
  return (
    a.title === b.title &&
    a.icon === b.icon &&
    a.cover === b.cover &&
    a.favorite === b.favorite &&
    a.fullWidth === b.fullWidth &&
    a.fontStyle === b.fontStyle &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, idx) => tag === b.tags[idx])
  );
}

async function syncActiveNoteIfRewritten(
  get: () => WorkspaceState,
  set: (partial: Partial<WorkspaceState>) => void,
  candidateNote: NoteDocument,
  candidateRelPaths: string[],
  rewrittenNotes: string[]
): Promise<void> {
  if (rewrittenNotes.length === 0) return;
  const rewrittenSet = new Set(rewrittenNotes.map(normalizeRelPath));
  const wasRewritten = candidateRelPaths.some((p) =>
    rewrittenSet.has(normalizeRelPath(p))
  );
  if (!wasRewritten) return;

  if (get().isDirty) {
    set({ externalConflict: true });
    return;
  }

  const seqBefore = openNoteSeq;
  const epochBefore = get().vaultEpoch;
  try {
    const latest = await api.readNote(candidateNote.meta.id);
    const stillActive = get().activeNote;
    if (
      epochBefore === get().vaultEpoch &&
      seqBefore === openNoteSeq &&
      stillActive &&
      stillActive.meta.id === candidateNote.meta.id
    ) {
      if (!get().isDirty) {
        set({ activeNote: latest, externalConflict: false });
      } else {
        set({ externalConflict: true });
      }
    }
  } catch (err) {
    if (epochBefore === get().vaultEpoch && seqBefore === openNoteSeq) {
      const message = formatError(err);
      set({ error: message, externalConflict: true });
    }
  }
}

interface WorkspaceState {
  vault: VaultSummary | null;
  vaultEpoch: number;
  config: AppConfig | null;
  tree: TreeNode[];
  recents: NoteMeta[];
  favorites: NoteMeta[];
  tags: TagDef[];
  activeNote: NoteDocument | null;
  isLoading: boolean;
  isSaving: boolean;
  isDirty: boolean;
  externalConflict: boolean;
  error: string | null;
  toasts: ToastItem[];
  lastCalendarSyncPatches: NoteTaskSyncPatch[];

  addToast: (
    message: string,
    variant?: ToastVariant,
    action?: ToastAction
  ) => string;
  dismissToast: (id: string) => void;
  clearError: () => void;
  onCalendarSyncPatches: (
    listener: (patches: NoteTaskSyncPatch[]) => void
  ) => () => void;
  clearCalendarSyncPatches: () => void;
  cancelPendingFlushes: () => number;
  isFlushSuppressed: (noteId: string) => boolean;
  setActiveNote: (doc: NoteDocument | null) => void;
  setDirty: (dirty: boolean) => void;
  setExternalConflict: (conflict: boolean) => void;
  updateActiveNoteDraft: (
    patch: Partial<NoteMeta> & { body?: string }
  ) => void;

  loadConfig: () => Promise<AppConfig | null>;
  updateConfig: (patch: UpdateAppConfigInput) => Promise<AppConfig | null>;
  openVault: (path: string) => Promise<VaultSummary | null>;
  refreshTree: () => Promise<TreeNode[]>;
  refreshRecents: (limit?: number) => Promise<NoteMeta[]>;
  refreshFavorites: () => Promise<NoteMeta[]>;
  refreshTags: () => Promise<TagDef[]>;
  refreshSidebar: () => Promise<void>;
  saveTags: (tags: TagDef[]) => Promise<boolean>;
  openNote: (noteId: string) => Promise<NoteDocument | null>;
  saveActiveNote: (options?: {
    forceSnapshot?: boolean;
    snapshot?: NoteDocument;
    expectedVaultEpoch?: number;
  }) => Promise<NoteMeta | null>;
  createNote: (parentRelPath: string, title: string) => Promise<NoteDocument | null>;
  createFolder: (parentRelPath: string, name: string) => Promise<TreeNode | null>;
  renameNode: (
    relPath: string,
    newName: string,
    updateLinks?: boolean
  ) => Promise<RenameResult | null>;
  moveNode: (
    relPath: string,
    newParentRelPath: string,
    updateLinks?: boolean
  ) => Promise<MoveResult | null>;
  moveToTrash: (
    kind: TrashKind,
    targetIdOrPath: string
  ) => Promise<TrashEntry | null>;
  reloadActiveNoteFromDisk: () => Promise<NoteDocument | null>;
  keepLocalChanges: () => void;
  applyInternalContentHash: (noteId: string, newContentHash: string) => void;
  handleVaultChanged: (events: VaultChangeEvent[]) => Promise<void>;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  vault: null,
  vaultEpoch: 0,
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
  lastCalendarSyncPatches: [],

  addToast(
    message: string,
    variant: ToastVariant = "info",
    action?: ToastAction
  ): string {
    const id = `toast-${toastSeq++}`;
    set((state) => ({
      toasts: [
        ...state.toasts,
        { id, message, variant, ...(action ? { action } : {}) },
      ],
    }));
    return id;
  },

  dismissToast(id: string) {
    set((state) => ({
      toasts: state.toasts.filter((toast) => toast.id !== id),
    }));
  },

  clearError() {
    set({ error: null });
  },

  onCalendarSyncPatches(
    listener: (patches: NoteTaskSyncPatch[]) => void
  ): () => void {
    calendarSyncListeners.add(listener);
    return () => {
      calendarSyncListeners.delete(listener);
    };
  },

  clearCalendarSyncPatches() {
    set({ lastCalendarSyncPatches: [] });
  },

  cancelPendingFlushes(): number {
    suppressedFlushNoteIds.clear();
    const nextEpoch = get().vaultEpoch + 1;
    set({ vaultEpoch: nextEpoch, lastCalendarSyncPatches: [] });
    return nextEpoch;
  },

  isFlushSuppressed(noteId: string): boolean {
    return suppressedFlushNoteIds.has(noteId);
  },

  setActiveNote(doc: NoteDocument | null) {
    openNoteSeq += 1;
    if (doc) {
      suppressedFlushNoteIds.delete(doc.meta.id);
    }
    set({
      activeNote: doc,
      isLoading: false,
      isDirty: false,
      externalConflict: false,
    });
  },

  setDirty(dirty: boolean) {
    set({ isDirty: dirty });
  },

  setExternalConflict(conflict: boolean) {
    set({ externalConflict: conflict });
  },

  updateActiveNoteDraft(patch: Partial<NoteMeta> & { body?: string }) {
    const current = get().activeNote;
    if (!current) return;
    const { body, ...metaPatch } = patch;
    set({
      activeNote: {
        ...current,
        meta: { ...current.meta, ...metaPatch },
        body: body !== undefined ? body : current.body,
      },
      isDirty: true,
    });
  },

  async loadConfig(): Promise<AppConfig | null> {
    try {
      const config = await api.getAppConfig();
      set({ config, error: null });
      return config;
    } catch (err) {
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    }
  },

  async updateConfig(patch: UpdateAppConfigInput): Promise<AppConfig | null> {
    try {
      const config = await api.updateAppConfig(patch);
      set({ config, error: null });
      return config;
    } catch (err) {
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    }
  },

  async openVault(path: string): Promise<VaultSummary | null> {
    const prevSidebar = {
      tree: get().tree,
      recents: get().recents,
      favorites: get().favorites,
      tags: get().tags,
    };
    const nextEpoch = get().vaultEpoch + 1;
    ownHashTransitions.clear();
    openNoteSeq += 1;
    suppressedFlushNoteIds.clear();
    set({
      vaultEpoch: nextEpoch,
      tree: [],
      recents: [],
      favorites: [],
      tags: [],
      lastCalendarSyncPatches: [],
      isLoading: true,
      error: null,
    });
    try {
      const vault = await api.selectOrCreateVault(path);
      if (nextEpoch !== get().vaultEpoch) return null;
      openNoteSeq += 1;
      set({
        vault,
        activeNote: null,
        isDirty: false,
        externalConflict: false,
      });
      await get().refreshSidebar();
      return vault;
    } catch (err) {
      if (nextEpoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ ...prevSidebar, error: message });
        get().addToast(message, "error");
      }
      return null;
    } finally {
      if (nextEpoch === get().vaultEpoch) {
        set({ isLoading: false });
      }
    }
  },

  async refreshTree(): Promise<TreeNode[]> {
    const epoch = get().vaultEpoch;
    try {
      const tree = await api.getVaultTree();
      if (epoch !== get().vaultEpoch) return get().tree;
      set({ tree });
      return tree;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
      }
      return get().tree;
    }
  },

  async refreshRecents(limit = 20): Promise<NoteMeta[]> {
    const epoch = get().vaultEpoch;
    try {
      const recents = await api.listRecentNotes(limit);
      if (epoch !== get().vaultEpoch) return get().recents;
      set({ recents });
      return recents;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
      }
      return get().recents;
    }
  },

  async refreshFavorites(): Promise<NoteMeta[]> {
    const epoch = get().vaultEpoch;
    try {
      const favorites = await api.listFavorites();
      if (epoch !== get().vaultEpoch) return get().favorites;
      set({ favorites });
      return favorites;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
      }
      return get().favorites;
    }
  },

  async refreshTags(): Promise<TagDef[]> {
    const epoch = get().vaultEpoch;
    try {
      const tags = await api.listTags();
      if (epoch !== get().vaultEpoch) return get().tags;
      set({ tags });
      return tags;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const message = formatError(err);
        set({ error: message });
      }
      return get().tags;
    }
  },

  async refreshSidebar(): Promise<void> {
    await Promise.all([
      get().refreshTree(),
      get().refreshRecents(),
      get().refreshFavorites(),
      get().refreshTags(),
    ]);
  },

  async saveTags(tags: TagDef[]): Promise<boolean> {
    try {
      await api.saveTags(tags);
      set({ tags, error: null });
      return true;
    } catch (err) {
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return false;
    }
  },

  async openNote(noteId: string): Promise<NoteDocument | null> {
    const seq = ++openNoteSeq;
    set({ isLoading: true, error: null });
    try {
      const doc = await api.readNote(noteId);
      if (seq !== openNoteSeq) return null;
      suppressedFlushNoteIds.delete(doc.meta.id);
      ownHashTransitions.delete(saveKey(get().vaultEpoch, doc.meta.id));
      set({
        activeNote: doc,
        isDirty: false,
        externalConflict: false,
      });
      return doc;
    } catch (err) {
      if (seq !== openNoteSeq) return null;
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    } finally {
      if (seq === openNoteSeq) {
        set({ isLoading: false });
      }
    }
  },

  async saveActiveNote(options?: {
    forceSnapshot?: boolean;
    snapshot?: NoteDocument;
    expectedVaultEpoch?: number;
  }): Promise<NoteMeta | null> {
    const state = get();
    if (
      options?.expectedVaultEpoch !== undefined &&
      options.expectedVaultEpoch !== state.vaultEpoch
    ) {
      return null;
    }
    const snapshot = options?.snapshot ?? state.activeNote;
    if (!snapshot || suppressedFlushNoteIds.has(snapshot.meta.id)) {
      return null;
    }
    const epoch = state.vaultEpoch;
    const key = saveKey(epoch, snapshot.meta.id);
    const previous = snapshot.contentHash ? saveTails.get(key) : undefined;
    let release: (() => void) | undefined;
    let tail: Promise<void> | undefined;
    if (snapshot.contentHash) {
      tail = new Promise<void>((resolve) => { release = resolve; });
      saveTails.set(key, tail);
    }
    let started = false;
    try {
      if (previous) await previous;
      if (epoch !== get().vaultEpoch || suppressedFlushNoteIds.has(snapshot.meta.id)) return null;
      if (snapshot.contentHash && get().activeNote?.meta.id === snapshot.meta.id && get().externalConflict) return null;
      const guardedHash = snapshot.contentHash ? advanceOwnHash(key, snapshot.contentHash) : undefined;
      const input = buildSaveInput(
        guardedHash ? { ...snapshot, contentHash: guardedHash } : snapshot,
        Boolean(options?.forceSnapshot),
      );
      started = true;
      set({ isSaving: true, error: null });
      const result = await api.saveNote(input);

      if (epoch !== get().vaultEpoch) return null;
      const savedNote = result.note;
      if (guardedHash && savedNote.contentHash && guardedHash !== savedNote.contentHash) {
        recordOwnHashTransition(key, guardedHash, savedNote.contentHash);
      }
      const savedMeta = savedNote.meta;
      const patches = result.calendarSyncPatches ?? [];
      const current = get().activeNote;
      if (current && current.meta.id === snapshot.meta.id) {
        const unchanged =
          current.body === snapshot.body &&
          metaDraftMatches(current.meta, snapshot.meta);
        set({
          activeNote: unchanged
            ? savedNote
            : {
                ...current,
                contentHash: savedNote.contentHash,
                meta: {
                  ...current.meta,
                  relPath: savedMeta.relPath,
                  updatedAt: savedMeta.updatedAt,
                },
                body: current.body,
              },
          isDirty: !unchanged,
          externalConflict: false,
          ...(patches.length > 0 ? { lastCalendarSyncPatches: patches } : {}),
        });
      } else if (patches.length > 0) {
        set({ lastCalendarSyncPatches: patches });
      }
      if (patches.length > 0) {
        for (const listener of calendarSyncListeners) {
          listener(patches);
        }
      }
      await Promise.all([
        result.calendarChanged && useCalendarStore.getState().refreshLoadedWindow(),
        get().refreshTree(),
        get().refreshRecents(),
        get().refreshFavorites(),
      ]);
      return savedMeta;
    } catch (err) {
      if (epoch === get().vaultEpoch) {
        const stale = isStaleContent(err);
        const message = stale ? ES.sync.staleContent : formatError(err);
        set({ error: message, ...(stale && get().activeNote?.meta.id === snapshot.meta.id ? { externalConflict: true, isDirty: true } : {}) });
        get().addToast(message, stale ? "warning" : "error");
      }
      return null;
    } finally {
      release?.();
      if (tail && saveTails.get(key) === tail) saveTails.delete(key);
      if (started && epoch === get().vaultEpoch) set({ isSaving: false });
    }
  },

  async createNote(
    parentRelPath: string,
    title: string
  ): Promise<NoteDocument | null> {
    set({ error: null });
    try {
      const doc = await api.createNote(parentRelPath, title);
      suppressedFlushNoteIds.delete(doc.meta.id);
      openNoteSeq += 1;
      set({
        activeNote: doc,
        isLoading: false,
        isDirty: false,
        externalConflict: false,
      });
      await Promise.all([get().refreshTree(), get().refreshRecents()]);
      return doc;
    } catch (err) {
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    }
  },

  async createFolder(
    parentRelPath: string,
    name: string
  ): Promise<TreeNode | null> {
    set({ error: null });
    try {
      const node = await api.createFolder(parentRelPath, name);
      await get().refreshTree();
      return node;
    } catch (err) {
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    }
  },

  async renameNode(
    relPath: string,
    newName: string,
    updateLinks = true
  ): Promise<RenameResult | null> {
    set({ error: null });
    try {
      const result = await api.renameNode(relPath, newName, updateLinks);
      const current = get().activeNote;
      if (current) {
        const remapped = remapMovedRelPath(
          current.meta.relPath,
          relPath,
          result.updatedRelPath
        );
        const isDirectMatch =
          !result.node.isFolder &&
          (current.meta.id === result.node.id ||
            normalizeRelPath(current.meta.relPath) === normalizeRelPath(relPath));
        if (remapped || isDirectMatch) {
          const nextHash =
            isDirectMatch && result.updatedContentHash
              ? result.updatedContentHash
              : current.contentHash;
          if (
            isDirectMatch &&
            current.contentHash &&
            result.updatedContentHash &&
            current.contentHash !== result.updatedContentHash
          ) {
            recordOwnHashTransition(
              saveKey(get().vaultEpoch, current.meta.id),
              current.contentHash,
              result.updatedContentHash
            );
          }
          set({
            activeNote: {
              ...current,
              contentHash: nextHash,
              meta: {
                ...current.meta,
                relPath: remapped ?? result.updatedRelPath,
                title: isDirectMatch ? result.updatedTitle : current.meta.title,
              },
            },
          });
        }
        const candidateRelPaths =
          remapped || isDirectMatch
            ? [current.meta.relPath, remapped ?? result.updatedRelPath]
            : [current.meta.relPath];
        await syncActiveNoteIfRewritten(
          get,
          set,
          current,
          candidateRelPaths,
          result.rewrittenNotes
        );
      }
      await get().refreshSidebar();
      return result;
    } catch (err) {
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    }
  },

  async moveNode(
    relPath: string,
    newParentRelPath: string,
    updateLinks = true
  ): Promise<MoveResult | null> {
    set({ error: null });
    try {
      const result = await api.moveNode(relPath, newParentRelPath, updateLinks);
      const current = get().activeNote;
      if (current) {
        const remapped = remapMovedRelPath(
          current.meta.relPath,
          relPath,
          result.node.relPath
        );
        if (remapped) {
          set({
            activeNote: {
              ...current,
              meta: { ...current.meta, relPath: remapped },
            },
          });
        }
        const candidateRelPaths = remapped
          ? [current.meta.relPath, remapped]
          : [current.meta.relPath];
        await syncActiveNoteIfRewritten(
          get,
          set,
          current,
          candidateRelPaths,
          result.rewrittenNotes
        );
      }
      await get().refreshSidebar();
      return result;
    } catch (err) {
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    }
  },

  async moveToTrash(
    kind: TrashKind,
    targetIdOrPath: string
  ): Promise<TrashEntry | null> {
    const initialActive = get().activeNote;
    const preSuppressedId =
      initialActive && matchesTrashTarget(initialActive, kind, targetIdOrPath)
        ? initialActive.meta.id
        : null;
    if (preSuppressedId) {
      suppressedFlushNoteIds.add(preSuppressedId);
    }
    const epoch = get().vaultEpoch;
    set({ error: null });
    try {
      const entry = await api.moveToTrash(kind, targetIdOrPath);
      if (epoch !== get().vaultEpoch) return entry;
      const current = get().activeNote;
      if (
        current &&
        (matchesTrashTarget(current, kind, targetIdOrPath) ||
          matchesTrashTarget(current, kind, entry.originalRelPath))
      ) {
        suppressedFlushNoteIds.add(current.meta.id);
        openNoteSeq += 1;
        set({
          activeNote: null,
          isLoading: false,
          isDirty: false,
          externalConflict: false,
        });
      }
      await get().refreshSidebar();
      return entry;
    } catch (err) {
      if (preSuppressedId) {
        suppressedFlushNoteIds.delete(preSuppressedId);
      }
      const message = formatError(err);
      set({ error: message });
      get().addToast(message, "error");
      return null;
    }
  },

  async reloadActiveNoteFromDisk(): Promise<NoteDocument | null> {
    const current = get().activeNote;
    if (!current) return null;
    return get().openNote(current.meta.id);
  },

  keepLocalChanges() {
    const active = get().activeNote;
    if (!active?.contentHash) {
      set({ externalConflict: false });
      return;
    }
    const epoch = get().vaultEpoch;
    const noteId = active.meta.id;
    // The user explicitly chose their draft. Refresh only its revision, then
    // save through the same guard against a subsequent concurrent change.
    void api.readNote(noteId).then((disk) => {
      const current = get().activeNote;
      if (!current || current.meta.id !== noteId || get().vaultEpoch !== epoch || !get().externalConflict) return;
      ownHashTransitions.delete(saveKey(epoch, noteId));
      set({ activeNote: { ...current, contentHash: disk.contentHash }, externalConflict: false, isDirty: true });
      void get().saveActiveNote({ expectedVaultEpoch: epoch });
    }).catch(() => get().addToast(ES.sync.staleContent, "warning"));
  },

  applyInternalContentHash(noteId: string, newContentHash: string) {
    const active = get().activeNote;
    if (!active || active.meta.id !== noteId || !newContentHash) return;
    if (active.contentHash && active.contentHash !== newContentHash) {
      recordOwnHashTransition(
        saveKey(get().vaultEpoch, noteId),
        active.contentHash,
        newContentHash
      );
    }
    set({
      activeNote: {
        ...active,
        contentHash: newContentHash,
      },
    });
  },

  async handleVaultChanged(events: VaultChangeEvent[]): Promise<void> {
    const epoch = get().vaultEpoch;
    const noteSeq = openNoteSeq;
    await get().refreshSidebar();
    if (epoch !== get().vaultEpoch || noteSeq !== openNoteSeq) return;

    const active = get().activeNote;
    if (!active) return;

    const activeRel = normalizeRelPath(active.meta.relPath);
    const matching = events.filter(
      (event) =>
        (event.noteId !== null && event.noteId === active.meta.id) ||
        normalizeRelPath(event.relPath) === activeRel
    );
    if (matching.length === 0) return;

    const hasRemoved = matching.some((event) => event.kind === "removed");
    const hasModified = matching.some((event) => event.kind === "modified");

    if (hasRemoved) {
      set({ externalConflict: true });
      get().addToast(ES.editor.externalConflict, "warning");
      return;
    }

    if (hasModified) {
      if (active.contentHash) {
        try {
          const latest = await api.readNote(active.meta.id);
          if (epoch !== get().vaultEpoch || noteSeq !== openNoteSeq) return;
          const stillActive = get().activeNote;
          if (!stillActive || stillActive.meta.id !== active.meta.id) return;
          if (
            latest.contentHash &&
            stillActive.contentHash &&
            isOwnKnownHash(
              saveKey(epoch, active.meta.id),
              stillActive.contentHash,
              latest.contentHash
            )
          ) {
            return;
          }
          if (!get().isDirty) {
            set({ activeNote: latest, externalConflict: false });
          } else {
            set({ externalConflict: true });
          }
        } catch (err) {
          if (epoch !== get().vaultEpoch || noteSeq !== openNoteSeq) return;
          const message = formatError(err);
          set({ error: message, externalConflict: true });
        }
      } else if (get().isDirty) {
        set({ externalConflict: true });
      } else {
        try {
          const latest = await api.readNote(active.meta.id);
          if (epoch !== get().vaultEpoch || noteSeq !== openNoteSeq) return;
          const stillActive = get().activeNote;
          if (
            stillActive &&
            stillActive.meta.id === active.meta.id &&
            !get().isDirty
          ) {
            set({ activeNote: latest, externalConflict: false });
          } else if (stillActive && stillActive.meta.id === active.meta.id) {
            set({ externalConflict: true });
          }
        } catch (err) {
          if (epoch !== get().vaultEpoch || noteSeq !== openNoteSeq) return;
          const message = formatError(err);
          set({ error: message, externalConflict: true });
        }
      }
    }
  },
}));
