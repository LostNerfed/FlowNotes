use crate::calendar_ics::expand_occurrences;
use crate::calendar_models::{AlarmDef, CalendarItemKind, CalendarOccurrence};
use crate::calendar_store;
use crate::error::AppError;
use crate::sqlite_index::SqliteIndex;
use crate::ActiveVault;
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::Emitter;
use tauri_plugin_notification::NotificationExt;

const ALARM_WINDOW_PAST_SECS: i64 = 60;
const ALARM_WINDOW_FUTURE_SECS: i64 = 5;
const ALARM_EXPANSION_PADDING_SECS: i64 = 31 * 86_400;
const SCHEDULER_INTERVAL_SECS: u64 = 30;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FiredAlarmEvent {
    pub uid: String,
    pub occurrence_start: String,
    pub summary: String,
    pub calendar_id: String,
}

fn resolve_local_datetime_secs(tz: Tz, ndt: NaiveDateTime) -> i64 {
    tz.from_local_datetime(&ndt)
        .earliest()
        .or_else(|| tz.from_local_datetime(&ndt).latest())
        .unwrap_or_else(|| {
            let shifted = ndt + Duration::hours(1);
            tz.from_local_datetime(&shifted)
                .earliest()
                .unwrap_or_else(|| ndt.and_utc().with_timezone(&tz))
        })
        .timestamp()
}

fn parse_absolute_utc_trigger(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() == 16 && (s.ends_with('Z') || s.ends_with('z')) {
        return NaiveDateTime::parse_from_str(&s[..15], "%Y%m%dT%H%M%S")
            .ok()
            .map(|ndt| ndt.and_utc().timestamp());
    }
    None
}

fn compute_alarm_fire_utc(
    occ: &CalendarOccurrence,
    alarm: &AlarmDef,
    display_tz: Tz,
) -> Option<i64> {
    if let Some(abs_utc) = parse_absolute_utc_trigger(&alarm.trigger) {
        return Some(abs_utc);
    }
    let offset = crate::calendar_ics::parse_rfc5545_duration(&alarm.trigger)?;
    let anchor_str = if alarm.related_end {
        occ.end
            .as_deref()
            .or(occ.due.as_deref())
            .unwrap_or(&occ.start)
    } else {
        occ.start.as_str()
    };

    let anchor_utc = if occ.all_day {
        let date = NaiveDate::parse_from_str(anchor_str, "%Y-%m-%d").ok()?;
        let midnight = date.and_hms_opt(0, 0, 0)?;
        resolve_local_datetime_secs(display_tz, midnight)
    } else if let Ok(dt) = DateTime::parse_from_rfc3339(anchor_str) {
        dt.timestamp()
    } else {
        let ndt = NaiveDateTime::parse_from_str(anchor_str, "%Y-%m-%dT%H:%M:%S").ok()?;
        resolve_local_datetime_secs(display_tz, ndt)
    };

    anchor_utc.checked_add(offset.num_seconds())
}

