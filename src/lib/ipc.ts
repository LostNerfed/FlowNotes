import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppConfig,
  BacklinkHit,
  CalendarAlarmEvent,
  CalendarChangeEvent,
  CalendarConfigState,
  CalendarDef,
  CalendarItemDetail,
  CalendarItemSummary,
  TaskListItem,
  CalendarOccurrence,
  CalendarSearchHit,
  CreateCalendarInput,
  CreateCalendarItemInput,
  DeleteCalendarTarget,
  HistorySnapshotMeta,
  ImportIcsResult,
  MoveResult,
  NoteCalendarLinks,
  NoteDocument,
  NoteMeta,
  NoteTaskSyncEvent,
  RecurrenceScope,
  RenameResult,
  SaveNoteInput,
  SaveNoteResult,
  SearchHit,
  TagDef,
  TaskCompletionResult,
  TrashEntry,
  TrashKind,
  TreeNode,
  UpdateAppConfigInput,
  UpdateCalendarInput,
  UpdateCalendarItemInput,
  UpdateCalendarPreferencesInput,
  VaultChangeEvent,
  VaultSummary,
  SyncStatus,
  SyncServerInfo,
  SyncPairingCode,
  SyncMigrationPreview,
  SyncPrepareResult,
  SyncConflictSummary,
  SyncConflictDetails,
  SyncResolveInput,
} from "./types";

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Converts a validated Vault-relative asset path (`.flownotes/assets/...`) into
 * a Tauri asset protocol URL safe to render inside the WebView. Rejects external
 * URLs, arbitrary schemes, traversal segments, and backslash escapes.
 */
export function resolveVaultAssetUrl(
  src: string,
  vaultPath: string | null
): string {
  const trimmed = src.trim();
  if (!trimmed || !vaultPath) {
    return "";
  }
  if (
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    URL_SCHEME_RE.test(trimmed) ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/")
  ) {
    return "";
  }

  const normalizedRel = trimmed.replace(/^\.\//, "");
  const segments = normalizedRel.split("/");
  if (segments.length < 3 || segments[0] !== ".flownotes" || segments[1] !== "assets") {
    return "";
  }
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return "";
    }
    try {
      const decoded = decodeURIComponent(seg);
      if (
        decoded === "." ||
        decoded === ".." ||
        decoded.includes("/") ||
        decoded.includes("\\") ||
        decoded.includes("\0")
      ) {
        return "";
      }
    } catch {
      return "";
    }
  }

  const base = vaultPath.replace(/[\\/]+$/, "");
  const absPath = `${base}/${segments.join("/")}`;
  return convertFileSrc(absPath);
}

