export type ThemeMode = "light" | "dark" | "system";

export type FontStyle = "sans" | "serif" | "mono";

export const SEMANTIC_COLORS = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;

export type SemanticColor = (typeof SEMANTIC_COLORS)[number];

export interface AppConfig {
  activeVaultPath: string | null;
  recentVaults: string[];
  theme: ThemeMode;
  sidebarCollapsed: boolean;
  backupRetentionDays: number;
  backupsDir: string | null;
}

export interface UpdateAppConfigInput {
  theme?: ThemeMode;
  sidebarCollapsed?: boolean;
  backupRetentionDays?: number;
  backupsDir?: string;
}

export interface VaultSummary {
  name: string;
  path: string;
  noteCount: number;
  needsRebuild: boolean;
}

export interface TreeNode {
  id: string | null;
  name: string;
  relPath: string;
  isFolder: boolean;
  icon: string | null;
  favorite: boolean;
  children: TreeNode[];
}

export interface NoteFrontmatter {
  id: string;
  title: string;
  icon: string | null;
  cover: string | null;
  tags: string[];
  favorite: boolean;
  fullWidth: boolean;
  fontStyle: FontStyle;
  createdAt: string;
  updatedAt: string;
}

export interface NoteMeta {
  id: string;
  relPath: string;
  title: string;
  icon: string | null;
  cover: string | null;
  tags: string[];
  favorite: boolean;
  fullWidth: boolean;
  fontStyle: FontStyle;
  createdAt: string;
  updatedAt: string;
}

export interface NoteDocument {
  meta: NoteMeta;
  body: string;
  contentHash?: string | null;
}

export interface SaveNoteInput {
  noteId: string;
  relPath: string;
  title: string;
  icon: string | null;
  cover: string | null;
  tags: string[];
  favorite: boolean;
  fullWidth: boolean;
  fontStyle: FontStyle;
  body: string;
  forceSnapshot: boolean;
  expectedContentHash?: string;
}

export interface SaveNoteResult {
  note: NoteDocument;
  calendarSyncPatches: NoteTaskSyncPatch[];
  calendarChanged?: boolean;
}

export interface RenameResult {
  node: TreeNode;
  updatedRelPath: string;
  updatedTitle: string;
  rewrittenNotes: string[];
  updatedContentHash?: string | null;
}

export interface MoveResult {
  node: TreeNode;
  rewrittenNotes: string[];
}

export interface SearchHit {
  noteId: string;
  relPath: string;
  title: string;
  icon: string | null;
  excerpt: string;
}

export interface BacklinkHit {
  sourceNoteId: string;
  sourceRelPath: string;
  sourceTitle: string;
  excerpt: string;
}

export interface TagDef {
  id: string;
  name: string;
  color: string;
}

export type TrashKind = "note" | "folder" | "agendaItem" | "calendarItem";

export interface TrashEntry {
  id: string;
  kind: TrashKind;
  name: string;
  originalRelPath: string;
  deletedAt: string;
}

export interface HistorySnapshotMeta {
  id: string;
  noteId: string;
  createdAt: string;
  sizeBytes: number;
}

export type RestoreTarget =
  | { mode: "newFolder"; path: string }
  | { mode: "replaceCurrent" };

export interface BackupMeta {
  filename: string;
  createdAt: string;
  sizeBytes: number;
}

export type VaultChangeKind = "created" | "modified" | "removed";

export interface VaultChangeEvent {
  kind: VaultChangeKind;
  relPath: string;
  noteId: string | null;
}

export type WeekStart = "monday" | "sunday";

export type CalendarItemKind = "vevent" | "vtodo";

export type RecurrenceScope = "this" | "following" | "all";

export interface CaldavMeta {
  accountId: string | null;
  collectionHref: string | null;
  ctag: string | null;
  syncToken: string | null;
  readOnly: boolean;
}

export interface CalendarDef {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  isDefault: boolean;
  description: string;
  sortOrder: number;
  caldav: CaldavMeta | null;
}