/// Evaluates all `VALARM` triggers falling inside `[now_utc - 60s, now_utc + 5s]`,
/// deduplicating via `fired_alarms` with key `<uid>|<occurrence_start>|<trigger>`.
///
/// - `VALUE=DATE` items anchor at `00:00` local time in `display_tz` (`PT9H` → `09:00`
///   same day, `-PT15H` → `09:00` previous day, `-PT39H` → `09:00` 2 days prior).
/// - Timed items anchor at `DTSTART` (or `DUE` when `DTSTART` is absent), respecting
///   `TRIGGER;RELATED=END` → `DTEND`/`DUE`.
pub fn evaluate_due_alarms(
    vault_path: &Path,
    index: &SqliteIndex,
    now_utc: i64,
    display_tz: Tz,
) -> Result<Vec<FiredAlarmEvent>, AppError> {
    let window_start = now_utc.saturating_sub(ALARM_WINDOW_PAST_SECS);
    let window_end = now_utc.saturating_add(ALARM_WINDOW_FUTURE_SECS);
    let expand_start = now_utc.saturating_sub(ALARM_EXPANSION_PADDING_SECS);
    let expand_end = now_utc.saturating_add(ALARM_EXPANSION_PADDING_SECS);

    let candidates =
        index.list_calendar_item_rel_paths_for_range(None, expand_start, expand_end)?;
    let mut fired = Vec::new();

    for (calendar_id, rel_path) in candidates {
        let resource = match calendar_store::read_ics_resource(vault_path, &rel_path) {
            Ok(res) => res,
            Err(err) => {
                eprintln!("No se pudo leer '{rel_path}' al evaluar alarmas: {err}");
                continue;
            }
        };
        let has_any_alarm = !resource.master.alarms.is_empty()
            || resource.overrides.iter().any(|ov| !ov.alarms.is_empty());
        if !has_any_alarm {
            continue;
        }

        let occurrences =
            match expand_occurrences(&resource, &calendar_id, expand_start, expand_end, display_tz)
            {
                Ok(list) => list,
                Err(err) => {
                    eprintln!("No se pudo expandir '{rel_path}' al evaluar alarmas: {err}");
                    continue;
                }
            };

        for occ in occurrences {
            if occ.alarms.is_empty() {
                continue;
            }
            if occ.status.eq_ignore_ascii_case("CANCELLED")
                || (occ.kind == CalendarItemKind::Vtodo
                    && occ.status.eq_ignore_ascii_case("COMPLETED"))
            {
                continue;
            }
            for alarm in &occ.alarms {
                let Some(fire_at) = compute_alarm_fire_utc(&occ, alarm, display_tz) else {
                    continue;
                };
                if fire_at < window_start || fire_at > window_end {
                    continue;
                }
                let alarm_key = format!("{}|{}|{}", occ.uid, occ.occurrence_start, alarm.trigger);
                if index.is_alarm_fired(&alarm_key)? {
                    continue;
                }
                index.mark_alarm_fired(&alarm_key, now_utc)?;
                let summary = if occ.summary.trim().is_empty() {
                    alarm
                        .description
                        .clone()
                        .unwrap_or_else(|| "Recordatorio".to_string())
                } else {
                    occ.summary.clone()
                };
                fired.push(FiredAlarmEvent {
                    uid: occ.uid.clone(),
                    occurrence_start: occ.occurrence_start.clone(),
                    summary,
                    calendar_id: occ.calendar_id.clone(),
                });
            }
        }
    }

    Ok(fired)
}

fn resolve_vault_display_tz(vault_path: &Path) -> Tz {
    calendar_store::init_or_load_calendars(vault_path)
        .ok()
        .and_then(|cfg| {
            cfg.display_timezone
                .as_deref()
                .or(Some(cfg.default_timezone.as_str()))
                .and_then(|name| name.parse::<Tz>().ok())
        })
        .or_else(|| {
            iana_time_zone::get_timezone()
                .ok()
                .and_then(|name| name.trim().parse::<Tz>().ok())
        })
        .unwrap_or(chrono_tz::UTC)
}