export const api = {
  healthCheck(): Promise<string> {
    return invoke<string>("health_check");
  },

  getDesktopPlatform(): Promise<string> {
    return invoke<string>("desktop_platform");
  },

  getAppConfig(): Promise<AppConfig> {
    return invoke<AppConfig>("get_app_config");
  },

  updateAppConfig(args: UpdateAppConfigInput): Promise<AppConfig> {
    return invoke<AppConfig>("update_app_config", { ...args });
  },

  selectOrCreateVault(path: string): Promise<VaultSummary> {
    return invoke<VaultSummary>("select_or_create_vault", { path });
  },

  getVaultTree(): Promise<TreeNode[]> {
    return invoke<TreeNode[]>("get_vault_tree");
  },

  searchVault(query: string, limit = 20): Promise<SearchHit[]> {
    return invoke<SearchHit[]>("search_vault", { query, limit });
  },

  readNote(noteId: string): Promise<NoteDocument> {
    return invoke<NoteDocument>("read_note", { noteId });
  },

  saveNote(input: SaveNoteInput): Promise<SaveNoteResult> {
    return invoke<SaveNoteResult>("save_note", { input });
  },

  createNote(parentRelPath: string, title: string): Promise<NoteDocument> {
    return invoke<NoteDocument>("create_note", { parentRelPath, title });
  },

  createFolder(parentRelPath: string, name: string): Promise<TreeNode> {
    return invoke<TreeNode>("create_folder", { parentRelPath, name });
  },

  renameNode(
    relPath: string,
    newName: string,
    updateLinks = true
  ): Promise<RenameResult> {
    return invoke<RenameResult>("rename_node", {
      relPath,
      newName,
      updateLinks,
    });
  },

  moveNode(
    relPath: string,
    newParentRelPath: string,
    updateLinks = true
  ): Promise<MoveResult> {
    return invoke<MoveResult>("move_node", {
      relPath,
      newParentRelPath,
      updateLinks,
    });
  },

  saveAsset(filename: string, bytes: Uint8Array | number[]): Promise<string> {
    const payload = bytes instanceof Uint8Array ? Array.from(bytes) : bytes;
    return invoke<string>("save_asset", { filename, bytes: payload });
  },

  getBacklinks(noteId: string): Promise<BacklinkHit[]> {
    return invoke<BacklinkHit[]>("get_backlinks", { noteId });
  },

  listRecentNotes(limit = 20): Promise<NoteMeta[]> {
    return invoke<NoteMeta[]>("list_recent_notes", { limit });
  },

  listFavorites(): Promise<NoteMeta[]> {
    return invoke<NoteMeta[]>("list_favorites");
  },

  listTags(): Promise<TagDef[]> {
    return invoke<TagDef[]>("list_tags");
  },

  saveTags(tags: TagDef[]): Promise<void> {
    return invoke<void>("save_tags", { tags });
  },

  moveToTrash(kind: TrashKind, targetIdOrPath: string): Promise<TrashEntry> {
    return invoke<TrashEntry>("move_to_trash", { kind, targetIdOrPath });
  },

  listTrash(): Promise<TrashEntry[]> {
    return invoke<TrashEntry[]>("list_trash");
  },

  restoreTrashEntry(trashId: string): Promise<string> {
    return invoke<string>("restore_trash_entry", { trashId });
  },

  purgeTrashEntry(trashId: string): Promise<void> {
    return invoke<void>("purge_trash_entry", { trashId });
  },

  listNoteHistory(noteId: string): Promise<HistorySnapshotMeta[]> {
    return invoke<HistorySnapshotMeta[]>("list_note_history", { noteId });
  },

  readHistorySnapshot(noteId: string, snapshotId: string): Promise<string> {
    return invoke<string>("read_history_snapshot", { noteId, snapshotId });
  },

  restoreNoteHistory(
    noteId: string,
    snapshotId: string
  ): Promise<NoteDocument> {
    return invoke<NoteDocument>("restore_note_history", { noteId, snapshotId });
  },

  exportVaultZip(destPath: string): Promise<number> {
    return invoke<number>("export_vault_zip", { destPath });
  },

  listCalendars(): Promise<CalendarConfigState> {
    return invoke<CalendarConfigState>("list_calendars");
  },

  updateCalendarPreferences(
    input: UpdateCalendarPreferencesInput
  ): Promise<CalendarConfigState> {
    return invoke<CalendarConfigState>("update_calendar_preferences", { input });
  },

  createCalendar(input: CreateCalendarInput): Promise<CalendarDef> {
    return invoke<CalendarDef>("create_calendar", { input });
  },

  updateCalendar(input: UpdateCalendarInput): Promise<CalendarDef> {
    return invoke<CalendarDef>("update_calendar", { input });
  },

  deleteCalendar(
    calendarId: string,
    target: DeleteCalendarTarget
  ): Promise<CalendarConfigState> {
    return invoke<CalendarConfigState>("delete_calendar", {
      calendarId,
      target,
    });
  },

  listCalendarOccurrences(
    rangeStart: string,
    rangeEnd: string,
    calendarIds?: string[]
  ): Promise<CalendarOccurrence[]> {
    return invoke<CalendarOccurrence[]>("list_calendar_occurrences", {
      rangeStart,
      rangeEnd,
      ...(calendarIds !== undefined ? { calendarIds } : {}),
    });
  },

  listUnscheduledTasks(
    calendarIds?: string[]
  ): Promise<CalendarItemSummary[]> {
    return invoke<CalendarItemSummary[]>("list_unscheduled_tasks", {
      ...(calendarIds !== undefined ? { calendarIds } : {}),
    });
  },

  listAllTasks(nowIso: string, calendarIds?: string[], includeCompleted = true, lookbackDays?: number) {
    return invoke<TaskListItem[]>("list_all_tasks", { nowIso, calendarIds, includeCompleted, lookbackDays });
  },

  listOverdueTasks(
    nowIso: string,
    calendarIds?: string[],
    lookbackDays?: number
  ): Promise<CalendarItemSummary[]> {
    return invoke<CalendarItemSummary[]>("list_overdue_tasks", {
      nowIso,
      ...(calendarIds !== undefined ? { calendarIds } : {}),
      ...(lookbackDays !== undefined ? { lookbackDays } : {}),
    });
  },

  getCalendarItem(uid: string): Promise<CalendarItemDetail> {
    return invoke<CalendarItemDetail>("get_calendar_item", { uid });
  },

  createCalendarItem(
    input: CreateCalendarItemInput
  ): Promise<CalendarItemDetail> {
    return invoke<CalendarItemDetail>("create_calendar_item", { input });
  },

  updateCalendarItem(
    input: UpdateCalendarItemInput
  ): Promise<CalendarItemDetail> {
    return invoke<CalendarItemDetail>("update_calendar_item", { input });
  },

  toggleTaskCompletion(
    uid: string,
    occurrenceStart: string | null | undefined,
    completed: boolean,
    expectedContentHash?: string
  ): Promise<TaskCompletionResult> {
    return invoke<TaskCompletionResult>("toggle_task_completion", {
      uid,
      occurrenceStart: occurrenceStart ?? null,
      completed,
      ...(expectedContentHash ? { expectedContentHash } : {}),
    });
  },

  deleteCalendarItem(
    uid: string,
    scope?: RecurrenceScope,
    occurrenceStart?: string | null,
    expectedContentHash?: string
  ): Promise<void> {
    return invoke<void>("delete_calendar_item", {
      uid,
      ...(scope !== undefined ? { scope } : {}),
      ...(occurrenceStart !== undefined && occurrenceStart !== null
        ? { occurrenceStart }
        : {}),
      ...(expectedContentHash ? { expectedContentHash } : {}),
    });
  },

  importIcs(calendarId: string, icsContent: string): Promise<ImportIcsResult> {
    return invoke<ImportIcsResult>("import_ics", { calendarId, icsContent });
  },

  exportIcs(calendarId?: string, uid?: string): Promise<string> {
    return invoke<string>("export_ics", {
      ...(calendarId !== undefined ? { calendarId } : {}),
      ...(uid !== undefined ? { uid } : {}),
    });
  },

  searchCalendarItems(query: string, limit = 10): Promise<CalendarSearchHit[]> {
    return invoke<CalendarSearchHit[]>("search_calendar_items", {
      query,
      limit,
    });
  },

  getNoteCalendarItems(noteId: string): Promise<NoteCalendarLinks> {
    return invoke<NoteCalendarLinks>("get_note_calendar_items", { noteId });
  },

  syncStatus(): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_status");
  },

  syncCheckServer(url: string): Promise<SyncServerInfo> {
    return invoke<SyncServerInfo>("sync_check_server", { url });
  },

  syncPreview(): Promise<SyncMigrationPreview> {
    return invoke<SyncMigrationPreview>("sync_preview");
  },

  syncPrepareInitial(url: string, pairCode: string): Promise<SyncPrepareResult> {
    return invoke<SyncPrepareResult>("sync_prepare_initial", { url, pairCode });
  },

  syncConfirmInitial(recoveryConfirmed: boolean): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_confirm_initial", { recoveryConfirmed });
  },

  syncJoin(
    url: string,
    pairCode: string,
    recoveryCode: string,
    destinationPath: string,
    login?: { username: string; password: string },
  ): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_join", {
      url, pairCode, recoveryCode, destinationPath,
      ...(login ? { login } : {}),
    });
  },

  syncEnablePasswordAccess(login: { username: string; password: string }): Promise<void> {
    return invoke<void>("sync_enable_password_access", { login });
  },

  syncChangeServer(url: string): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_change_server", { url });
  },

  syncCreatePairing(): Promise<SyncPairingCode> {
    return invoke<SyncPairingCode>("sync_create_pairing");
  },

  syncNow(): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_now");
  },

  syncPause(): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_pause");
  },

  syncResume(): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_resume");
  },

  syncDisconnect(keepPending: boolean): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_disconnect", { keepPending });
  },

  syncConflicts(): Promise<SyncConflictSummary[]> {
    return invoke<SyncConflictSummary[]>("sync_conflicts");
  },

  syncConflictDetails(id: string): Promise<SyncConflictDetails> {
    return invoke<SyncConflictDetails>("sync_conflict_details", { id });
  },

  syncResolveConflict(input: SyncResolveInput): Promise<SyncStatus> {
    return invoke<SyncStatus>("sync_resolve_conflict", { input });
  },

  onSyncStatus(handler: (status: SyncStatus) => void): Promise<UnlistenFn> {
    return listen<SyncStatus>("sync://status", (event) => {
      handler(event.payload);
    });
  },

  onVaultChanged(
    handler: (events: VaultChangeEvent[]) => void
  ): Promise<UnlistenFn> {
    return listen<VaultChangeEvent[]>("vault://changed", (event) => {
      handler(event.payload);
    });
  },

  onCalendarChanged(
    handler: (event: CalendarChangeEvent) => void
  ): Promise<UnlistenFn> {
    return listen<CalendarChangeEvent>("calendar://changed", (event) => {
      handler(event.payload);
    });
  },

  onNoteTaskSynced(
    handler: (event: NoteTaskSyncEvent) => void
  ): Promise<UnlistenFn> {
    return listen<NoteTaskSyncEvent>("calendar://note-task-synced", (event) => {
      handler(event.payload);
    });
  },

  onCalendarAlarmFired(
    handler: (event: CalendarAlarmEvent) => void
  ): Promise<UnlistenFn> {
    return listen<CalendarAlarmEvent>("calendar://alarm-fired", (event) => {
      handler(event.payload);
    });
  },
};