export interface CalendarConfigState {
  version: number;
  defaultTimezone: string;
  displayTimezone: string | null;
  weekStartsOn: WeekStart;
  calendars: CalendarDef[];
}

export interface UpdateCalendarPreferencesInput {
  defaultTimezone?: string;
  displayTimezone?: string | null;
  weekStartsOn?: WeekStart;
}

export interface CreateCalendarInput {
  name: string;
  color: string;
  description?: string | null;
}

export interface UpdateCalendarInput {
  id: string;
  name?: string;
  color?: string;
  visible?: boolean;
  isDefault?: boolean;
  description?: string;
  sortOrder?: number;
}

export type DeleteCalendarTarget =
  | { mode: "moveTo"; calendarId: string }
  | { mode: "trash" };

export interface AlarmDef {
  trigger: string;
  relatedEnd: boolean;
  description: string | null;
}

export interface RecurrenceSpec {
  frequency: string;
  interval: number;
  daysOfWeek: string[];
  until: string | null;
  count: number | null;
  rawRrule: string | null;
}

export interface LinkedNoteRef {
  noteId: string;
  relPath: string;
  title: string;
  role: string;
}

export interface CalendarOccurrence {
  uid: string;
  calendarId: string;
  kind: CalendarItemKind;
  summary: string;
  description: string;
  location: string | null;
  url: string | null;
  occurrenceStart: string;
  start: string;
  end: string | null;
  due: string | null;
  allDay: boolean;
  timezone: string | null;
  status: string;
  priority: number;
  percentComplete: number | null;
  isRecurring: boolean;
  isOverride: boolean;
  relatedToUid: string | null;
  sourceNoteId: string | null;
  categories: string[];
  colorOverride: string | null;
  transp: string | null;
  completedAt: string | null;
  alarms: AlarmDef[];
}

export interface CalendarItemSummary {
  uid: string;
  calendarId: string;
  kind: CalendarItemKind;
  summary: string;
  dtstart: string | null;
  dtend: string | null;
  due: string | null;
  allDay: boolean;
  timezone: string | null;
  status: string;
  priority: number;
  isRecurring: boolean;
  relatedToUid: string | null;
  sourceNoteId: string | null;
  categories: string[];
  colorOverride: string | null;
  overdueOccurrenceStart: string | null;
  missedCount: number;
}

export interface TaskListItem extends CalendarItemSummary {
  description: string;
  location: string | null;
  url: string | null;
  duration: string | null;
  completedAt: string | null;
  percentComplete: number | null;
  parentSummary: string | null;
  sourceNoteTitle: string | null;
  subtasksTotal: number;
  subtasksCompleted: number;
  activeOccurrenceStart: string | null;
}

export interface CalendarItemDetail {
  contentHash?: string | null;
  uid: string;
  calendarId: string;
  kind: CalendarItemKind;
  summary: string;
  description: string;
  bodyMd: string;
  descConflict: boolean;
  location: string | null;
  url: string | null;
  dtstart: string | null;
  dtend: string | null;
  due: string | null;
  duration: string | null;
  allDay: boolean;
  timezone: string | null;
  status: string;
  transp: string | null;
  priority: number;
  percentComplete: number | null;
  completedAt: string | null;
  sequence: number;
  recurrence: RecurrenceSpec | null;
  rdates: string[];
  exdates: string[];
  relatedToUid: string | null;
  sourceNoteId: string | null;
  categories: string[];
  colorOverride: string | null;
  alarms: AlarmDef[];
  overrides: CalendarOccurrence[];
  childTasks: CalendarItemSummary[];
  linkedNotes: LinkedNoteRef[];
}

export interface CreateCalendarItemInput {
  calendarId: string;
  kind: CalendarItemKind;
  summary: string;
  description?: string | null;
  bodyMd?: string | null;
  location?: string | null;
  url?: string | null;
  dtstart?: string | null;
  dtend?: string | null;
  due?: string | null;
  duration?: string | null;
  allDay?: boolean;
  timezone?: string | null;
  status?: string | null;
  transp?: string | null;
  priority?: number | null;
  recurrence?: RecurrenceSpec | null;
  relatedToUid?: string | null;
  sourceNoteId?: string | null;
  linkedNoteIds?: string[] | null;
  categories?: string[] | null;
  colorOverride?: string | null;
  alarms?: AlarmDef[] | null;
}