/// Spawns the 30s Tokio scheduler loop that evaluates due `VALARM`s, shows native
/// macOS notifications via `tauri-plugin-notification`, and emits `"calendar://alarm-fired"`.
pub fn spawn_alarm_scheduler(
    app: tauri::AppHandle,
    active: Arc<Mutex<Option<ActiveVault>>>,
) -> tokio::task::AbortHandle {
    let handle = tauri::async_runtime::handle().inner().spawn(async move {
        let mut ticker =
            tokio::time::interval(std::time::Duration::from_secs(SCHEDULER_INTERVAL_SECS));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticker.tick().await;
            let snapshot = {
                let guard = active.lock().unwrap_or_else(|e| e.into_inner());
                guard
                    .as_ref()
                    .map(|a| (a.vault_path.clone(), Arc::clone(&a.index)))
            };
            let Some((vault_path, index)) = snapshot else {
                continue;
            };
            let app_for_task = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let display_tz = resolve_vault_display_tz(&vault_path);
                let now_utc = Utc::now().timestamp();
                let fired = {
                    let idx = index.lock().unwrap_or_else(|e| e.into_inner());
                    evaluate_due_alarms(&vault_path, &idx, now_utc, display_tz)
                };
                match fired {
                    Ok(events) => {
                        for ev in events {
                            let _ = app_for_task
                                .notification()
                                .builder()
                                .title(&ev.summary)
                                .body("Recordatorio de FlowNotes")
                                .show();
                            let _ = app_for_task.emit("calendar://alarm-fired", &ev);
                        }
                    }
                    Err(err) => {
                        eprintln!("Error al evaluar alarmas de calendario: {err}");
                    }
                }
            })
            .await;
        }
    });
    handle.abort_handle()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar_ics::{IcsDateTime, ParsedCalendarResource, ParsedComponent};
    use crate::calendar_models::{AlarmDef, CalendarItemKind};
    use crate::calendar_store::{init_or_load_calendars, write_ics_resource};
    use crate::vault::{index_db_path, init_or_load_vault};
    use crate::watcher::EchoSuppressor;
    use chrono::NaiveDate;
    use tempfile::TempDir;

    fn setup_vault_and_index() -> (TempDir, TempDir, SqliteIndex, EchoSuppressor) {
        let vault_dir = TempDir::new().unwrap();
        let app_data_dir = TempDir::new().unwrap();
        init_or_load_vault(vault_dir.path(), app_data_dir.path()).unwrap();
        init_or_load_calendars(vault_dir.path()).unwrap();
        let db_path = index_db_path(app_data_dir.path(), vault_dir.path());
        let index = SqliteIndex::open_or_rebuild(&db_path, vault_dir.path()).unwrap();
        let suppressor = EchoSuppressor::default();
        (vault_dir, app_data_dir, index, suppressor)
    }

    fn write_and_index(
        vault: &Path,
        index: &SqliteIndex,
        suppressor: &EchoSuppressor,
        cal_id: &str,
        resource: &ParsedCalendarResource,
    ) {
        let rel = write_ics_resource(vault, cal_id, resource, suppressor).unwrap();
        index
            .upsert_calendar_resource(cal_id, &rel, 1, resource, &resource.master.body_md)
            .unwrap();
    }

    #[test]
    fn all_day_pt9h_fires_at_0900_local_and_minus_pt15h_fires_previous_day_0900() {
        let (vault_dir, _app_data, index, suppressor) = setup_vault_and_index();
        let vault = vault_dir.path();
        let tz: Tz = "America/Guatemala".parse().unwrap(); // UTC-6 year-round

        let mut master =
            ParsedComponent::new_empty(CalendarItemKind::Vevent, "allday-alarm@fn".to_string());
        master.summary = "Entrega de notas".to_string();
        master.dtstart = Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()));
        master.dtend = Some(IcsDateTime::Date(NaiveDate::from_ymd_opt(2026, 12, 23).unwrap()));
        master.alarms = vec![
            AlarmDef {
                trigger: "PT9H".to_string(),
                related_end: false,
                description: None,
            },
            AlarmDef {
                trigger: "-PT15H".to_string(),
                related_end: false,
                description: None,
            },
            AlarmDef {
                trigger: "-PT39H".to_string(),
                related_end: false,
                description: None,
            },
        ];
        let resource = ParsedCalendarResource {
            uid: master.uid.clone(),
            master,
            overrides: Vec::new(),
            vtimezones: Vec::new(),
            extra_components: Vec::new(),
            cal_extra_props: Vec::new(),
        };
        write_and_index(vault, &index, &suppressor, "docencia", &resource);

        // 2026-12-22 09:00:00 America/Guatemala == 2026-12-22T15:00:00Z (PT9H).
        let same_day_0900 = DateTime::parse_from_rfc3339("2026-12-22T15:00:00Z")
            .unwrap()
            .timestamp();
        let fired_same = evaluate_due_alarms(vault, &index, same_day_0900, tz).unwrap();
        assert_eq!(fired_same.len(), 1);
        assert_eq!(fired_same[0].uid, "allday-alarm@fn");
        assert_eq!(fired_same[0].occurrence_start, "2026-12-22");
        assert_eq!(fired_same[0].summary, "Entrega de notas");
        assert_eq!(fired_same[0].calendar_id, "docencia");

        // 2026-12-21 09:00:00 America/Guatemala == 2026-12-21T15:00:00Z (-PT15H).
        let prev_day_0900 = DateTime::parse_from_rfc3339("2026-12-21T15:00:00Z")
            .unwrap()
            .timestamp();
        let fired_prev = evaluate_due_alarms(vault, &index, prev_day_0900, tz).unwrap();
        assert_eq!(fired_prev.len(), 1);
        assert_eq!(fired_prev[0].uid, "allday-alarm@fn");

        // 2026-12-20 09:00:00 America/Guatemala == 2026-12-20T15:00:00Z (-PT39H).
        let two_days_prior_0900 = DateTime::parse_from_rfc3339("2026-12-20T15:00:00Z")
            .unwrap()
            .timestamp();
        let fired_two_prior =
            evaluate_due_alarms(vault, &index, two_days_prior_0900, tz).unwrap();
        assert_eq!(fired_two_prior.len(), 1);
        assert_eq!(fired_two_prior[0].uid, "allday-alarm@fn");

        // Outside the [now - 60s, now + 5s] window, nothing fires (e.g., 10 minutes earlier).
        let off_window = DateTime::parse_from_rfc3339("2026-12-22T14:50:00Z")
            .unwrap()
            .timestamp();
        assert!(evaluate_due_alarms(vault, &index, off_window, tz)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn timed_valarm_respects_related_end_and_deduplicates_via_fired_alarms() {
        let (vault_dir, _app_data, index, suppressor) = setup_vault_and_index();
        let vault = vault_dir.path();
        let tz: Tz = chrono_tz::UTC;

        // VEVENT 10:00Z - 12:00Z with TRIGGER;RELATED=END:-PT15M -> fires at 11:45Z.
        let mut ev =
            ParsedComponent::new_empty(CalendarItemKind::Vevent, "timed-end@fn".to_string());
        ev.summary = "Examen parcial".to_string();
        ev.dtstart = Some(IcsDateTime::Utc(
            DateTime::parse_from_rfc3339("2026-12-22T10:00:00Z")
                .unwrap()
                .with_timezone(&Utc),
        ));
        ev.dtend = Some(IcsDateTime::Utc(
            DateTime::parse_from_rfc3339("2026-12-22T12:00:00Z")
                .unwrap()
                .with_timezone(&Utc),
        ));
        ev.alarms = vec![AlarmDef {
            trigger: "-PT15M".to_string(),
            related_end: true,
            description: Some("Quedan 15 minutos".to_string()),
        }];
        write_and_index(
            vault,
            &index,
            &suppressor,
            "docencia",
            &ParsedCalendarResource {
                uid: ev.uid.clone(),
                master: ev,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        // VTODO with only DUE (no DTSTART) and -PT30M -> fires at 14:30Z.
        let mut todo =
            ParsedComponent::new_empty(CalendarItemKind::Vtodo, "due-only@fn".to_string());
        todo.summary = "Enviar informe".to_string();
        todo.due = Some(IcsDateTime::Utc(
            DateTime::parse_from_rfc3339("2026-12-22T15:00:00Z")
                .unwrap()
                .with_timezone(&Utc),
        ));
        todo.alarms = vec![AlarmDef {
            trigger: "-PT30M".to_string(),
            related_end: false,
            description: None,
        }];
        write_and_index(
            vault,
            &index,
            &suppressor,
            "estudio",
            &ParsedCalendarResource {
                uid: todo.uid.clone(),
                master: todo,
                overrides: Vec::new(),
                vtimezones: Vec::new(),
                extra_components: Vec::new(),
                cal_extra_props: Vec::new(),
            },
        );

        // At 09:45Z (15 min before DTSTART), RELATED=END alarm must NOT fire.
        let before_start = DateTime::parse_from_rfc3339("2026-12-22T09:45:00Z")
            .unwrap()
            .timestamp();
        assert!(evaluate_due_alarms(vault, &index, before_start, tz)
            .unwrap()
            .is_empty());

        // At 11:45:10Z (inside [now-60, now+5]), fires once.
        let at_end_alarm = DateTime::parse_from_rfc3339("2026-12-22T11:45:10Z")
            .unwrap()
            .timestamp();
        let first = evaluate_due_alarms(vault, &index, at_end_alarm, tz).unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].uid, "timed-end@fn");
        assert_eq!(first[0].calendar_id, "docencia");
        assert!(index
            .is_alarm_fired("timed-end@fn|2026-12-22T10:00:00Z|-PT15M")
            .unwrap());

        // Calling again 20s later (still inside window) must deduplicate via fired_alarms.
        let second = evaluate_due_alarms(vault, &index, at_end_alarm + 20, tz).unwrap();
        assert!(second.is_empty());

        // At 14:30:00Z, DUE-only VTODO alarm fires once.
        let at_due_alarm = DateTime::parse_from_rfc3339("2026-12-22T14:30:00Z")
            .unwrap()
            .timestamp();
        let todo_fired = evaluate_due_alarms(vault, &index, at_due_alarm, tz).unwrap();
        assert_eq!(todo_fired.len(), 1);
        assert_eq!(todo_fired[0].uid, "due-only@fn");
        assert_eq!(todo_fired[0].calendar_id, "estudio");
    }
}
