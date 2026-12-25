use serde::{Deserialize, Deserializer, Serialize};

fn default_true() -> bool {
    true
}

fn default_config_version() -> u32 {
    1
}

fn default_interval() -> u32 {
    1
}

/// Deserializes a JSON field that distinguishes between:
/// - omitted (`None`)
/// - explicitly `null` (`Some(None)`)
/// - present value (`Some(Some(v))`)
pub fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum WeekStart {
    #[default]
    Monday,
    Sunday,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CalendarItemKind {
    Vevent,
    Vtodo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecurrenceScope {
    This,
    Following,
    All,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CaldavMeta {
    pub account_id: Option<String>,
    pub collection_href: Option<String>,
    pub ctag: Option<String>,
    pub sync_token: Option<String>,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarDef {
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub sort_order: i32,
    #[serde(default)]
    pub caldav: Option<CaldavMeta>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarConfigState {
    #[serde(default = "default_config_version")]
    pub version: u32,
    pub default_timezone: String,
    #[serde(default)]
    pub display_timezone: Option<String>,
    #[serde(default)]
    pub week_starts_on: WeekStart,
    pub calendars: Vec<CalendarDef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCalendarPreferencesInput {
    #[serde(default)]
    pub default_timezone: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub display_timezone: Option<Option<String>>,
    #[serde(default)]
    pub week_starts_on: Option<WeekStart>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCalendarInput {
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCalendarInput {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub visible: Option<bool>,
    #[serde(default)]
    pub is_default: Option<bool>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub sort_order: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum DeleteCalendarTarget {
    MoveTo {
        #[serde(rename = "calendarId")]
        calendar_id: String,
    },
    Trash,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlarmDef {
    pub trigger: String,
    #[serde(default)]
    pub related_end: bool,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceSpec {
    pub frequency: String,
    #[serde(default = "default_interval")]
    pub interval: u32,
    #[serde(default)]
    pub days_of_week: Vec<String>,
    #[serde(default)]
    pub until: Option<String>,
    #[serde(default)]
    pub count: Option<u32>,
    #[serde(default)]
    pub raw_rrule: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedNoteRef {
    pub note_id: String,
    pub rel_path: String,
    pub title: String,
    pub role: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarOccurrence {
    pub uid: String,
    pub calendar_id: String,
    pub kind: CalendarItemKind,
    pub summary: String,
    pub description: String,
    pub location: Option<String>,
    pub url: Option<String>,
    pub occurrence_start: String,
    pub start: String,
    pub end: Option<String>,
    pub due: Option<String>,
    pub all_day: bool,
    pub timezone: Option<String>,
    pub status: String,
    pub priority: i32,
    pub percent_complete: Option<u8>,
    pub is_recurring: bool,
    pub is_override: bool,
    pub related_to_uid: Option<String>,
    pub source_note_id: Option<String>,
    pub categories: Vec<String>,
    pub color_override: Option<String>,
    pub transp: Option<String>,
    pub completed_at: Option<String>,
    pub alarms: Vec<AlarmDef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarItemSummary {
    pub uid: String,
    pub calendar_id: String,
    pub kind: CalendarItemKind,
    pub summary: String,
    pub dtstart: Option<String>,
    pub dtend: Option<String>,
    pub due: Option<String>,
    pub all_day: bool,
    pub timezone: Option<String>,
    pub status: String,
    pub priority: i32,
    pub is_recurring: bool,
    pub related_to_uid: Option<String>,
    pub source_note_id: Option<String>,
    pub categories: Vec<String>,
    pub color_override: Option<String>,
    pub overdue_occurrence_start: Option<String>,
    pub missed_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListItem {
    #[serde(flatten)]
    pub base: CalendarItemSummary,
    pub description: String,
    pub location: Option<String>,
    pub url: Option<String>,
    pub duration: Option<String>,
    pub completed_at: Option<String>,
    pub percent_complete: Option<u8>,
    pub parent_summary: Option<String>,
    pub source_note_title: Option<String>,
    pub subtasks_total: u32,
    pub subtasks_completed: u32,
    pub active_occurrence_start: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarItemDetail {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    pub uid: String,
    pub calendar_id: String,
    pub kind: CalendarItemKind,
    pub summary: String,
    pub description: String,
    pub body_md: String,
    pub desc_conflict: bool,
    pub location: Option<String>,
    pub url: Option<String>,
    pub dtstart: Option<String>,
    pub dtend: Option<String>,
    pub due: Option<String>,
    pub duration: Option<String>,
    pub all_day: bool,
    pub timezone: Option<String>,
    pub status: String,
    pub transp: Option<String>,
    pub priority: i32,
    pub percent_complete: Option<u8>,
    pub completed_at: Option<String>,
    pub sequence: u32,
    pub recurrence: Option<RecurrenceSpec>,
    pub rdates: Vec<String>,
    pub exdates: Vec<String>,
    pub related_to_uid: Option<String>,
    pub source_note_id: Option<String>,
    pub categories: Vec<String>,
    pub color_override: Option<String>,
    pub alarms: Vec<AlarmDef>,
    pub overrides: Vec<CalendarOccurrence>,
    pub child_tasks: Vec<CalendarItemSummary>,
    pub linked_notes: Vec<LinkedNoteRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCalendarItemInput {
    pub calendar_id: String,
    pub kind: CalendarItemKind,
    pub summary: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub body_md: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub dtstart: Option<String>,
    #[serde(default)]
    pub dtend: Option<String>,
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default)]
    pub duration: Option<String>,
    #[serde(default)]
    pub all_day: bool,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub transp: Option<String>,
    #[serde(default)]
    pub priority: Option<i32>,
    #[serde(default)]
    pub recurrence: Option<RecurrenceSpec>,
    #[serde(default)]
    pub related_to_uid: Option<String>,
    #[serde(default)]
    pub source_note_id: Option<String>,
    #[serde(default)]
    pub linked_note_ids: Option<Vec<String>>,
    #[serde(default)]
    pub categories: Option<Vec<String>>,
    #[serde(default)]
    pub color_override: Option<String>,
    #[serde(default)]
    pub alarms: Option<Vec<AlarmDef>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCalendarItemInput {
    #[serde(default)]
    pub expected_content_hash: Option<String>,
    pub shift_days: Option<i32>,
    pub uid: String,
    #[serde(default)]
    pub calendar_id: Option<String>,
    #[serde(default)]
    pub scope: Option<RecurrenceScope>,
    #[serde(default)]
    pub occurrence_start: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub body_md: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub location: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub url: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub dtstart: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub dtend: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub due: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub duration: Option<Option<String>>,
    #[serde(default)]
    pub all_day: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub timezone: Option<Option<String>>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub transp: Option<Option<String>>,
    #[serde(default)]
    pub priority: Option<i32>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub percent_complete: Option<Option<u8>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub completed_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub recurrence: Option<Option<RecurrenceSpec>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub related_to_uid: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub source_note_id: Option<Option<String>>,
    #[serde(default)]
    pub linked_note_ids: Option<Vec<String>>,
    #[serde(default)]
    pub categories: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub color_override: Option<Option<String>>,
    #[serde(default)]
    pub alarms: Option<Vec<AlarmDef>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTaskSyncPatch {
    pub note_id: String,
    pub uid: String,
    pub new_uid: Option<String>,
    pub summary: String,
    pub checked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_content_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCompletionResult {
    pub item: CalendarItemDetail,
    pub note_patch: Option<NoteTaskSyncPatch>,
    pub next_occurrence_start: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportIcsResult {
    pub imported: usize,
    pub updated: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarSearchHit {
    pub uid: String,
    pub calendar_id: String,
    pub kind: CalendarItemKind,
    pub summary: String,
    pub excerpt: String,
    pub dtstart: Option<String>,
    pub due: Option<String>,
    pub all_day: bool,
    pub status: String,
    pub is_recurring: bool,
    pub color_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteCalendarLinks {
    pub note_id: String,
    pub tasks: Vec<CalendarItemSummary>,
    pub events: Vec<CalendarItemSummary>,
    pub linked: Vec<CalendarItemSummary>,
}