export interface UpdateCalendarItemInput {
  expectedContentHash?: string;
  shiftDays?: number;
  uid: string;
  calendarId?: string;
  scope?: RecurrenceScope;
  occurrenceStart?: string;
  summary?: string;
  description?: string;
  bodyMd?: string;
  location?: string | null;
  url?: string | null;
  dtstart?: string | null;
  dtend?: string | null;
  due?: string | null;
  duration?: string | null;
  allDay?: boolean;
  timezone?: string | null;
  status?: string;
  transp?: string | null;
  priority?: number;
  percentComplete?: number | null;
  completedAt?: string | null;
  recurrence?: RecurrenceSpec | null;
  relatedToUid?: string | null;
  sourceNoteId?: string | null;
  linkedNoteIds?: string[];
  categories?: string[];
  colorOverride?: string | null;
  alarms?: AlarmDef[];
}

export interface NoteTaskSyncPatch {
  noteId: string;
  uid: string;
  newUid: string | null;
  summary: string;
  checked: boolean;
  noteContentHash?: string | null;
}

export interface TaskCompletionResult {
  item: CalendarItemDetail;
  notePatch: NoteTaskSyncPatch | null;
  nextOccurrenceStart: string | null;
}

export interface ImportIcsResult {
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}

export interface CalendarSearchHit {
  uid: string;
  calendarId: string;
  kind: CalendarItemKind;
  summary: string;
  excerpt: string;
  dtstart: string | null;
  due: string | null;
  allDay: boolean;
  status: string;
  isRecurring: boolean;
  colorOverride: string | null;
}

export interface NoteCalendarLinks {
  noteId: string;
  tasks: CalendarItemSummary[];
  events: CalendarItemSummary[];
  linked: CalendarItemSummary[];
}

export type CalendarChangeKind =
  | "created"
  | "modified"
  | "removed"
  | "calendarsUpdated";

export interface CalendarChangeEvent {
  kind: CalendarChangeKind;
  calendarId: string;
  uid: string | null;
  relPath: string;
}

export type NoteTaskSyncEvent = NoteTaskSyncPatch;

export interface CalendarAlarmEvent {
  uid: string;
  occurrenceStart: string;
  summary: string;
  calendarId: string;
}

export type SyncMode = "local" | "selfHosted";
export type SyncState =
  | "local"
  | "connecting"
  | "initializing"
  | "syncing"
  | "synced"
  | "offline"
  | "paused"
  | "conflict"
  | "error";

export interface SyncStatus {
  mode: SyncMode;
  state: SyncState;
  pendingCount: number;
  conflictsCount: number;
  lastSyncedAt: string | null;
  serverUrl: string | null;
  usage: { bytesUsed: number; quotaBytes: number } | null;
  devicesCount: number | null;
  errorCode: string | null;
  vaultId?: string | null;
  vaultPath?: string | null;
  epoch?: number;
}

export interface SyncServerInfo {
  protocol: number;
  instanceId: string;
  initialized?: boolean;
  accountEnabled?: boolean;
  passwordAccess?: boolean;
}

export interface SyncPairingCode {
  code: string;
  expiresAt: number;
}

export interface SyncMigrationPreview {
  fileCount: number;
  totalBytes: number;
  warnings: string[];
  canMigrate?: boolean;
}

export interface SyncPrepareResult {
  recoveryCode: string;
  preview: SyncMigrationPreview;
}

export interface SyncConflictSummary {
  id: string;
  kind: string;
  paths: string[];
  remoteRevision: number;
}

export interface SyncConflictDetails extends SyncConflictSummary {
  localText: string | null;
  remoteText: string | null;
  baseText: string | null;
}

export interface SyncResolveInput {
  id: string;
  resolution: "local" | "remote";
  expectedRemoteRevision: number;
}
