use crate::calendar_models::{
    AlarmDef, CalendarItemKind, CalendarOccurrence, RecurrenceScope, RecurrenceSpec,
};
use crate::error::AppError;
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use chrono_tz::Tz;
use icalendar::parser::{Component as RawComponent, Property as RawParsedProp};
use rrule::RRuleSet;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;

const PRODID: &str = "-//FlowNotes//Calendar 1.0//ES";
const MAX_RRULE_INSTANCES: u16 = 10_000;
const SECONDS_PER_DAY: i64 = 86_400;
const FUTURE_LOOKAHEAD_DAYS: i64 = 400;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawProp {
    pub name: String,
    pub params: Vec<(String, String)>,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IcsDateTime {
    Date(NaiveDate),
    Floating(NaiveDateTime),
    Zoned(NaiveDateTime, String),
    Utc(DateTime<Utc>),
}

impl IcsDateTime {
    pub fn is_all_day(&self) -> bool {
        matches!(self, Self::Date(_))
    }

    pub fn tzid(&self) -> Option<&str> {
        match self {
            Self::Zoned(_, tz) if !tz.eq_ignore_ascii_case("UTC") => Some(tz.as_str()),
            Self::Zoned(_, _) | Self::Utc(_) | Self::Date(_) | Self::Floating(_) => None,
        }
    }

    pub fn to_utc_secs(&self, fallback_tz: Tz) -> i64 {
        match self {
            Self::Utc(dt) => dt.timestamp(),
            Self::Zoned(ndt, tz_name) => {
                let tz = resolve_tz(tz_name, fallback_tz);
                resolve_local_datetime(tz, *ndt).timestamp()
            }
            Self::Floating(ndt) => resolve_local_datetime(fallback_tz, *ndt).timestamp(),
            Self::Date(d) => {
                let ndt = d.and_hms_opt(0, 0, 0).expect("valid midnight");
                resolve_local_datetime(fallback_tz, ndt).timestamp()
            }
        }
    }

    pub fn to_canonical_key(&self) -> OccKey {
        self.to_canonical_key_in_tz(chrono_tz::UTC)
    }

    pub fn to_canonical_key_in_tz(&self, master_tz: Tz) -> OccKey {
        match self {
            Self::Date(d) => OccKey::Date(*d),
            Self::Utc(dt) => OccKey::UtcSecs(dt.timestamp()),
            Self::Zoned(ndt, tz_name) => {
                let tz = resolve_tz(tz_name, master_tz);
                OccKey::UtcSecs(resolve_local_datetime(tz, *ndt).timestamp())
            }
            Self::Floating(ndt) => OccKey::UtcSecs(resolve_local_datetime(master_tz, *ndt).timestamp()),
        }
    }

    pub fn to_iso_string(&self, display_tz: Tz) -> String {
        match self {
            Self::Date(d) => d.format("%Y-%m-%d").to_string(),
            Self::Utc(dt) => format_dt_in_tz(dt.with_timezone(&display_tz), display_tz),
            Self::Zoned(ndt, tz_name) => {
                let tz = resolve_tz(tz_name, display_tz);
                let dt = resolve_local_datetime(tz, *ndt);
                format_dt_in_tz(dt.with_timezone(&display_tz), display_tz)
            }
            Self::Floating(ndt) => {
                let dt = resolve_local_datetime(display_tz, *ndt);
                format_dt_in_tz(dt, display_tz)
            }
        }
    }

    pub fn to_occurrence_start_iso(&self) -> String {
        match self {
            Self::Date(d) => d.format("%Y-%m-%d").to_string(),
            Self::Utc(dt) => dt.to_rfc3339_opts(SecondsFormat::Secs, true),
            Self::Zoned(ndt, tz_name) => {
                let tz = resolve_tz(tz_name, chrono_tz::UTC);
                let dt = resolve_local_datetime(tz, *ndt);
                format_dt_in_tz(dt, tz)
            }
            Self::Floating(ndt) => ndt.format("%Y-%m-%dT%H:%M:%S").to_string(),
        }
    }

    pub fn to_ics_parts(&self) -> (Vec<(String, String)>, String) {
        match self {
            Self::Date(d) => (
                vec![("VALUE".to_string(), "DATE".to_string())],
                d.format("%Y%m%d").to_string(),
            ),
            Self::Utc(dt) => (Vec::new(), dt.format("%Y%m%dT%H%M%SZ").to_string()),
            Self::Zoned(ndt, tz) if tz.eq_ignore_ascii_case("UTC") => {
                (Vec::new(), ndt.and_utc().format("%Y%m%dT%H%M%SZ").to_string())
            }
            Self::Zoned(ndt, tz) => (
                vec![("TZID".to_string(), tz.clone())],
                ndt.format("%Y%m%dT%H%M%S").to_string(),
            ),
            Self::Floating(ndt) => (Vec::new(), ndt.format("%Y%m%dT%H%M%S").to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum OccKey {
    Date(NaiveDate),
    UtcSecs(i64),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AlarmExtraMeta {
    pub trigger_params: Vec<(String, String)>,
    pub desc_params: Vec<(String, String)>,
    pub extra_props: Vec<RawProp>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedComponent {
    pub kind: CalendarItemKind,
    pub uid: String,
    pub recurrence_id: Option<IcsDateTime>,
    pub dtstamp: Option<DateTime<Utc>>,
    pub created: Option<DateTime<Utc>>,
    pub last_modified: Option<DateTime<Utc>>,
    pub sequence: u32,
    pub summary: String,
    pub description: String,
    pub body_md: String,
    pub desc_conflict: bool,
    pub desc_hash: Option<String>,
    pub location: Option<String>,
    pub url: Option<String>,
    pub dtstart: Option<IcsDateTime>,
    pub dtend: Option<IcsDateTime>,
    pub due: Option<IcsDateTime>,
    pub duration: Option<String>,
    pub completed: Option<DateTime<Utc>>,
    pub percent_complete: Option<u8>,
    pub status: String,
    pub transp: Option<String>,
    pub priority: i32,
    pub rrule: Option<String>,
    pub rdates: Vec<IcsDateTime>,
    pub exdates: Vec<IcsDateTime>,
    pub related_to_uid: Option<String>,
    pub related_to_params: Vec<(String, String)>,
    pub categories: Vec<String>,
    pub color: Option<String>,
    pub color_override: Option<String>,
    pub source_note_id: Option<String>,
    pub note_ids: Vec<String>,
    pub imported_from_uid: Option<String>,
    pub alarms: Vec<AlarmDef>,
    pub alarm_extras: Vec<AlarmExtraMeta>,
    pub extra_alarms: Vec<String>,
    pub extra_props: Vec<RawProp>,
    pub preserved_params: HashMap<String, Vec<(String, String)>>,
}

impl ParsedComponent {
    pub fn new_empty(kind: CalendarItemKind, uid: String) -> Self {
        let default_status = match kind {
            CalendarItemKind::Vevent => "CONFIRMED",
            CalendarItemKind::Vtodo => "NEEDS-ACTION",
        };
        Self {
            kind,
            uid,
            recurrence_id: None,
            dtstamp: None,
            created: None,
            last_modified: None,
            sequence: 0,
            summary: String::new(),
            description: String::new(),
            body_md: String::new(),
            desc_conflict: false,
            desc_hash: None,
            location: None,
            url: None,
            dtstart: None,
            dtend: None,
            due: None,
            duration: None,
            completed: None,
            percent_complete: None,
            status: default_status.to_string(),
            transp: None,
            priority: 0,
            rrule: None,
            rdates: Vec::new(),
            exdates: Vec::new(),
            related_to_uid: None,
            related_to_params: Vec::new(),
            categories: Vec::new(),
            color: None,
            color_override: None,
            source_note_id: None,
            note_ids: Vec::new(),
            imported_from_uid: None,
            alarms: Vec::new(),
            alarm_extras: Vec::new(),
            extra_alarms: Vec::new(),
            extra_props: Vec::new(),
            preserved_params: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCalendarResource {
    pub uid: String,
    pub master: ParsedComponent,
    pub overrides: Vec<ParsedComponent>,
    pub vtimezones: Vec<String>,
    pub extra_components: Vec<String>,
    pub cal_extra_props: Vec<RawProp>,
}

#[derive(Debug, Clone, Default)]
pub struct ComponentPatch {
    pub shift_days: Option<i32>,
    pub summary: Option<String>,
    pub description: Option<String>,
    pub body_md: Option<String>,
    pub location: Option<Option<String>>,
    pub url: Option<Option<String>>,
    pub dtstart: Option<Option<IcsDateTime>>,
    pub dtend: Option<Option<IcsDateTime>>,
    pub due: Option<Option<IcsDateTime>>,
    pub duration: Option<Option<String>>,
    pub status: Option<String>,
    pub transp: Option<Option<String>>,
    pub priority: Option<i32>,
    pub percent_complete: Option<Option<u8>>,
    pub completed: Option<Option<DateTime<Utc>>>,
    pub rrule: Option<Option<String>>,
    pub related_to_uid: Option<Option<String>>,
    pub source_note_id: Option<Option<String>>,
    pub note_ids: Option<Vec<String>>,
    pub categories: Option<Vec<String>>,
    pub color_override: Option<Option<String>>,
    pub alarms: Option<Vec<AlarmDef>>,
    pub delete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecurrenceMutationResult {
    UpdateSingle(ParsedCalendarResource),
    Split {
        truncated_master: ParsedCalendarResource,
        new_series: ParsedCalendarResource,
    },
    Deleted,
}

/// Computes SHA-256 hex of normalized plain-text DESCRIPTION (`\r\n` -> `\n`, trimmed).
pub fn compute_desc_hash(description: &str) -> String {
    let normalized = description.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.trim();
    let mut hasher = Sha256::new();
    hasher.update(trimmed.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Maps RFC 5545 priority ranges onto FlowNotes levels: `1-4 -> 1`, `5 -> 5`, `6-9 -> 9`, else `0`.
pub fn normalize_priority(raw: i32) -> i32 {
    match raw {
        1..=4 => 1,
        5 => 5,
        6..=9 => 9,
        _ => 0,
    }
}

/// Increments `SEQUENCE` and stamps `LAST-MODIFIED` / `DTSTAMP`.
pub fn bump_component_revision(comp: &mut ParsedComponent, now_utc: DateTime<Utc>) {
    comp.sequence = comp.sequence.saturating_add(1);
    comp.last_modified = Some(now_utc);
    comp.dtstamp = Some(now_utc);
}

/// Parses an RFC 5545 DURATION string (e.g. `-PT15M`, `PT9H`, `-P1D`, `P1W2DT3H`).
pub fn parse_rfc5545_duration(raw: &str) -> Option<Duration> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let (sign, rest) = if let Some(r) = s.strip_prefix('-') {
        (-1i64, r)
    } else if let Some(r) = s.strip_prefix('+') {
        (1i64, r)
    } else {
        (1i64, s)
    };
    let rest = rest.strip_prefix('P')?;
    if rest.is_empty() {
        return None;
    }

    let (date_part, time_part) = match rest.split_once('T') {
        Some((d, t)) => (d, t),
        None => (rest, ""),
    };

    let mut total_secs: i64 = 0;
    let mut seen_unit = false;

    if !date_part.is_empty() {
        let mut num_buf = String::new();
        for ch in date_part.chars() {
            if ch.is_ascii_digit() {
                num_buf.push(ch);
            } else {
                let n: i64 = num_buf.parse().ok()?;
                num_buf.clear();
                seen_unit = true;
                match ch {
                    'W' => total_secs = total_secs.checked_add(n.checked_mul(7 * SECONDS_PER_DAY)?)?,
                    'D' => total_secs = total_secs.checked_add(n.checked_mul(SECONDS_PER_DAY)?)?,
                    _ => return None,
                }
            }
        }
        if !num_buf.is_empty() {
            return None;
        }
    }

    if !time_part.is_empty() {
        let mut num_buf = String::new();
        for ch in time_part.chars() {
            if ch.is_ascii_digit() {
                num_buf.push(ch);
            } else {
                let n: i64 = num_buf.parse().ok()?;
                num_buf.clear();
                seen_unit = true;
                match ch {
                    'H' => total_secs = total_secs.checked_add(n.checked_mul(3600)?)?,
                    'M' => total_secs = total_secs.checked_add(n.checked_mul(60)?)?,
                    'S' => total_secs = total_secs.checked_add(n)?,
                    _ => return None,
                }
            }
        }
        if !num_buf.is_empty() {
            return None;
        }
    }

    if !seen_unit {
        return None;
    }
    Some(Duration::seconds(sign * total_secs))
}

/// Parses an RFC 5545 `RRULE` value string into a structured `RecurrenceSpec`.
pub fn parse_rrule_spec(raw: &str) -> RecurrenceSpec {
    let cleaned = raw.trim().strip_prefix("RRULE:").unwrap_or(raw.trim());
    let mut frequency = String::new();
    let mut interval = 1u32;
    let mut days_of_week = Vec::new();
    let mut until = None;
    let mut count = None;

    for part in cleaned.split(';') {
        let Some((k, v)) = part.split_once('=') else {
            continue;
        };
        match k.trim().to_ascii_uppercase().as_str() {
            "FREQ" => frequency = v.trim().to_ascii_uppercase(),
            "INTERVAL" => {
                if let Ok(n) = v.trim().parse::<u32>() {
                    interval = n.max(1);
                }
            }
            "BYDAY" => {
                days_of_week = v
                    .split(',')
                    .map(|d| d.trim().to_ascii_uppercase())
                    .filter(|d| !d.is_empty())
                    .collect();
            }
            "UNTIL" => until = Some(v.trim().to_string()),
            "COUNT" => {
                if let Ok(n) = v.trim().parse::<u32>() {
                    count = Some(n);
                }
            }
            _ => {}
        }
    }

    RecurrenceSpec {
        frequency,
        interval,
        days_of_week,
        until,
        count,
        raw_rrule: Some(cleaned.to_string()),
    }
}

/// Serializes a `RecurrenceSpec` back into an RFC 5545 `RRULE` value string.
pub fn format_rrule_spec(spec: &RecurrenceSpec) -> String {
    if let Some(raw) = spec.raw_rrule.as_deref() {
        let trimmed = raw.trim().strip_prefix("RRULE:").unwrap_or(raw.trim());
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let mut parts = Vec::new();
    if !spec.frequency.trim().is_empty() {
        parts.push(format!("FREQ={}", spec.frequency.trim().to_ascii_uppercase()));
    }
    if spec.interval > 1 {
        parts.push(format!("INTERVAL={}", spec.interval));
    }
    if !spec.days_of_week.is_empty() {
        parts.push(format!(
            "BYDAY={}",
            spec.days_of_week
                .iter()
                .map(|d| d.trim().to_ascii_uppercase())
                .collect::<Vec<_>>()
                .join(",")
        ));
    }
    if let Some(until) = spec.until.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("UNTIL={}", normalize_until_value(until)));
    } else if let Some(count) = spec.count {
        parts.push(format!("COUNT={count}"));
    }
    parts.join(";")
}

/// Parses an ISO/RFC 3339 or compact RFC 5545 date/time string into `IcsDateTime`.
pub fn parse_datetime_input(
    raw: &str,
    default_tz: Option<&str>,
    all_day: bool,
) -> Result<IcsDateTime, AppError> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(AppError::InvalidInput(
            "Fecha/hora vacía en calendario".to_string(),
        ));
    }

    if all_day {
        if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
            return Ok(IcsDateTime::Date(d));
        }
        if let Ok(d) = NaiveDate::parse_from_str(s, "%Y%m%d") {
            return Ok(IcsDateTime::Date(d));
        }
        if s.len() >= 10 {
            if let Ok(d) = NaiveDate::parse_from_str(&s[..10], "%Y-%m-%d") {
                return Ok(IcsDateTime::Date(d));
            }
        }
    }

    if s.len() == 10 {
        if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
            return Ok(IcsDateTime::Date(d));
        }
    }
    if s.len() == 8 && s.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(d) = NaiveDate::parse_from_str(s, "%Y%m%d") {
            return Ok(IcsDateTime::Date(d));
        }
    }

    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        if s.ends_with('Z') || s.ends_with('z') {
            return Ok(IcsDateTime::Utc(dt.with_timezone(&Utc)));
        }
        if let Some(tz_name) = default_tz.filter(|t| !t.trim().is_empty()) {
            if tz_name.eq_ignore_ascii_case("UTC") {
                return Ok(IcsDateTime::Utc(dt.with_timezone(&Utc)));
            }
            let tz = resolve_tz(tz_name, chrono_tz::UTC);
            let ndt = dt.with_timezone(&tz).naive_local();
            return Ok(IcsDateTime::Zoned(ndt, tz_name.to_string()));
        }
        return Ok(IcsDateTime::Utc(dt.with_timezone(&Utc)));
    }

    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y%m%dT%H%M%SZ") {
        return Ok(IcsDateTime::Utc(dt.and_utc()));
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y%m%dT%H%M%S") {
        return Ok(match default_tz.filter(|t| !t.trim().is_empty()) {
            Some(tz_name) if tz_name.eq_ignore_ascii_case("UTC") => IcsDateTime::Utc(dt.and_utc()),
            Some(tz_name) => IcsDateTime::Zoned(dt, tz_name.to_string()),
            None => IcsDateTime::Floating(dt),
        });
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S") {
        return Ok(match default_tz.filter(|t| !t.trim().is_empty()) {
            Some(tz_name) if tz_name.eq_ignore_ascii_case("UTC") => IcsDateTime::Utc(dt.and_utc()),
            Some(tz_name) => IcsDateTime::Zoned(dt, tz_name.to_string()),
            None => IcsDateTime::Floating(dt),
        });
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M") {
        return Ok(match default_tz.filter(|t| !t.trim().is_empty()) {
            Some(tz_name) if tz_name.eq_ignore_ascii_case("UTC") => IcsDateTime::Utc(dt.and_utc()),
            Some(tz_name) => IcsDateTime::Zoned(dt, tz_name.to_string()),
            None => IcsDateTime::Floating(dt),
        });
    }

    Err(AppError::InvalidInput(format!(
        "Formato de fecha/hora inválido: {s}"
    )))
}

/// Parses a single-UID `.ics` resource (`VEVENT` or `VTODO` + its `RECURRENCE-ID` overrides).
pub fn parse_ics_resource(raw: &str) -> Result<ParsedCalendarResource, AppError> {
    let mut resources = parse_ics_bundle(raw)?;
    match resources.len() {
        0 => Err(AppError::InvalidInput(
            "El archivo .ics no contiene ningún componente VEVENT ni VTODO".to_string(),
        )),
        1 => Ok(resources.remove(0)),
        n => Err(AppError::InvalidInput(format!(
            "Se esperaba 1 recurso UID en el archivo .ics, pero se encontraron {n}"
        ))),
    }
}

/// Parses an `.ics` bundle containing one or more `VEVENT`/`VTODO` components, grouping overrides by `UID`.
pub fn parse_ics_bundle(raw: &str) -> Result<Vec<ParsedCalendarResource>, AppError> {
    let cleaned = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let normalized = cleaned.replace("\r\n", "\n").replace('\r', "\n");
    let vtimezones = extract_raw_vtimezones(&normalized);

    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "El contenido .ics está vacío".to_string(),
        ));
    }
    let unfolded = icalendar::parser::unfold(trimmed);
    let calendar = icalendar::parser::read_calendar(&unfolded)
        .map_err(|err| AppError::InvalidInput(format!("Error al parsear .ics: {err}")))?;

    let mut cal_extra_props: Vec<RawProp> = Vec::new();
    let mut extra_components: Vec<String> = Vec::new();
    let mut order: Vec<String> = Vec::new();
    let mut grouped: BTreeMap<String, (Option<ParsedComponent>, Vec<ParsedComponent>)> =
        BTreeMap::new();

    for prop in &calendar.properties {
        let name = prop.name.as_str().to_ascii_uppercase();
        if !matches!(name.as_str(), "VERSION" | "PRODID" | "CALSCALE") {
            cal_extra_props.push(raw_prop_from_parsed(prop));
        }
    }
    for child in &calendar.components {
        let child_name = child.name.as_str().to_ascii_uppercase();
        if child_name == "VEVENT" || child_name == "VTODO" {
            let comp = parse_component(child)?;
            push_grouped_component(&mut order, &mut grouped, comp);
        } else if child_name != "VTIMEZONE" {
            extra_components.push(serialize_raw_subcomponent(child));
        }
    }

    let mut resources = Vec::with_capacity(order.len());
    for uid in order {
        let Some((master_opt, overrides)) = grouped.remove(&uid) else {
            continue;
        };
        let master = match master_opt {
            Some(m) => m,
            None => {
                // Orphan override(s) without a master: promote the earliest override as master
                // so no data is silently discarded.
                let mut iter = overrides.into_iter();
                let promoted = iter.next().ok_or_else(|| {
                    AppError::InvalidInput(format!("Componente vacío para UID {uid}"))
                })?;
                let remaining: Vec<ParsedComponent> = iter.collect();
                resources.push(ParsedCalendarResource {
                    uid: uid.clone(),
                    master: promoted,
                    overrides: remaining,
                    vtimezones: vtimezones.clone(),
                    extra_components: extra_components.clone(),
                    cal_extra_props: cal_extra_props.clone(),
                });
                continue;
            }
        };
        resources.push(ParsedCalendarResource {
            uid,
            master,
            overrides,
            vtimezones: vtimezones.clone(),
            extra_components: extra_components.clone(),
            cal_extra_props: cal_extra_props.clone(),
        });
    }

    Ok(resources)
}

/// Serializes a single `ParsedCalendarResource` into a lossless RFC 5545 `VCALENDAR` string.
pub fn serialize_ics_resource(resource: &ParsedCalendarResource) -> Result<String, AppError> {
    let mut out = String::new();
    write_vcalendar_header(&mut out, &resource.cal_extra_props);
    for vtz in &resource.vtimezones {
        write_vtimezone_block(&mut out, vtz);
    }
    write_component(&mut out, &resource.master)?;
    for ov in &resource.overrides {
        write_component(&mut out, ov)?;
    }
    for extra in &resource.extra_components {
        write_vtimezone_block(&mut out, extra);
    }
    out.push_str("END:VCALENDAR\r\n");
    Ok(out)
}

/// Serializes multiple `ParsedCalendarResource`s into one valid RFC 5545 `VCALENDAR` bundle.
pub fn serialize_ics_bundle(resources: &[ParsedCalendarResource]) -> Result<String, AppError> {
    let mut cal_extra: Vec<RawProp> = Vec::new();
    let mut seen_vtz: HashSet<String> = HashSet::new();
    let mut vtimezones: Vec<&str> = Vec::new();
    let mut seen_extra: HashSet<String> = HashSet::new();
    let mut extra_components: Vec<&str> = Vec::new();

    for res in resources {
        if cal_extra.is_empty() && !res.cal_extra_props.is_empty() {
            cal_extra = res.cal_extra_props.clone();
        }
        for vtz in &res.vtimezones {
            let key = vtz.trim().to_string();
            if !key.is_empty() && seen_vtz.insert(key) {
                vtimezones.push(vtz.as_str());
            }
        }
        for extra in &res.extra_components {
            let key = extra.trim().to_string();
            if !key.is_empty() && seen_extra.insert(key) {
                extra_components.push(extra.as_str());
            }
        }
    }

    let mut out = String::new();
    write_vcalendar_header(&mut out, &cal_extra);
    for vtz in vtimezones {
        write_vtimezone_block(&mut out, vtz);
    }
    for res in resources {
        write_component(&mut out, &res.master)?;
        for ov in &res.overrides {
            write_component(&mut out, ov)?;
        }
    }
    for extra in extra_components {
        write_vtimezone_block(&mut out, extra);
    }
    out.push_str("END:VCALENDAR\r\n");
    Ok(out)
}

/// Expands a resource's occurrences overlapping `[range_start_utc, range_end_utc]` in `display_tz`.
pub fn expand_occurrences(
    resource: &ParsedCalendarResource,
    calendar_id: &str,
    range_start_utc: i64,
    range_end_utc: i64,
    display_tz: Tz,
) -> Result<Vec<CalendarOccurrence>, AppError> {
    expand_occurrences_internal(
        resource,
        calendar_id,
        range_start_utc,
        range_end_utc,
        display_tz,
        false,
    )
}

/// Applies a `This`, `Following`, or `All` mutation to a resource, returning an updated resource,
/// a split `(truncated_master, new_series)`, or `Deleted`.
pub fn apply_recurrence_mutation(
    resource: &ParsedCalendarResource,
    scope: RecurrenceScope,
    occurrence_start: Option<&str>,
    patch: ComponentPatch,
    new_uid: &str,
) -> Result<RecurrenceMutationResult, AppError> {
    let now_utc = Utc::now();
    let is_recurring = resource.master.rrule.is_some() || !resource.master.rdates.is_empty();

    match scope {
        RecurrenceScope::All => apply_all_mutation(resource, patch, now_utc),
        RecurrenceScope::This => {
            if !is_recurring {
                return apply_all_mutation(resource, patch, now_utc);
            }
            let occ_str = occurrence_start.ok_or_else(|| {
                AppError::InvalidInput(
                    "Se requiere occurrenceStart para modificar una sola ocurrencia".to_string(),
                )
            })?;
            let master_tz = component_tz(&resource.master, chrono_tz::UTC);
            let rec_id = parse_occurrence_id_matching_master(occ_str, &resource.master)?;
            let target_key = rec_id.to_canonical_key_in_tz(master_tz);
            let mut updated = resource.clone();

            if patch.delete {
                if !updated
                    .master
                    .exdates
                    .iter()
                    .any(|e| e.to_canonical_key_in_tz(master_tz) == target_key)
                {
                    updated.master.exdates.push(rec_id);
                }
                updated.overrides.retain(|ov| {
                    ov.recurrence_id
                        .as_ref()
                        .map(|r| r.to_canonical_key_in_tz(master_tz) != target_key)
                        .unwrap_or(true)
                });
                bump_component_revision(&mut updated.master, now_utc);
                return Ok(RecurrenceMutationResult::UpdateSingle(updated));
            }

            let existing_pos = updated.overrides.iter().position(|ov| {
                ov.recurrence_id
                    .as_ref()
                    .map(|r| r.to_canonical_key_in_tz(master_tz) == target_key)
                    .unwrap_or(false)
            });

            let mut ov = if let Some(idx) = existing_pos {
                updated.overrides.remove(idx)
            } else {
                build_override_from_master(&updated.master, &rec_id)
            };
            apply_patch_to_component(&mut ov, &patch, now_utc)?;
            ov.rrule = None;
            ov.rdates.clear();
            ov.exdates.clear();
            ov.recurrence_id = Some(rec_id);
            normalize_component(&mut ov);
            bump_component_revision(&mut ov, now_utc);
            updated.overrides.push(ov);
            Ok(RecurrenceMutationResult::UpdateSingle(updated))
        }
        RecurrenceScope::Following => {
            if !is_recurring {
                return apply_all_mutation(resource, patch, now_utc);
            }
            let occ_str = occurrence_start.ok_or_else(|| {
                AppError::InvalidInput(
                    "Se requiere occurrenceStart para modificar esta y las siguientes".to_string(),
                )
            })?;
            let master_tz = component_tz(&resource.master, chrono_tz::UTC);
            let cutoff_dt = parse_occurrence_id_matching_master(occ_str, &resource.master)?;
            let cutoff_key = cutoff_dt.to_canonical_key_in_tz(master_tz);
            let master_anchor = master_anchor_dt(&resource.master).ok_or_else(|| {
                AppError::InvalidInput("La serie recurrente no tiene DTSTART ni DUE".to_string())
            })?;

            // Determine whether cutoff is the first occurrence of the series.
            let first_key = first_occurrence_key(&resource.master)
                .unwrap_or_else(|| master_anchor.to_canonical_key_in_tz(master_tz));
            if occ_key_lte(&cutoff_key, &first_key, master_tz) {
                return apply_all_mutation(resource, patch, now_utc);
            }

            let mut truncated = resource.clone();
            if let Some(old_rrule) = truncated.master.rrule.clone() {
                truncated.master.rrule = Some(truncate_rrule_until(&old_rrule, &cutoff_dt));
            }
            truncated
                .master
                .exdates
                .retain(|d| occ_key_lt(&d.to_canonical_key_in_tz(master_tz), &cutoff_key, master_tz));
            truncated
                .master
                .rdates
                .retain(|d| occ_key_lt(&d.to_canonical_key_in_tz(master_tz), &cutoff_key, master_tz));
            truncated.overrides.retain(|ov| {
                ov.recurrence_id
                    .as_ref()
                    .map(|r| occ_key_lt(&r.to_canonical_key_in_tz(master_tz), &cutoff_key, master_tz))
                    .unwrap_or(false)
            });
            bump_component_revision(&mut truncated.master, now_utc);

            if patch.delete {
                return Ok(RecurrenceMutationResult::UpdateSingle(truncated));
            }

            let count_before = count_occurrences_before(&resource.master, &cutoff_key);
            let old_rrule = resource.master.rrule.clone();
            let old_dtstart = resource.master.dtstart.clone();
            let old_dtend = resource.master.dtend.clone();
            let old_due = resource.master.due.clone();

            let mut new_series = regenerate_resource_uid(resource, new_uid);
            new_series.master.imported_from_uid = None;
            new_series.master.sequence = 0;
            new_series.master.created = Some(now_utc);
            new_series.master.last_modified = Some(now_utc);
            new_series.master.dtstamp = Some(now_utc);

            // Re-anchor new series at cutoff_dt preserving original duration / due offset.
            if let Some(orig_start) = old_dtstart.as_ref() {
                new_series.master.dtstart = Some(cutoff_dt.clone());
                if let Some(orig_end) = old_dtend.as_ref() {
                    new_series.master.dtend =
                        Some(shift_preserving_offset(orig_start, &cutoff_dt, orig_end, master_tz));
                }
                if let Some(orig_due) = old_due.as_ref() {
                    new_series.master.due =
                        Some(shift_preserving_offset(orig_start, &cutoff_dt, orig_due, master_tz));
                }
            } else if old_due.is_some() {
                new_series.master.due = Some(cutoff_dt.clone());
                if new_series.master.kind == CalendarItemKind::Vtodo
                    && new_series.master.rrule.is_some()
                {
                    new_series.master.dtstart = Some(cutoff_dt.clone());
                }
            }

            // Adjust COUNT for remaining occurrences if patch does not override RRULE.
            if patch.rrule.is_none() {
                if let Some(rrule_str) = new_series.master.rrule.clone() {
                    if let Some(adjusted) = adjust_rrule_count(&rrule_str, count_before) {
                        new_series.master.rrule = Some(adjusted);
                    }
                }
            }

            apply_patch_to_component(&mut new_series.master, &patch, now_utc)?;
            normalize_component(&mut new_series.master);

            let structure_changed =
                rrule_structure_changed(old_rrule.as_deref(), new_series.master.rrule.as_deref());
            if structure_changed {
                new_series.overrides.clear();
                new_series.master.exdates.clear();
                new_series.master.rdates.clear();
            } else {
                new_series
                    .master
                    .exdates
                    .retain(|d| !occ_key_lt(&d.to_canonical_key_in_tz(master_tz), &cutoff_key, master_tz));
                new_series
                    .master
                    .rdates
                    .retain(|d| !occ_key_lt(&d.to_canonical_key_in_tz(master_tz), &cutoff_key, master_tz));
                new_series.overrides.retain(|ov| {
                    ov.recurrence_id
                        .as_ref()
                        .map(|r| !occ_key_lt(&r.to_canonical_key_in_tz(master_tz), &cutoff_key, master_tz))
                        .unwrap_or(false)
                });
                for ov in &mut new_series.overrides {
                    ov.uid = new_uid.to_string();
                }
                if let Some(new_anchor) = master_anchor_dt(&new_series.master).cloned() {
                    shift_dependent_series_dates(&mut new_series, &cutoff_dt, &new_anchor, master_tz);
                }
            }

            Ok(RecurrenceMutationResult::Split {
                truncated_master: truncated,
                new_series,
            })
        }
    }
}

/// Finds the active occurrence of a `VTODO` and whether future pending occurrences remain:
/// returns the oldest uncompleted occurrence within `lookback_days`, or the earliest upcoming `>= now`.
pub fn find_active_todo_occurrence(
    resource: &ParsedCalendarResource,
    now_utc: i64,
    lookback_days: u32,
) -> Result<Option<(String, bool)>, AppError> {
    let tz = component_tz(&resource.master, chrono_tz::UTC);
    Ok(active_todo_detail(resource, now_utc, lookback_days, tz)?
        .map(|(occ, more)| (occ.occurrence_start, more)))
}

pub fn active_todo_detail(
    resource: &ParsedCalendarResource,
    now_utc: i64,
    lookback_days: u32,
    display_tz: Tz,
) -> Result<Option<(CalendarOccurrence, bool)>, AppError> {
    if resource.master.kind != CalendarItemKind::Vtodo {
        return Ok(None);
    }
    let Some(anchor) = master_anchor_dt(&resource.master) else {
        return Ok(None);
    };
    let window_start = now_utc - i64::from(lookback_days) * SECONDS_PER_DAY;
    let window_end = now_utc + FUTURE_LOOKAHEAD_DAYS * SECONDS_PER_DAY;

    let pending_in = |start, end| -> Result<Option<(CalendarOccurrence, bool)>, AppError> {
        let occurrences = expand_occurrences_internal(resource, "", start, end, display_tz, true)?;
        let mut pending = occurrences.into_iter().filter(|occ| {
            !occ.status.eq_ignore_ascii_case("COMPLETED")
                && !occ.status.eq_ignore_ascii_case("CANCELLED")
        });
        Ok(pending
            .next()
            .map(|first| (first, pending.next().is_some())))
    };
    if let Some(active) = pending_in(window_start, window_end)? {
        return Ok(Some(active));
    }

    // A sparse rule or an explicit RDATE can fall beyond the normal calendar window.
    let master = &resource.master;
    let tz = component_tz(master, display_tz);
    let mut last = master
        .rdates
        .iter()
        .chain(
            resource
                .overrides
                .iter()
                .filter_map(|ov| ov.dtstart.as_ref().or(ov.due.as_ref())),
        )
        .map(|date| date.to_utc_secs(tz))
        .max()
        .unwrap_or(window_end);
    if let Some(rule) = &master.rrule {
        let after = Utc
            .timestamp_opt(window_end, 0)
            .single()
            .ok_or_else(|| AppError::InvalidInput("Fecha fuera de rango".into()))?
            .with_timezone(&rrule::Tz::UTC);
        let count = u16::try_from(resource.overrides.len() + 2)
            .unwrap_or(MAX_RRULE_INSTANCES)
            .min(MAX_RRULE_INSTANCES);
        if let Some(date) = build_rrule_set(anchor, rule, &master.exdates, tz)?
            .after(after)
            .all(count)
            .dates
            .last()
        {
            last = last.max(date.timestamp() + SECONDS_PER_DAY);
        }
    }
    if last > window_end {
        pending_in(window_end + 1, last)
    } else {
        Ok(None)
    }
}

/// Summarizes overdue occurrences of a `VTODO` within the last `lookback_days`:
/// returns `(oldest_overdue_occurrence_start_iso, missed_count)`.
pub fn compute_overdue_summary(
    resource: &ParsedCalendarResource,
    now_utc: i64,
    lookback_days: u32,
    display_tz: Tz,
) -> Result<Option<(String, u32)>, AppError> {
    if resource.master.kind != CalendarItemKind::Vtodo {
        return Ok(None);
    }
    if master_anchor_dt(&resource.master).is_none() {
        return Ok(None);
    }
    let comp_tz = component_tz(&resource.master, display_tz);
    let window_start = now_utc - (lookback_days as i64) * SECONDS_PER_DAY;

    let all_occs = expand_occurrences_internal(resource, "", window_start, now_utc, comp_tz, true)?;
    let mut overdue: Vec<String> = Vec::new();

    for occ in all_occs {
        let st = occ.status.to_ascii_uppercase();
        if st == "COMPLETED" || st == "CANCELLED" {
            continue;
        }
        if is_todo_occurrence_overdue(&occ, now_utc, comp_tz) {
            overdue.push(occ.occurrence_start);
        }
    }

    if overdue.is_empty() {
        Ok(None)
    } else {
        Ok(Some((overdue[0].clone(), overdue.len() as u32)))
    }
}

/// Clones a resource with a new UID across master and overrides, recording the original UID in
/// `X-FLOWNOTES-IMPORTED-FROM-UID`.
pub fn regenerate_resource_uid(
    resource: &ParsedCalendarResource,
    new_uid: &str,
) -> ParsedCalendarResource {
    let original_uid = resource.uid.clone();
    let mut cloned = resource.clone();
    cloned.uid = new_uid.to_string();
    cloned.master.uid = new_uid.to_string();
    cloned.master.imported_from_uid = Some(original_uid);
    for ov in &mut cloned.overrides {
        ov.uid = new_uid.to_string();
    }
    cloned
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

fn push_grouped_component(
    order: &mut Vec<String>,
    grouped: &mut BTreeMap<String, (Option<ParsedComponent>, Vec<ParsedComponent>)>,
    comp: ParsedComponent,
) {
    let uid = comp.uid.clone();
    if !grouped.contains_key(&uid) {
        order.push(uid.clone());
        grouped.insert(uid.clone(), (None, Vec::new()));
    }
    let entry = grouped.get_mut(&uid).expect("entry exists");
    if comp.recurrence_id.is_some() {
        entry.1.push(comp);
    } else {
        entry.0 = Some(comp);
    }
}

fn extract_raw_vtimezones(normalized_lf: &str) -> Vec<String> {
    let mut blocks = Vec::new();
    let mut current: Option<Vec<&str>> = None;
    let mut depth = 0usize;

    for line in normalized_lf.split('\n') {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VTIMEZONE") {
            depth += 1;
            if depth == 1 {
                current = Some(vec![line]);
                continue;
            }
        }
        if let Some(ref mut buf) = current {
            buf.push(line);
            if trimmed.eq_ignore_ascii_case("BEGIN:DAYLIGHT")
                || trimmed.eq_ignore_ascii_case("BEGIN:STANDARD")
            {
                // Subcomponents stay nested inside the single VTIMEZONE block.
            } else if trimmed.eq_ignore_ascii_case("END:VTIMEZONE") {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    let block = buf.join("\r\n");
                    blocks.push(block);
                    current = None;
                }
            }
        }
    }
    blocks
}

fn raw_prop_from_parsed(prop: &RawParsedProp<'_>) -> RawProp {
    RawProp {
        name: prop.name.as_str().to_ascii_uppercase(),
        params: prop
            .params
            .iter()
            .map(|p| {
                (
                    p.key.as_str().to_ascii_uppercase(),
                    p.val
                        .as_ref()
                        .map(|v| v.as_str().to_string())
                        .unwrap_or_default(),
                )
            })
            .collect(),
        value: prop.val.as_str().to_string(),
    }
}

fn parse_component(raw: &RawComponent<'_>) -> Result<ParsedComponent, AppError> {
    let kind = match raw.name.as_str().to_ascii_uppercase().as_str() {
        "VEVENT" => CalendarItemKind::Vevent,
        "VTODO" => CalendarItemKind::Vtodo,
        other => {
            return Err(AppError::InvalidInput(format!(
                "Componente RFC 5545 no soportado: {other}"
            )));
        }
    };

    let mut comp = ParsedComponent::new_empty(kind, String::new());
    let mut raw_body_md: Option<String> = None;
    let mut saw_desc = false;

    for prop in &raw.properties {
        let rp = raw_prop_from_parsed(prop);
        match rp.name.as_str() {
            "UID" => comp.uid = rp.value.trim().to_string(),
            "RECURRENCE-ID" => {
                comp.recurrence_id = Some(parse_ics_datetime(&rp.value, &rp.params)?);
            }
            "DTSTAMP" => comp.dtstamp = parse_utc_timestamp(&rp.value),
            "CREATED" => comp.created = parse_utc_timestamp(&rp.value),
            "LAST-MODIFIED" => comp.last_modified = parse_utc_timestamp(&rp.value),
            "SEQUENCE" => comp.sequence = rp.value.trim().parse::<u32>().unwrap_or(0),
            "SUMMARY" => {
                comp.summary = unescape_text(&rp.value);
                save_preserved_params(&mut comp.preserved_params, "SUMMARY", &rp.params);
            }
            "DESCRIPTION" => {
                comp.description = unescape_text(&rp.value);
                saw_desc = true;
                save_preserved_params(&mut comp.preserved_params, "DESCRIPTION", &rp.params);
            }
            "LOCATION" => {
                let loc = unescape_text(&rp.value);
                comp.location = if loc.is_empty() { None } else { Some(loc) };
                save_preserved_params(&mut comp.preserved_params, "LOCATION", &rp.params);
            }
            "URL" => {
                let u = rp.value.trim().to_string();
                comp.url = if u.is_empty() { None } else { Some(u) };
                save_preserved_params(&mut comp.preserved_params, "URL", &rp.params);
            }
            "DTSTART" => comp.dtstart = Some(parse_ics_datetime(&rp.value, &rp.params)?),
            "DTEND" => comp.dtend = Some(parse_ics_datetime(&rp.value, &rp.params)?),
            "DUE" => comp.due = Some(parse_ics_datetime(&rp.value, &rp.params)?),
            "DURATION" => {
                let d = rp.value.trim().to_string();
                comp.duration = if d.is_empty() { None } else { Some(d) };
            }
            "COMPLETED" => comp.completed = parse_utc_timestamp(&rp.value),
            "PERCENT-COMPLETE" => {
                comp.percent_complete = rp
                    .value
                    .trim()
                    .parse::<u8>()
                    .ok()
                    .map(|p| p.min(100));
            }
            "STATUS" => {
                let st = rp.value.trim().to_ascii_uppercase();
                if !st.is_empty() {
                    comp.status = st;
                }
            }
            "TRANSP" => {
                let t = rp.value.trim().to_ascii_uppercase();
                comp.transp = if t.is_empty() { None } else { Some(t) };
            }
            "PRIORITY" => {
                let raw_p = rp.value.trim().parse::<i32>().unwrap_or(0);
                comp.priority = normalize_priority(raw_p);
            }
            "RRULE" => {
                let rr = rp.value.trim().to_string();
                comp.rrule = if rr.is_empty() { None } else { Some(rr) };
            }
            "RDATE" => {
                parse_date_list_prop(rp, &mut comp.rdates, &mut comp.extra_props);
            }
            "EXDATE" => {
                parse_date_list_prop(rp, &mut comp.exdates, &mut comp.extra_props);
            }
            "RELATED-TO" => {
                let reltype = rp
                    .params
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("RELTYPE"))
                    .map(|(_, v)| v.to_ascii_uppercase());
                let is_parent = reltype.as_deref().map(|r| r == "PARENT").unwrap_or(true);
                if is_parent && comp.related_to_uid.is_none() {
                    let v = unescape_text(&rp.value).trim().to_string();
                    if !v.is_empty() {
                        comp.related_to_uid = Some(v);
                        comp.related_to_params = rp.params;
                    }
                } else {
                    comp.extra_props.push(rp);
                }
            }
            "CATEGORIES" => {
                for cat in split_text_list(&rp.value) {
                    let c = cat.trim().to_string();
                    if !c.is_empty() && !comp.categories.contains(&c) {
                        comp.categories.push(c);
                    }
                }
            }
            "COLOR" => {
                let c = rp.value.trim().to_string();
                comp.color = if c.is_empty() { None } else { Some(c) };
            }
            "X-FLOWNOTES-BODY-MD" => {
                raw_body_md = Some(unescape_text(&rp.value));
            }
            "X-FLOWNOTES-DESC-HASH" => {
                let h = rp.value.trim().to_ascii_lowercase();
                comp.desc_hash = if h.is_empty() { None } else { Some(h) };
            }
            "X-FLOWNOTES-COLOR" => {
                let c = rp.value.trim().to_string();
                comp.color_override = if c.is_empty() { None } else { Some(c) };
            }
            "X-FLOWNOTES-SOURCE-NOTE-ID" => {
                let id = rp.value.trim().to_string();
                comp.source_note_id = if id.is_empty() { None } else { Some(id) };
            }
            "X-FLOWNOTES-NOTE-IDS" | "X-FLOWNOTES-LINKED-NOTE-IDS" => {
                for id in split_text_list(&rp.value) {
                    let trimmed = id.trim().to_string();
                    if !trimmed.is_empty() && !comp.note_ids.contains(&trimmed) {
                        comp.note_ids.push(trimmed);
                    }
                }
            }
            "X-FLOWNOTES-IMPORTED-FROM-UID" => {
                let orig = rp.value.trim().to_string();
                comp.imported_from_uid = if orig.is_empty() { None } else { Some(orig) };
            }
            _ => comp.extra_props.push(rp),
        }
    }

    if comp.uid.is_empty() {
        return Err(AppError::InvalidInput(
            "El componente RFC 5545 no contiene UID".to_string(),
        ));
    }

    // Resolve DESCRIPTION vs X-FLOWNOTES-BODY-MD conflict using X-FLOWNOTES-DESC-HASH.
    if let Some(bm) = raw_body_md {
        let actual_hash = compute_desc_hash(&comp.description);
        let matches_hash = comp
            .desc_hash
            .as_deref()
            .map(|h| h.eq_ignore_ascii_case(&actual_hash))
            .unwrap_or(false);
        let no_stored_hash_and_empty =
            comp.desc_hash.is_none() && (!saw_desc || comp.description.trim().is_empty());
        if matches_hash || no_stored_hash_and_empty {
            comp.body_md = bm;
            comp.desc_conflict = false;
        } else {
            comp.body_md = comp.description.clone();
            comp.desc_conflict = true;
        }
    } else {
        comp.body_md = comp.description.clone();
        comp.desc_conflict = false;
    }

    // Parse VALARM subcomponents (DISPLAY typed with lossless extra metadata; non-DISPLAY preserved verbatim).
    for child in &raw.components {
        if child.name.as_str().eq_ignore_ascii_case("VALARM") {
            let mut action = String::new();
            let mut trigger = None;
            let mut trigger_params = Vec::new();
            let mut related_end = false;
            let mut desc = None;
            let mut desc_params = Vec::new();
            let mut extra_props = Vec::new();
            for prop in &child.properties {
                let rp = raw_prop_from_parsed(prop);
                match rp.name.as_str() {
                    "ACTION" => action = rp.value.trim().to_ascii_uppercase(),
                    "TRIGGER" => {
                        trigger = Some(rp.value.trim().to_string());
                        related_end = rp
                            .params
                            .iter()
                            .find(|(k, _)| k.eq_ignore_ascii_case("RELATED"))
                            .map(|(_, v)| v.eq_ignore_ascii_case("END"))
                            .unwrap_or(false);
                        trigger_params = rp.params;
                    }
                    "DESCRIPTION" => {
                        let d = unescape_text(&rp.value);
                        desc = if d.is_empty() { None } else { Some(d) };
                        desc_params = rp.params;
                    }
                    _ => extra_props.push(rp),
                }
            }
            if action == "DISPLAY" {
                if let Some(trig) = trigger.filter(|t| !t.is_empty()) {
                    comp.alarms.push(AlarmDef {
                        trigger: trig,
                        related_end,
                        description: desc,
                    });
                    comp.alarm_extras.push(AlarmExtraMeta {
                        trigger_params,
                        desc_params,
                        extra_props,
                    });
                }
            } else {
                comp.extra_alarms.push(serialize_raw_subcomponent(child));
            }
        }
    }

    normalize_component(&mut comp);
    Ok(comp)
}

fn parse_date_list_prop(
    rp: RawProp,
    target: &mut Vec<IcsDateTime>,
    extra_props: &mut Vec<RawProp>,
) {
    let is_period = rp
        .params
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("VALUE"))
        .map(|(_, v)| v.eq_ignore_ascii_case("PERIOD"))
        .unwrap_or(false);
    if is_period {
        extra_props.push(rp);
        return;
    }

    let mut unparsed = Vec::new();
    for val in rp.value.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        match parse_ics_datetime(val, &rp.params) {
            Ok(dt) => target.push(dt),
            Err(_) => unparsed.push(val.to_string()),
        }
    }
    if !unparsed.is_empty() {
        extra_props.push(RawProp {
            name: rp.name,
            params: rp.params,
            value: unparsed.join(","),
        });
    }
}

fn save_preserved_params(
    map: &mut HashMap<String, Vec<(String, String)>>,
    key: &str,
    params: &[(String, String)],
) {
    if !params.is_empty() {
        map.insert(key.to_string(), params.to_vec());
    }
}

fn parse_ics_datetime(raw: &str, params: &[(String, String)]) -> Result<IcsDateTime, AppError> {
    let val = raw.trim();
    let is_date_param = params
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("VALUE"))
        .map(|(_, v)| v.eq_ignore_ascii_case("DATE"))
        .unwrap_or(false);
    if is_date_param || (val.len() == 8 && val.bytes().all(|b| b.is_ascii_digit())) {
        let d = NaiveDate::parse_from_str(val, "%Y%m%d").map_err(|_| {
            AppError::InvalidInput(format!("Fecha VALUE=DATE inválida: {val}"))
        })?;
        return Ok(IcsDateTime::Date(d));
    }

    if val.ends_with('Z') || val.ends_with('z') {
        let ndt = NaiveDateTime::parse_from_str(&val[..val.len() - 1], "%Y%m%dT%H%M%S")
            .map_err(|_| AppError::InvalidInput(format!("Timestamp UTC inválido: {val}")))?;
        return Ok(IcsDateTime::Utc(ndt.and_utc()));
    }

    let ndt = NaiveDateTime::parse_from_str(val, "%Y%m%dT%H%M%S")
        .or_else(|_| NaiveDateTime::parse_from_str(val, "%Y%m%dT%H%M"))
        .map_err(|_| AppError::InvalidInput(format!("Fecha/hora RFC 5545 inválida: {val}")))?;

    if let Some((_, tzid)) = params
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("TZID"))
        .filter(|(_, v)| !v.trim().is_empty())
    {
        let tz = tzid.trim();
        if tz.eq_ignore_ascii_case("UTC") {
            Ok(IcsDateTime::Utc(ndt.and_utc()))
        } else {
            Ok(IcsDateTime::Zoned(ndt, tz.to_string()))
        }
    } else {
        Ok(IcsDateTime::Floating(ndt))
    }
}

fn parse_utc_timestamp(raw: &str) -> Option<DateTime<Utc>> {
    let val = raw.trim();
    if val.ends_with('Z') || val.ends_with('z') {
        NaiveDateTime::parse_from_str(&val[..val.len() - 1], "%Y%m%dT%H%M%S")
            .ok()
            .map(|ndt| ndt.and_utc())
    } else {
        NaiveDateTime::parse_from_str(val, "%Y%m%dT%H%M%S")
            .ok()
            .map(|ndt| ndt.and_utc())
    }
}

pub(crate) fn normalize_component(comp: &mut ParsedComponent) {
    comp.priority = normalize_priority(comp.priority);

    match comp.kind {
        CalendarItemKind::Vevent => {
            if let Some(IcsDateTime::Date(start_date)) = comp.dtstart {
                if comp.duration.is_none() {
                    let needs_exclusive_bump = match comp.dtend {
                        None => true,
                        Some(IcsDateTime::Date(end_date)) => end_date <= start_date,
                        Some(_) => false,
                    };
                    if needs_exclusive_bump {
                        if let Some(next_day) = start_date.succ_opt() {
                            comp.dtend = Some(IcsDateTime::Date(next_day));
                        }
                    }
                }
            }
        }
        CalendarItemKind::Vtodo => {
            // RFC 5545 §3.8.5.3: recurring VTODO must carry DTSTART matching DUE.
            if comp.rrule.is_some() && comp.dtstart.is_none() {
                if let Some(due_dt) = comp.due.clone() {
                    comp.dtstart = Some(due_dt);
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Serialization helpers
// ---------------------------------------------------------------------------

fn write_vcalendar_header(out: &mut String, cal_extra_props: &[RawProp]) {
    out.push_str("BEGIN:VCALENDAR\r\n");
    out.push_str("VERSION:2.0\r\n");
    write_prop(out, "PRODID", &[], PRODID);
    out.push_str("CALSCALE:GREGORIAN\r\n");
    for prop in cal_extra_props {
        write_prop(out, &prop.name, &prop.params, &prop.value);
    }
}

fn write_vtimezone_block(out: &mut String, vtz: &str) {
    let normalized = vtz.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.trim_matches('\n');
    if trimmed.is_empty() {
        return;
    }
    for line in trimmed.split('\n') {
        out.push_str(line);
        out.push_str("\r\n");
    }
}

fn write_component(out: &mut String, raw_comp: &ParsedComponent) -> Result<(), AppError> {
    let mut comp = raw_comp.clone();
    normalize_component(&mut comp);

    let comp_name = match comp.kind {
        CalendarItemKind::Vevent => "VEVENT",
        CalendarItemKind::Vtodo => "VTODO",
    };
    let _ = write!(out, "BEGIN:{comp_name}\r\n");

    write_prop(out, "UID", &[], &comp.uid);
    if let Some(rec_id) = &comp.recurrence_id {
        let (params, val) = rec_id.to_ics_parts();
        write_prop(out, "RECURRENCE-ID", &params, &val);
    }
    let dtstamp = comp.dtstamp.unwrap_or_else(Utc::now);
    write_prop(out, "DTSTAMP", &[], &format_utc_ts(dtstamp));
    if let Some(created) = comp.created {
        write_prop(out, "CREATED", &[], &format_utc_ts(created));
    }
    if let Some(last_mod) = comp.last_modified {
        write_prop(out, "LAST-MODIFIED", &[], &format_utc_ts(last_mod));
    }
    write_prop(out, "SEQUENCE", &[], &comp.sequence.to_string());

    let summary_params = comp
        .preserved_params
        .get("SUMMARY")
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    write_prop(out, "SUMMARY", summary_params, &escape_text(&comp.summary));

    if !comp.description.is_empty() || comp.preserved_params.contains_key("DESCRIPTION") {
        let desc_params = comp
            .preserved_params
            .get("DESCRIPTION")
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        write_prop(
            out,
            "DESCRIPTION",
            desc_params,
            &escape_text(&comp.description),
        );
    }

    if let Some(loc) = comp.location.as_deref().filter(|s| !s.is_empty()) {
        let loc_params = comp
            .preserved_params
            .get("LOCATION")
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        write_prop(out, "LOCATION", loc_params, &escape_text(loc));
    }
    if let Some(url) = comp.url.as_deref().filter(|s| !s.is_empty()) {
        let url_params = comp
            .preserved_params
            .get("URL")
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        write_prop(out, "URL", url_params, url);
    }

    if let Some(dtstart) = &comp.dtstart {
        let (params, val) = dtstart.to_ics_parts();
        write_prop(out, "DTSTART", &params, &val);
    }
    if let Some(dtend) = &comp.dtend {
        let (params, val) = dtend.to_ics_parts();
        write_prop(out, "DTEND", &params, &val);
    }
    if let Some(due) = &comp.due {
        let (params, val) = due.to_ics_parts();
        write_prop(out, "DUE", &params, &val);
    }
    if let Some(dur) = comp.duration.as_deref().filter(|s| !s.is_empty()) {
        write_prop(out, "DURATION", &[], dur);
    }

    if comp.kind == CalendarItemKind::Vtodo {
        if let Some(completed) = comp.completed {
            write_prop(out, "COMPLETED", &[], &format_utc_ts(completed));
        }
        if let Some(pct) = comp.percent_complete {
            write_prop(out, "PERCENT-COMPLETE", &[], &pct.min(100).to_string());
        }
    }

    if !comp.status.is_empty() {
        write_prop(out, "STATUS", &[], &comp.status);
    }
    if let Some(transp) = comp.transp.as_deref().filter(|s| !s.is_empty()) {
        write_prop(out, "TRANSP", &[], transp);
    }
    if comp.priority != 0 || comp.kind == CalendarItemKind::Vtodo {
        write_prop(out, "PRIORITY", &[], &comp.priority.to_string());
    }

    if let Some(rrule) = comp.rrule.as_deref().filter(|s| !s.is_empty()) {
        let cleaned = rrule.trim().strip_prefix("RRULE:").unwrap_or(rrule.trim());
        write_prop(out, "RRULE", &[], cleaned);
    }
    for rdate in &comp.rdates {
        let (params, val) = rdate.to_ics_parts();
        write_prop(out, "RDATE", &params, &val);
    }
    for exdate in &comp.exdates {
        let (params, val) = exdate.to_ics_parts();
        write_prop(out, "EXDATE", &params, &val);
    }

    if let Some(parent_uid) = comp.related_to_uid.as_deref().filter(|s| !s.is_empty()) {
        let params = if comp.related_to_params.is_empty() {
            vec![("RELTYPE".to_string(), "PARENT".to_string())]
        } else {
            comp.related_to_params.clone()
        };
        write_prop(out, "RELATED-TO", &params, &escape_text(parent_uid));
    }

    if !comp.categories.is_empty() {
        write_prop(out, "CATEGORIES", &[], &join_text_list(&comp.categories));
    }
    if let Some(color) = comp.color.as_deref().filter(|s| !s.is_empty()) {
        write_prop(out, "COLOR", &[], color);
    }

    // FlowNotes extension properties (refresh hash on write; omit stale hash when body_md is empty).
    if !comp.body_md.is_empty() {
        write_prop(out, "X-FLOWNOTES-BODY-MD", &[], &escape_text(&comp.body_md));
        let desc_hash = compute_desc_hash(&comp.description);
        write_prop(out, "X-FLOWNOTES-DESC-HASH", &[], &desc_hash);
    }
    if let Some(color_ov) = comp.color_override.as_deref().filter(|s| !s.is_empty()) {
        write_prop(out, "X-FLOWNOTES-COLOR", &[], color_ov);
    }
    if let Some(src_note) = comp.source_note_id.as_deref().filter(|s| !s.is_empty()) {
        write_prop(out, "X-FLOWNOTES-SOURCE-NOTE-ID", &[], src_note);
    }
    if !comp.note_ids.is_empty() {
        let prop_name = match comp.kind {
            CalendarItemKind::Vevent => "X-FLOWNOTES-NOTE-IDS",
            CalendarItemKind::Vtodo => "X-FLOWNOTES-LINKED-NOTE-IDS",
        };
        write_prop(out, prop_name, &[], &join_text_list(&comp.note_ids));
    }
    if let Some(orig_uid) = comp.imported_from_uid.as_deref().filter(|s| !s.is_empty()) {
        write_prop(out, "X-FLOWNOTES-IMPORTED-FROM-UID", &[], orig_uid);
    }

    // Lossless re-emission of unknown / external properties.
    for extra in &comp.extra_props {
        write_prop(out, &extra.name, &extra.params, &extra.value);
    }

    // Alarms.
    for (idx, alarm) in comp.alarms.iter().enumerate() {
        let meta = comp.alarm_extras.get(idx);
        out.push_str("BEGIN:VALARM\r\n");
        out.push_str("ACTION:DISPLAY\r\n");
        let mut trigger_params: Vec<(String, String)> = meta
            .map(|m| {
                m.trigger_params
                    .iter()
                    .filter(|(k, _)| !k.eq_ignore_ascii_case("RELATED"))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        if is_utc_datetime_trigger(&alarm.trigger)
            && !trigger_params
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("VALUE"))
        {
            trigger_params.push(("VALUE".to_string(), "DATE-TIME".to_string()));
        }
        if alarm.related_end {
            trigger_params.push(("RELATED".to_string(), "END".to_string()));
        }
        write_prop(out, "TRIGGER", &trigger_params, &alarm.trigger);
        let desc_params = meta.map(|m| m.desc_params.as_slice()).unwrap_or(&[]);
        let desc = alarm.description.as_deref().unwrap_or(&comp.summary);
        write_prop(out, "DESCRIPTION", desc_params, &escape_text(desc));
        if let Some(m) = meta {
            for extra in &m.extra_props {
                write_prop(out, &extra.name, &extra.params, &extra.value);
            }
        }
        out.push_str("END:VALARM\r\n");
    }
    for raw_alarm in &comp.extra_alarms {
        let normalized = raw_alarm.replace("\r\n", "\n").replace('\r', "\n");
        for line in normalized.trim_matches('\n').split('\n') {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }

    let _ = write!(out, "END:{comp_name}\r\n");
    Ok(())
}

fn serialize_raw_subcomponent(comp: &RawComponent<'_>) -> String {
    let mut out = String::new();
    let _ = write!(out, "BEGIN:{}\r\n", comp.name.as_str().to_ascii_uppercase());
    for prop in &comp.properties {
        let rp = raw_prop_from_parsed(prop);
        write_prop(&mut out, &rp.name, &rp.params, &rp.value);
    }
    for child in &comp.components {
        out.push_str(&serialize_raw_subcomponent(child));
    }
    let _ = write!(out, "END:{}\r\n", comp.name.as_str().to_ascii_uppercase());
    out
}

fn write_prop(out: &mut String, name: &str, params: &[(String, String)], value: &str) {
    let mut line = String::with_capacity(name.len() + value.len() + 32);
    line.push_str(name);
    for (k, v) in params {
        line.push(';');
        line.push_str(k);
        if !v.is_empty() {
            line.push('=');
            if should_quote_param_value(v) {
                line.push('"');
                line.push_str(v);
                line.push('"');
            } else {
                line.push_str(v);
            }
        }
    }
    line.push(':');
    line.push_str(value);
    out.push_str(&fold_line_rfc5545(&line));
    out.push_str("\r\n");
}

fn should_quote_param_value(val: &str) -> bool {
    if val.starts_with('"') && val.ends_with('"') {
        return false;
    }
    val.contains([',', ';', ':'])
}

/// Folds an RFC 5545 content line at 75 octets on UTF-8 char boundaries without dropping whitespace.
fn fold_line_rfc5545(line: &str) -> String {
    const FIRST_LIMIT: usize = 75;
    const CONT_LIMIT: usize = 74;

    if line.len() <= FIRST_LIMIT {
        return line.to_string();
    }

    let mut out = String::with_capacity(line.len() + (line.len() / CONT_LIMIT) * 3);
    let mut start = 0usize;
    let mut limit = FIRST_LIMIT;

    while start < line.len() {
        let remaining = line.len() - start;
        if remaining <= limit {
            out.push_str(&line[start..]);
            break;
        }
        let mut end = start + limit;
        while end > start && !line.is_char_boundary(end) {
            end -= 1;
        }
        if end == start {
            // Single character exceeds limit (should not happen in valid UTF-8 with limit >= 74).
            end = line[start..]
                .chars()
                .next()
                .map(|c| start + c.len_utf8())
                .unwrap_or(line.len());
        }
        out.push_str(&line[start..end]);
        out.push_str("\r\n ");
        start = end;
        limit = CONT_LIMIT;
    }

    out
}

fn escape_text(input: &str) -> String {
    input
        .replace('\\', r"\\")
        .replace(',', r"\,")
        .replace(';', r"\;")
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\n', r"\n")
}

fn unescape_text(input: &str) -> String {
    if !input.contains('\\') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('\\') => out.push('\\'),
            Some(',') => out.push(','),
            Some(';') => out.push(';'),
            Some(':') => out.push(':'),
            Some('n') | Some('N') => out.push('\n'),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

fn join_text_list(items: &[String]) -> String {
    items
        .iter()
        .map(|s| escape_text(s))
        .collect::<Vec<_>>()
        .join(",")
}

fn split_text_list(raw: &str) -> Vec<String> {
    if raw.is_empty() {
        return Vec::new();
    }
    let mut items = Vec::new();
    let mut start = 0;
    let mut escaped = false;
    for (i, c) in raw.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            ',' => {
                items.push(unescape_text(&raw[start..i]));
                start = i + 1;
            }
            _ => {}
        }
    }
    items.push(unescape_text(&raw[start..]));
    items
}

fn format_utc_ts(dt: DateTime<Utc>) -> String {
    dt.format("%Y%m%dT%H%M%SZ").to_string()
}

fn format_dt_in_tz(dt: DateTime<Tz>, tz: Tz) -> String {
    if tz == chrono_tz::UTC {
        dt.with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Secs, true)
    } else {
        dt.to_rfc3339_opts(SecondsFormat::Secs, false)
    }
}

fn resolve_tz(name: &str, fallback: Tz) -> Tz {
    let trimmed = name.trim();
    trimmed.parse::<Tz>().unwrap_or(fallback)
}

fn resolve_local_datetime(tz: Tz, ndt: NaiveDateTime) -> DateTime<Tz> {
    tz.from_local_datetime(&ndt)
        .earliest()
        .or_else(|| tz.from_local_datetime(&ndt).latest())
        .unwrap_or_else(|| {
            // Non-existent wall-clock time during spring-forward DST gap: shift forward 1 hour.
            let shifted = ndt + Duration::hours(1);
            tz.from_local_datetime(&shifted)
                .earliest()
                .unwrap_or_else(|| ndt.and_utc().with_timezone(&tz))
        })
}

fn is_utc_datetime_trigger(s: &str) -> bool {
    let t = s.trim();
    t.len() == 16
        && (t.ends_with('Z') || t.ends_with('z'))
        && NaiveDateTime::parse_from_str(&t[..15], "%Y%m%dT%H%M%S").is_ok()
}

fn component_tz(comp: &ParsedComponent, fallback: Tz) -> Tz {
    let anchor = comp.dtstart.as_ref().or(comp.due.as_ref());
    match anchor {
        Some(IcsDateTime::Utc(_)) => chrono_tz::UTC,
        Some(IcsDateTime::Zoned(_, name)) => resolve_tz(name, fallback),
        Some(IcsDateTime::Date(_)) | Some(IcsDateTime::Floating(_)) | None => fallback,
    }
}

fn master_anchor_dt(comp: &ParsedComponent) -> Option<&IcsDateTime> {
    comp.dtstart.as_ref().or(comp.due.as_ref())
}

// ---------------------------------------------------------------------------
// Recurrence expansion
// ---------------------------------------------------------------------------

fn expand_occurrences_internal(
    resource: &ParsedCalendarResource,
    calendar_id: &str,
    range_start_utc: i64,
    range_end_utc: i64,
    display_tz: Tz,
    include_cancelled: bool,
) -> Result<Vec<CalendarOccurrence>, AppError> {
    let master = &resource.master;
    let Some(anchor) = master_anchor_dt(master) else {
        return Ok(Vec::new());
    };

    let comp_tz = component_tz(master, display_tz);
    let is_recurring = master.rrule.is_some() || !master.rdates.is_empty();
    let span = compute_master_span(master, comp_tz);

    let mut override_map: HashMap<OccKey, &ParsedComponent> = HashMap::new();
    for ov in &resource.overrides {
        if let Some(rec_id) = &ov.recurrence_id {
            override_map.insert(rec_id.to_canonical_key_in_tz(comp_tz), ov);
        }
    }

    let exdate_keys: HashSet<OccKey> = master
        .exdates
        .iter()
        .map(|d| d.to_canonical_key_in_tz(comp_tz))
        .collect();

    let mut base_starts: Vec<IcsDateTime> = Vec::new();
    if is_recurring {
        let buffer_secs = span.buffer_seconds() + SECONDS_PER_DAY;
        let query_start = range_start_utc - buffer_secs;
        let query_end = range_end_utc + SECONDS_PER_DAY;
        base_starts = expand_series_starts(master, anchor, comp_tz, query_start, query_end)?;
    } else {
        base_starts.push(anchor.clone());
    }

    let mut seen_keys: HashSet<OccKey> = HashSet::new();
    let mut visited_overrides: HashSet<OccKey> = HashSet::new();
    let mut results: Vec<(i64, CalendarOccurrence)> = Vec::new();

    for orig_start in base_starts {
        let occ_key = orig_start.to_canonical_key_in_tz(comp_tz);
        if !seen_keys.insert(occ_key) {
            continue;
        }
        if exdate_keys.contains(&occ_key) {
            continue;
        }

        if let Some(ov) = override_map.get(&occ_key) {
            visited_overrides.insert(occ_key);
            if !include_cancelled && ov.status.eq_ignore_ascii_case("CANCELLED") {
                continue;
            }
            if let Some((sort_ts, occ)) = build_occurrence_from_override(
                ov,
                calendar_id,
                &orig_start,
                display_tz,
                range_start_utc,
                range_end_utc,
                is_recurring,
            ) {
                results.push((sort_ts, occ));
            }
            continue;
        }

        if !include_cancelled && master.status.eq_ignore_ascii_case("CANCELLED") {
            continue;
        }

        if let Some((sort_ts, occ)) = build_occurrence_from_master(
            master,
            calendar_id,
            &orig_start,
            &span,
            comp_tz,
            display_tz,
            range_start_utc,
            range_end_utc,
            is_recurring,
        ) {
            results.push((sort_ts, occ));
        }
    }

    // Include overrides moved into the window even if their original RECURRENCE-ID was outside.
    for ov in &resource.overrides {
        let Some(rec_id) = &ov.recurrence_id else {
            continue;
        };
        let key = rec_id.to_canonical_key_in_tz(comp_tz);
        if visited_overrides.contains(&key) {
            continue;
        }
        if !include_cancelled && ov.status.eq_ignore_ascii_case("CANCELLED") {
            continue;
        }
        if let Some((sort_ts, occ)) = build_occurrence_from_override(
            ov,
            calendar_id,
            rec_id,
            display_tz,
            range_start_utc,
            range_end_utc,
            is_recurring,
        ) {
            results.push((sort_ts, occ));
        }
    }

    results.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.uid.cmp(&b.1.uid))
            .then_with(|| a.1.occurrence_start.cmp(&b.1.occurrence_start))
    });
    Ok(results.into_iter().map(|(_, occ)| occ).collect())
}

struct MasterSpan {
    all_day_end_days: Option<i64>,
    all_day_due_days: Option<i64>,
    timed_end_dur: Option<Duration>,
    timed_due_dur: Option<Duration>,
}

impl MasterSpan {
    fn buffer_seconds(&self) -> i64 {
        let mut max_secs = 0i64;
        if let Some(d) = self.all_day_end_days {
            max_secs = max_secs.max(d * SECONDS_PER_DAY);
        }
        if let Some(d) = self.all_day_due_days {
            max_secs = max_secs.max(d * SECONDS_PER_DAY);
        }
        if let Some(dur) = self.timed_end_dur {
            max_secs = max_secs.max(dur.num_seconds().max(0));
        }
        if let Some(dur) = self.timed_due_dur {
            max_secs = max_secs.max(dur.num_seconds().max(0));
        }
        max_secs
    }
}

fn compute_master_span(master: &ParsedComponent, comp_tz: Tz) -> MasterSpan {
    let mut span = MasterSpan {
        all_day_end_days: None,
        all_day_due_days: None,
        timed_end_dur: None,
        timed_due_dur: None,
    };

    match master.dtstart.as_ref() {
        Some(IcsDateTime::Date(sd)) => {
            if let Some(IcsDateTime::Date(ed)) = master.dtend.as_ref() {
                span.all_day_end_days = Some((*ed - *sd).num_days().max(1));
            } else if master.kind == CalendarItemKind::Vevent {
                if let Some(dur) = master.duration.as_deref().and_then(parse_rfc5545_duration) {
                    span.all_day_end_days = Some((dur.num_days()).max(1));
                } else {
                    span.all_day_end_days = Some(1);
                }
            }
            if let Some(IcsDateTime::Date(dd)) = master.due.as_ref() {
                span.all_day_due_days = Some((*dd - *sd).num_days().max(0));
            }
        }
        Some(start_dt) => {
            let start_utc = start_dt.to_utc_secs(comp_tz);
            if let Some(end_dt) = master.dtend.as_ref() {
                let secs = (end_dt.to_utc_secs(comp_tz) - start_utc).max(0);
                span.timed_end_dur = Some(Duration::seconds(secs));
            } else if let Some(dur) = master.duration.as_deref().and_then(parse_rfc5545_duration) {
                span.timed_end_dur = Some(dur);
            }
            if let Some(due_dt) = master.due.as_ref() {
                let secs = due_dt.to_utc_secs(comp_tz) - start_utc;
                span.timed_due_dur = Some(Duration::seconds(secs));
            }
        }
        None => {
            if let Some(IcsDateTime::Date(_)) = master.due.as_ref() {
                span.all_day_due_days = Some(0);
            } else if master.due.is_some() {
                span.timed_due_dur = Some(Duration::seconds(0));
            }
        }
    }

    span
}

fn expand_series_starts(
    master: &ParsedComponent,
    anchor: &IcsDateTime,
    comp_tz: Tz,
    query_start_utc: i64,
    query_end_utc: i64,
) -> Result<Vec<IcsDateTime>, AppError> {
    let mut out = Vec::new();

    if let Some(rrule_raw) = master.rrule.as_deref() {
        let rrule_set = build_rrule_set(anchor, rrule_raw, &master.exdates, comp_tz)?;
        let r_tz = match anchor {
            IcsDateTime::Date(_) | IcsDateTime::Utc(_) | IcsDateTime::Floating(_) => rrule::Tz::UTC,
            IcsDateTime::Zoned(_, tz_name) => rrule::Tz::Tz(resolve_tz(tz_name, comp_tz)),
        };

        let after_dt = Utc
            .timestamp_opt(query_start_utc, 0)
            .single()
            .ok_or_else(|| AppError::InvalidInput("query_start_utc fuera de rango".to_string()))?
            .with_timezone(&r_tz);
        let before_dt = Utc
            .timestamp_opt(query_end_utc, 0)
            .single()
            .ok_or_else(|| AppError::InvalidInput("query_end_utc fuera de rango".to_string()))?
            .with_timezone(&r_tz);

        let result = rrule_set
            .after(after_dt)
            .before(before_dt)
            .all(MAX_RRULE_INSTANCES);

        for dt in result.dates {
            out.push(from_rrule_dt(dt, anchor, comp_tz));
        }
    } else {
        out.push(anchor.clone());
    }

    // Union with RDATE entries.
    for rdate in &master.rdates {
        let ts = rdate.to_utc_secs(comp_tz);
        if ts >= query_start_utc && ts <= query_end_utc {
            out.push(rdate.clone());
        }
    }

    Ok(out)
}

fn build_rrule_set(
    anchor: &IcsDateTime,
    rrule_raw: &str,
    exdates: &[IcsDateTime],
    comp_tz: Tz,
) -> Result<RRuleSet, AppError> {
    let cleaned_rule = rrule_raw
        .trim()
        .strip_prefix("RRULE:")
        .unwrap_or(rrule_raw.trim());
    let (dtstart_line, norm_rule) = match anchor {
        IcsDateTime::Date(d) => (
            format!("DTSTART:{}T000000Z", d.format("%Y%m%d")),
            normalize_rrule_until_for_rrule_crate(cleaned_rule, true, chrono_tz::UTC),
        ),
        IcsDateTime::Utc(dt) => (
            format!("DTSTART:{}", format_utc_ts(*dt)),
            normalize_rrule_until_for_rrule_crate(cleaned_rule, false, chrono_tz::UTC),
        ),
        IcsDateTime::Zoned(ndt, tz_name) => {
            let tz = resolve_tz(tz_name, comp_tz);
            (
                format!("DTSTART;TZID={}:{}" , tz.name(), ndt.format("%Y%m%dT%H%M%S")),
                normalize_rrule_until_for_rrule_crate(cleaned_rule, false, tz),
            )
        }
        IcsDateTime::Floating(ndt) => (
            format!("DTSTART:{}Z", ndt.format("%Y%m%dT%H%M%S")),
            normalize_rrule_until_for_rrule_crate(cleaned_rule, false, chrono_tz::UTC),
        ),
    };

    let mut spec = format!("{dtstart_line}\nRRULE:{norm_rule}");
    for ex in exdates {
        match ex {
            IcsDateTime::Date(d) => {
                let _ = write!(spec, "\nEXDATE:{}T000000Z", d.format("%Y%m%d"));
            }
            IcsDateTime::Utc(dt) => {
                let _ = write!(spec, "\nEXDATE:{}", format_utc_ts(*dt));
            }
            IcsDateTime::Zoned(ndt, tz_name) => {
                let tz = resolve_tz(tz_name, comp_tz);
                let _ = write!(
                    spec,
                    "\nEXDATE;TZID={}:{}",
                    tz.name(),
                    ndt.format("%Y%m%dT%H%M%S")
                );
            }
            IcsDateTime::Floating(ndt) => {
                if matches!(anchor, IcsDateTime::Zoned(_, _)) {
                    let _ = write!(
                        spec,
                        "\nEXDATE;TZID={}:{}",
                        comp_tz.name(),
                        ndt.format("%Y%m%dT%H%M%S")
                    );
                } else {
                    let _ = write!(spec, "\nEXDATE:{}Z", ndt.format("%Y%m%dT%H%M%S"));
                }
            }
        }
    }

    spec.parse::<RRuleSet>()
        .map_err(|err| AppError::InvalidInput(format!("RRULE inválida ({cleaned_rule}): {err}")))
}

fn normalize_rrule_until_for_rrule_crate(rule: &str, is_all_day: bool, tz: Tz) -> String {
    rule.split(';')
        .map(|part| {
            let Some((k, v)) = part.split_once('=') else {
                return part.to_string();
            };
            if !k.trim().eq_ignore_ascii_case("UNTIL") {
                return part.to_string();
            }
            let val = v.trim();
            if val.ends_with('Z') || val.ends_with('z') {
                return format!("UNTIL={val}");
            }
            if val.len() == 8 && val.bytes().all(|b| b.is_ascii_digit()) {
                if let Ok(d) = NaiveDate::parse_from_str(val, "%Y%m%d") {
                    if is_all_day {
                        return format!("UNTIL={}T235959Z", d.format("%Y%m%d"));
                    }
                    let eod = d.and_hms_opt(23, 59, 59).expect("valid eod");
                    let utc = resolve_local_datetime(tz, eod).with_timezone(&Utc);
                    return format!("UNTIL={}", format_utc_ts(utc));
                }
            }
            if let Ok(ndt) = NaiveDateTime::parse_from_str(val, "%Y%m%dT%H%M%S") {
                let utc = resolve_local_datetime(tz, ndt).with_timezone(&Utc);
                return format!("UNTIL={}", format_utc_ts(utc));
            }
            part.to_string()
        })
        .collect::<Vec<_>>()
        .join(";")
}

fn from_rrule_dt(dt: DateTime<rrule::Tz>, anchor: &IcsDateTime, comp_tz: Tz) -> IcsDateTime {
    match anchor {
        IcsDateTime::Date(_) => IcsDateTime::Date(dt.date_naive()),
        IcsDateTime::Utc(_) => IcsDateTime::Utc(dt.with_timezone(&Utc)),
        IcsDateTime::Zoned(_, tz_name) => {
            let tz = resolve_tz(tz_name, comp_tz);
            IcsDateTime::Zoned(dt.with_timezone(&tz).naive_local(), tz_name.clone())
        }
        IcsDateTime::Floating(_) => IcsDateTime::Floating(dt.naive_local()),
    }
}

#[allow(clippy::too_many_arguments)]
fn build_occurrence_from_master(
    master: &ParsedComponent,
    calendar_id: &str,
    orig_start: &IcsDateTime,
    span: &MasterSpan,
    comp_tz: Tz,
    display_tz: Tz,
    range_start_utc: i64,
    range_end_utc: i64,
    is_recurring: bool,
) -> Option<(i64, CalendarOccurrence)> {
    let has_only_due = master.dtstart.is_none() && master.due.is_some();

    let (start_utc, end_utc, start_iso, end_iso, due_iso, all_day) = match orig_start {
        IcsDateTime::Date(d) => {
            let end_days = span.all_day_end_days.unwrap_or(0);
            let due_days = span.all_day_due_days;
            let start_utc = orig_start.to_utc_secs(display_tz);
            let overlap_days = if end_days > 0 {
                end_days
            } else if let Some(dd) = due_days {
                dd.max(1)
            } else {
                1
            };
            let end_date = *d + Duration::days(overlap_days);
            let end_utc = IcsDateTime::Date(end_date).to_utc_secs(display_tz);

            let end_iso = if master.kind == CalendarItemKind::Vevent || master.dtend.is_some() {
                Some(
                    (*d + Duration::days(end_days.max(1)))
                        .format("%Y-%m-%d")
                        .to_string(),
                )
            } else {
                None
            };
            let due_iso = if has_only_due {
                Some(d.format("%Y-%m-%d").to_string())
            } else {
                due_days.map(|dd| (*d + Duration::days(dd)).format("%Y-%m-%d").to_string())
            };
            (
                start_utc,
                end_utc,
                d.format("%Y-%m-%d").to_string(),
                end_iso,
                due_iso,
                true,
            )
        }
        _ => {
            let start_utc = orig_start.to_utc_secs(comp_tz);
            // Derive both UTC bounds and RFC 3339 strings from the exact same timestamp so DST
            // spring-forward / fall-back transitions can never cause end_utc / end_iso divergence.
            let is_exact_master_anchor = master
                .dtstart
                .as_ref()
                .or(master.due.as_ref())
                .map(|a| a == orig_start)
                .unwrap_or(false);

            let end_utc_opt = if is_exact_master_anchor && master.dtend.is_some() {
                master.dtend.as_ref().map(|dt| dt.to_utc_secs(comp_tz))
            } else {
                span.timed_end_dur
                    .map(|dur| start_utc + dur.num_seconds())
            };
            let due_utc_opt = if has_only_due {
                Some(start_utc)
            } else if is_exact_master_anchor && master.due.is_some() {
                master.due.as_ref().map(|dt| dt.to_utc_secs(comp_tz))
            } else {
                span.timed_due_dur
                    .map(|dur| start_utc + dur.num_seconds())
            };

            let end_utc = end_utc_opt.or(due_utc_opt).unwrap_or(start_utc);
            let start_iso = format_utc_secs_in_tz(start_utc, display_tz);
            let end_iso = end_utc_opt.map(|ts| format_utc_secs_in_tz(ts, display_tz));
            let due_iso = due_utc_opt.map(|ts| format_utc_secs_in_tz(ts, display_tz));
            (start_utc, end_utc, start_iso, end_iso, due_iso, false)
        }
    };

    if !intervals_overlap(start_utc, end_utc, range_start_utc, range_end_utc) {
        return None;
    }

    Some((
        start_utc,
        CalendarOccurrence {
            uid: master.uid.clone(),
            calendar_id: calendar_id.to_string(),
            kind: master.kind,
            summary: master.summary.clone(),
            description: master.description.clone(),
            location: master.location.clone(),
            url: master.url.clone(),
            occurrence_start: orig_start.to_occurrence_start_iso(),
            start: start_iso,
            end: end_iso,
            due: due_iso,
            all_day,
            timezone: match orig_start {
                IcsDateTime::Zoned(_, tz) if !tz.eq_ignore_ascii_case("UTC") => Some(tz.clone()),
                IcsDateTime::Utc(_) | IcsDateTime::Zoned(_, _) => Some("UTC".to_string()),
                IcsDateTime::Date(_) | IcsDateTime::Floating(_) => None,
            },
            status: master.status.clone(),
            priority: master.priority,
            percent_complete: master.percent_complete,
            is_recurring,
            is_override: false,
            related_to_uid: master.related_to_uid.clone(),
            source_note_id: master.source_note_id.clone(),
            categories: master.categories.clone(),
            color_override: master.color_override.clone(),
            transp: master.transp.clone(),
            completed_at: master
                .completed
                .map(|c| c.to_rfc3339_opts(SecondsFormat::Secs, true)),
            alarms: master.alarms.clone(),
        },
    ))
}

fn build_occurrence_from_override(
    ov: &ParsedComponent,
    calendar_id: &str,
    orig_rec_id: &IcsDateTime,
    display_tz: Tz,
    range_start_utc: i64,
    range_end_utc: i64,
    is_recurring: bool,
) -> Option<(i64, CalendarOccurrence)> {
    let comp_tz = component_tz(ov, display_tz);
    let anchor = master_anchor_dt(ov).unwrap_or(orig_rec_id);
    let span = compute_master_span(ov, comp_tz);

    let (_, mut occ) = build_occurrence_from_master(
        ov,
        calendar_id,
        anchor,
        &span,
        comp_tz,
        display_tz,
        range_start_utc,
        range_end_utc,
        is_recurring,
    )?;
    occ.occurrence_start = orig_rec_id.to_occurrence_start_iso();
    occ.is_override = true;
    let sort_ts = anchor.to_utc_secs(if occ.all_day { display_tz } else { comp_tz });
    Some((sort_ts, occ))
}

fn format_utc_secs_in_tz(secs: i64, display_tz: Tz) -> String {
    Utc.timestamp_opt(secs, 0)
        .single()
        .map(|dt| format_dt_in_tz(dt.with_timezone(&display_tz), display_tz))
        .unwrap_or_default()
}

fn intervals_overlap(start: i64, end: i64, range_start: i64, range_end: i64) -> bool {
    if end <= start {
        start >= range_start && start <= range_end
    } else {
        end > range_start && start <= range_end
    }
}

fn is_todo_occurrence_overdue(occ: &CalendarOccurrence, now_utc: i64, comp_tz: Tz) -> bool {
    let deadline_str = occ.due.as_deref().unwrap_or(&occ.start);
    if occ.all_day {
        if let Ok(d) = NaiveDate::parse_from_str(deadline_str, "%Y-%m-%d") {
            let next_midnight = d
                .succ_opt()
                .map(|nd| IcsDateTime::Date(nd).to_utc_secs(comp_tz))
                .unwrap_or(i64::MAX);
            return next_midnight <= now_utc;
        }
        return false;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(deadline_str) {
        return dt.timestamp() < now_utc;
    }
    if let Ok(ndt) = NaiveDateTime::parse_from_str(deadline_str, "%Y-%m-%dT%H:%M:%S") {
        return resolve_local_datetime(comp_tz, ndt).timestamp() < now_utc;
    }
    false
}

// ---------------------------------------------------------------------------
// Mutation helpers
// ---------------------------------------------------------------------------

fn apply_all_mutation(
    resource: &ParsedCalendarResource,
    patch: ComponentPatch,
    now_utc: DateTime<Utc>,
) -> Result<RecurrenceMutationResult, AppError> {
    if patch.delete {
        return Ok(RecurrenceMutationResult::Deleted);
    }
    let mut updated = resource.clone();
    let old_tz = component_tz(&resource.master, chrono_tz::UTC);
    let old_anchor = master_anchor_dt(&resource.master).cloned();
    let old_rrule = updated.master.rrule.clone();

    apply_patch_to_component(&mut updated.master, &patch, now_utc)?;
    normalize_component(&mut updated.master);

    let structure_changed =
        rrule_structure_changed(old_rrule.as_deref(), updated.master.rrule.as_deref());

    if structure_changed {
        updated.overrides.clear();
        updated.master.exdates.clear();
    } else if let (Some(old_s), Some(new_s)) =
        (old_anchor.as_ref(), master_anchor_dt(&updated.master).cloned())
    {
        shift_dependent_series_dates(&mut updated, old_s, &new_s, old_tz);
    }

    bump_component_revision(&mut updated.master, now_utc);
    Ok(RecurrenceMutationResult::UpdateSingle(updated))
}

fn shift_dependent_series_dates(
    resource: &mut ParsedCalendarResource,
    old_s: &IcsDateTime,
    new_s: &IcsDateTime,
    old_tz: Tz,
) {
    if old_s == new_s {
        return;
    }
    // Switching between all-day DATE and timed DateTime invalidates OccKey kind matching;
    // clear incompatible overrides/EXDATEs/RDATEs deterministically.
    if old_s.is_all_day() != new_s.is_all_day() {
        resource.overrides.clear();
        resource.master.exdates.clear();
        resource.master.rdates.clear();
        return;
    }
    resource.master.exdates = resource
        .master
        .exdates
        .iter()
        .map(|d| shift_preserving_offset(old_s, new_s, d, old_tz))
        .collect();
    resource.master.rdates = resource
        .master
        .rdates
        .iter()
        .map(|d| shift_preserving_offset(old_s, new_s, d, old_tz))
        .collect();
    for ov in &mut resource.overrides {
        if let Some(rec) = ov.recurrence_id.take() {
            ov.recurrence_id = Some(shift_preserving_offset(old_s, new_s, &rec, old_tz));
        }
        if let Some(s) = ov.dtstart.take() {
            ov.dtstart = Some(shift_preserving_offset(old_s, new_s, &s, old_tz));
        }
        if let Some(e) = ov.dtend.take() {
            ov.dtend = Some(shift_preserving_offset(old_s, new_s, &e, old_tz));
        }
        if let Some(d) = ov.due.take() {
            ov.due = Some(shift_preserving_offset(old_s, new_s, &d, old_tz));
        }
    }
}

fn build_override_from_master(master: &ParsedComponent, rec_id: &IcsDateTime) -> ParsedComponent {
    let master_tz = component_tz(master, chrono_tz::UTC);
    let mut ov = master.clone();
    ov.rrule = None;
    ov.rdates.clear();
    ov.exdates.clear();
    ov.recurrence_id = Some(rec_id.clone());

    if let Some(orig_start) = master.dtstart.as_ref() {
        ov.dtstart = Some(rec_id.clone());
        if let Some(orig_end) = master.dtend.as_ref() {
            ov.dtend = Some(shift_preserving_offset(orig_start, rec_id, orig_end, master_tz));
        }
        if let Some(orig_due) = master.due.as_ref() {
            ov.due = Some(shift_preserving_offset(orig_start, rec_id, orig_due, master_tz));
        }
    } else if master.due.is_some() {
        ov.due = Some(rec_id.clone());
    }
    ov
}

fn apply_patch_to_component(
    comp: &mut ParsedComponent,
    patch: &ComponentPatch,
    now_utc: DateTime<Utc>,
) -> Result<(), AppError> {
    if let Some(days) = patch.shift_days {
        let delta = Duration::days(i64::from(days));
        let outside_range = || AppError::InvalidInput("Fecha fuera de rango".into());
        for date in [&mut comp.dtstart, &mut comp.dtend, &mut comp.due]
            .into_iter()
            .flatten()
        {
            match date {
                IcsDateTime::Date(d) => {
                    *d = d.checked_add_signed(delta).ok_or_else(outside_range)?
                }
                IcsDateTime::Floating(d) | IcsDateTime::Zoned(d, _) => {
                    *d = d.checked_add_signed(delta).ok_or_else(outside_range)?
                }
                IcsDateTime::Utc(d) => {
                    *d = d.checked_add_signed(delta).ok_or_else(outside_range)?
                }
            }
        }
    }
    if let Some(s) = &patch.summary {
        comp.summary = s.clone();
    }
    if let Some(d) = &patch.description {
        comp.description = d.clone();
        if patch.body_md.is_none() {
            comp.body_md = d.clone();
            comp.desc_conflict = false;
        }
    }
    if let Some(bm) = &patch.body_md {
        comp.body_md = bm.clone();
        comp.desc_conflict = false;
    }
    if let Some(loc) = &patch.location {
        comp.location = loc.clone();
    }
    if let Some(url) = &patch.url {
        comp.url = url.clone();
    }
    if let Some(ds) = &patch.dtstart {
        comp.dtstart = ds.clone();
    }
    if let Some(de) = &patch.dtend {
        comp.dtend = de.clone();
    }
    if let Some(due) = &patch.due {
        comp.due = due.clone();
    }
    if let Some(dur) = &patch.duration {
        comp.duration = dur.clone();
    }
    if let Some(st) = &patch.status {
        let upper = st.trim().to_ascii_uppercase();
        comp.status = upper.clone();
        if comp.kind == CalendarItemKind::Vtodo {
            if upper == "COMPLETED" {
                if patch.completed.is_none() && comp.completed.is_none() {
                    comp.completed = Some(now_utc);
                }
                if patch.percent_complete.is_none() {
                    comp.percent_complete = Some(100);
                }
            } else if upper == "NEEDS-ACTION" {
                if patch.completed.is_none() {
                    comp.completed = None;
                }
                if patch.percent_complete.is_none() && comp.percent_complete == Some(100) {
                    comp.percent_complete = Some(0);
                }
            }
        }
    }
    if let Some(tr) = &patch.transp {
        comp.transp = tr.clone();
    }
    if let Some(p) = patch.priority {
        comp.priority = normalize_priority(p);
    }
    if let Some(pct) = &patch.percent_complete {
        comp.percent_complete = pct.map(|v| v.min(100));
    }
    if let Some(completed) = &patch.completed {
        comp.completed = *completed;
    }
    if let Some(rr) = &patch.rrule {
        comp.rrule = rr.clone();
    }
    if let Some(rel) = &patch.related_to_uid {
        comp.related_to_uid = rel.clone();
    }
    if let Some(src) = &patch.source_note_id {
        comp.source_note_id = src.clone();
    }
    if let Some(ids) = &patch.note_ids {
        comp.note_ids = ids.clone();
    }
    if let Some(cats) = &patch.categories {
        comp.categories = cats.clone();
    }
    if let Some(col) = &patch.color_override {
        comp.color_override = col.clone();
    }
    if let Some(alarms) = &patch.alarms {
        let mut new_extras = Vec::with_capacity(alarms.len());
        for alarm in alarms {
            let matched = comp
                .alarms
                .iter()
                .zip(comp.alarm_extras.iter())
                .find(|(old_a, _)| {
                    old_a.trigger == alarm.trigger && old_a.related_end == alarm.related_end
                })
                .map(|(_, extra)| extra.clone())
                .unwrap_or_default();
            new_extras.push(matched);
        }
        comp.alarms = alarms.clone();
        comp.alarm_extras = new_extras;
    }
    Ok(())
}

fn parse_occurrence_id_matching_master(
    occ_str: &str,
    master: &ParsedComponent,
) -> Result<IcsDateTime, AppError> {
    let anchor = master_anchor_dt(master);
    let all_day = anchor.map(IcsDateTime::is_all_day).unwrap_or(false);
    let tz = anchor.and_then(IcsDateTime::tzid);
    let parsed = parse_datetime_input(occ_str, tz, all_day)?;

    match anchor {
        Some(IcsDateTime::Zoned(_, master_tz)) => {
            if let IcsDateTime::Utc(dt) = parsed {
                if master_tz.eq_ignore_ascii_case("UTC") {
                    return Ok(IcsDateTime::Utc(dt));
                }
                let tz_obj = resolve_tz(master_tz, chrono_tz::UTC);
                return Ok(IcsDateTime::Zoned(
                    dt.with_timezone(&tz_obj).naive_local(),
                    master_tz.clone(),
                ));
            }
        }
        Some(IcsDateTime::Utc(_)) => {
            if let IcsDateTime::Zoned(ndt, tz_name) = parsed {
                let tz_obj = resolve_tz(&tz_name, chrono_tz::UTC);
                return Ok(IcsDateTime::Utc(
                    resolve_local_datetime(tz_obj, ndt).with_timezone(&Utc),
                ));
            }
            if let IcsDateTime::Floating(ndt) = parsed {
                return Ok(IcsDateTime::Utc(ndt.and_utc()));
            }
        }
        Some(IcsDateTime::Floating(_)) => {
            if let IcsDateTime::Utc(dt) = parsed {
                return Ok(IcsDateTime::Floating(dt.naive_utc()));
            }
        }
        _ => {}
    }
    Ok(parsed)
}

fn shift_preserving_offset(
    old_start: &IcsDateTime,
    new_start: &IcsDateTime,
    target: &IcsDateTime,
    old_tz: Tz,
) -> IcsDateTime {
    match (old_start, new_start, target) {
        (IcsDateTime::Date(os), IcsDateTime::Date(ns), IcsDateTime::Date(t)) => {
            IcsDateTime::Date(*t + (*ns - *os))
        }
        (IcsDateTime::Zoned(os, _), IcsDateTime::Zoned(ns, new_tz), IcsDateTime::Zoned(t, _)) => {
            IcsDateTime::Zoned(*t + (*ns - *os), new_tz.clone())
        }
        (IcsDateTime::Utc(os), IcsDateTime::Utc(ns), IcsDateTime::Utc(t)) => {
            IcsDateTime::Utc(*t + (*ns - *os))
        }
        (IcsDateTime::Floating(os), IcsDateTime::Floating(ns), IcsDateTime::Floating(t)) => {
            IcsDateTime::Floating(*t + (*ns - *os))
        }
        _ => {
            let new_tz = match new_start {
                IcsDateTime::Zoned(_, tz) => resolve_tz(tz, old_tz),
                IcsDateTime::Utc(_) => chrono_tz::UTC,
                IcsDateTime::Floating(_) | IcsDateTime::Date(_) => old_tz,
            };
            let delta = new_start.to_utc_secs(new_tz) - old_start.to_utc_secs(old_tz);
            let shifted_utc = target.to_utc_secs(old_tz) + delta;
            match new_start {
                IcsDateTime::Date(_) => match target {
                    IcsDateTime::Date(d) => {
                        IcsDateTime::Date(*d + Duration::days(delta / SECONDS_PER_DAY))
                    }
                    other => IcsDateTime::Date(
                        Utc.timestamp_opt(other.to_utc_secs(old_tz) + delta, 0)
                            .single()
                            .map(|dt| dt.with_timezone(&new_tz).date_naive())
                            .unwrap_or_else(|| Utc::now().date_naive()),
                    ),
                },
                IcsDateTime::Utc(_) => Utc
                    .timestamp_opt(shifted_utc, 0)
                    .single()
                    .map(IcsDateTime::Utc)
                    .unwrap_or_else(|| target.clone()),
                IcsDateTime::Zoned(_, tz_name) => {
                    let tz_obj = resolve_tz(tz_name, new_tz);
                    Utc.timestamp_opt(shifted_utc, 0)
                        .single()
                        .map(|dt| IcsDateTime::Zoned(dt.with_timezone(&tz_obj).naive_local(), tz_name.clone()))
                        .unwrap_or_else(|| target.clone())
                }
                IcsDateTime::Floating(_) => Utc
                    .timestamp_opt(shifted_utc, 0)
                    .single()
                    .map(|dt| IcsDateTime::Floating(dt.with_timezone(&new_tz).naive_local()))
                    .unwrap_or_else(|| target.clone()),
            }
        }
    }
}

fn occ_key_lt(a: &OccKey, b: &OccKey, fallback_tz: Tz) -> bool {
    match (a, b) {
        (OccKey::Date(da), OccKey::Date(db)) => da < db,
        (OccKey::UtcSecs(sa), OccKey::UtcSecs(sb)) => sa < sb,
        (OccKey::Date(da), OccKey::UtcSecs(sb)) => {
            IcsDateTime::Date(*da).to_utc_secs(fallback_tz) < *sb
        }
        (OccKey::UtcSecs(sa), OccKey::Date(db)) => {
            *sa < IcsDateTime::Date(*db).to_utc_secs(fallback_tz)
        }
    }
}

fn occ_key_lte(a: &OccKey, b: &OccKey, fallback_tz: Tz) -> bool {
    a == b || occ_key_lt(a, b, fallback_tz)
}

fn first_occurrence_key(master: &ParsedComponent) -> Option<OccKey> {
    let anchor = master_anchor_dt(master)?;
    let comp_tz = component_tz(master, chrono_tz::UTC);
    let rrule_raw = master.rrule.as_deref()?;
    let rrule_set = build_rrule_set(anchor, rrule_raw, &[], comp_tz).ok()?;
    let first = rrule_set.all(1).dates.into_iter().next()?;
    Some(from_rrule_dt(first, anchor, comp_tz).to_canonical_key_in_tz(comp_tz))
}

fn count_occurrences_before(master: &ParsedComponent, cutoff_key: &OccKey) -> u32 {
    let Some(anchor) = master_anchor_dt(master) else {
        return 0;
    };
    let Some(rrule_raw) = master.rrule.as_deref() else {
        return 0;
    };
    let comp_tz = component_tz(master, chrono_tz::UTC);
    let Ok(rrule_set) = build_rrule_set(anchor, rrule_raw, &[], comp_tz) else {
        return 0;
    };
    let cutoff_utc = match cutoff_key {
        OccKey::Date(d) => IcsDateTime::Date(*d).to_utc_secs(chrono_tz::UTC),
        OccKey::UtcSecs(s) => *s,
    };
    let r_tz = match anchor {
        IcsDateTime::Date(_) | IcsDateTime::Utc(_) | IcsDateTime::Floating(_) => rrule::Tz::UTC,
        IcsDateTime::Zoned(_, tz_name) => rrule::Tz::Tz(resolve_tz(tz_name, comp_tz)),
    };
    let Some(before_dt) = Utc
        .timestamp_opt(cutoff_utc - 1, 0)
        .single()
        .map(|d| d.with_timezone(&r_tz))
    else {
        return 0;
    };
    rrule_set
        .before(before_dt)
        .all(MAX_RRULE_INSTANCES)
        .dates
        .len() as u32
}

fn truncate_rrule_until(rrule: &str, cutoff: &IcsDateTime) -> String {
    let until_str = match cutoff {
        IcsDateTime::Date(d) => d
            .pred_opt()
            .unwrap_or(*d)
            .format("%Y%m%d")
            .to_string(),
        IcsDateTime::Floating(ndt) => (*ndt - Duration::seconds(1))
            .format("%Y%m%dT%H%M%S")
            .to_string(),
        other => {
            let secs = other.to_utc_secs(chrono_tz::UTC) - 1;
            let dt = Utc.timestamp_opt(secs, 0).single().unwrap_or_else(Utc::now);
            format_utc_ts(dt)
        }
    };
    let cleaned = rrule.trim().strip_prefix("RRULE:").unwrap_or(rrule.trim());
    let mut parts: Vec<String> = cleaned
        .split(';')
        .filter(|p| {
            let upper = p.trim().to_ascii_uppercase();
            !upper.starts_with("UNTIL=") && !upper.starts_with("COUNT=")
        })
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    parts.push(format!("UNTIL={until_str}"));
    parts.join(";")
}

fn adjust_rrule_count(rrule: &str, count_before: u32) -> Option<String> {
    let cleaned = rrule.trim().strip_prefix("RRULE:").unwrap_or(rrule.trim());
    let mut found = false;
    let mut parts = Vec::new();
    for part in cleaned.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            if k.trim().eq_ignore_ascii_case("COUNT") {
                found = true;
                let old_count = v.trim().parse::<u32>().ok()?;
                let remaining = old_count.saturating_sub(count_before).max(1);
                parts.push(format!("COUNT={remaining}"));
                continue;
            }
        }
        if !part.trim().is_empty() {
            parts.push(part.trim().to_string());
        }
    }
    if found {
        Some(parts.join(";"))
    } else {
        None
    }
}

fn rrule_structure_changed(old_rrule: Option<&str>, new_rrule: Option<&str>) -> bool {
    match (old_rrule, new_rrule) {
        (None, None) => false,
        (Some(_), None) | (None, Some(_)) => true,
        (Some(old), Some(new)) => {
            structural_rrule_key(old) != structural_rrule_key(new)
        }
    }
}

fn structural_rrule_key(rrule: &str) -> BTreeMap<String, String> {
    let cleaned = rrule.trim().strip_prefix("RRULE:").unwrap_or(rrule.trim());
    let mut map = BTreeMap::new();
    for part in cleaned.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            let key = k.trim().to_ascii_uppercase();
            if key != "UNTIL" && key != "COUNT" {
                map.insert(key, v.trim().to_ascii_uppercase());
            }
        }
    }
    map
}

fn normalize_until_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() == 10 && trimmed.as_bytes().get(4) == Some(&b'-') {
        if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
            return d.format("%Y%m%d").to_string();
        }
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return format_utc_ts(dt.with_timezone(&Utc));
    }
    trimmed.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_VTIMEZONE_NY: &str = "\
BEGIN:VTIMEZONE\r\n\
TZID:America/New_York\r\n\
BEGIN:DAYLIGHT\r\n\
TZOFFSETFROM:-0500\r\n\
TZOFFSETTO:-0400\r\n\
TZNAME:EDT\r\n\
DTSTART:19700308T020000\r\n\
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\r\n\
END:DAYLIGHT\r\n\
BEGIN:STANDARD\r\n\
TZOFFSETFROM:-0400\r\n\
TZOFFSETTO:-0500\r\n\
TZNAME:EST\r\n\
DTSTART:19701101T020000\r\n\
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\r\n\
END:STANDARD\r\n\
END:VTIMEZONE";

    #[test]
    fn roundtrip_preserves_unknown_props_vtimezone_and_increments_sequence() {
        let raw = format!(
            "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//ExternalClient//Cal 1.0//EN\r\n\
X-WR-CALNAME:Externo\r\n\
{SAMPLE_VTIMEZONE_NY}\r\n\
BEGIN:VEVENT\r\n\
UID:evt-lossless@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
SEQUENCE:2\r\n\
SUMMARY:Clase original\r\n\
DTSTART;TZID=America/New_York:20261222T090000\r\n\
DTEND;TZID=America/New_York:20261222T100000\r\n\
ORGANIZER;CN=\"Prof, Ada\":mailto:ada@example.com\r\n\
ATTENDEE;CUTYPE=INDIVIDUAL;CN=\"Doe, John\":mailto:john@example.com\r\n\
GEO:14.6349;-90.5069\r\n\
CLASS:PRIVATE\r\n\
ATTACH;FMTTYPE=application/pdf:https://example.com/syllabus.pdf\r\n\
X-CUSTOM-FIELD:preserve-me-123\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n"
        );

        let parsed = parse_ics_resource(&raw).expect("parse should succeed");
        assert_eq!(parsed.uid, "evt-lossless@example.com");
        assert_eq!(parsed.master.sequence, 2);
        assert_eq!(parsed.vtimezones.len(), 1);
        assert!(parsed.vtimezones[0].contains("TZID:America/New_York"));
        assert!(parsed.vtimezones[0].contains("BEGIN:DAYLIGHT"));
        assert!(parsed
            .cal_extra_props
            .iter()
            .any(|p| p.name == "X-WR-CALNAME" && p.value == "Externo"));

        let mutated = apply_recurrence_mutation(
            &parsed,
            RecurrenceScope::All,
            None,
            ComponentPatch {
                summary: Some("Clase editada".to_string()),
                ..Default::default()
            },
            "unused-uid",
        )
        .expect("mutation should succeed");

        let updated = match mutated {
            RecurrenceMutationResult::UpdateSingle(res) => res,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        assert_eq!(updated.master.sequence, 3);
        assert!(updated.master.last_modified.is_some());
        assert!(updated.master.dtstamp.is_some());

        let serialized = serialize_ics_resource(&updated).expect("serialize should succeed");
        let unfolded = icalendar::parser::unfold(&serialized);
        assert!(unfolded.contains("SUMMARY:Clase editada"));
        assert!(unfolded.contains("SEQUENCE:3"));
        assert!(unfolded.contains("LAST-MODIFIED:"));
        assert!(unfolded.contains("X-WR-CALNAME:Externo"));
        assert!(unfolded.contains("BEGIN:VTIMEZONE"));
        assert!(unfolded.contains("TZID:America/New_York"));
        assert!(unfolded.contains("BEGIN:DAYLIGHT"));
        assert!(unfolded.contains("ORGANIZER;CN=\"Prof, Ada\":mailto:ada@example.com"));
        assert!(
            unfolded.contains("ATTENDEE;CUTYPE=INDIVIDUAL;CN=\"Doe, John\":mailto:john@example.com")
        );
        assert!(unfolded.contains("GEO:14.6349;-90.5069"));
        assert!(unfolded.contains("CLASS:PRIVATE"));
        assert!(unfolded.contains("ATTACH;FMTTYPE=application/pdf:https://example.com/syllabus.pdf"));
        assert!(unfolded.contains("X-CUSTOM-FIELD:preserve-me-123"));

        // Re-parse to confirm output stays completely valid and lossless.
        let reparsed = parse_ics_resource(&serialized).expect("re-parse should succeed");
        assert_eq!(reparsed.master.summary, "Clase editada");
        assert_eq!(reparsed.master.sequence, 3);
        assert_eq!(reparsed.vtimezones.len(), 1);
        assert!(reparsed
            .master
            .extra_props
            .iter()
            .any(|p| p.name == "X-CUSTOM-FIELD" && p.value == "preserve-me-123"));
    }

    #[test]
    fn all_day_vevent_uses_exclusive_dtend() {
        let raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VEVENT\r\n\
UID:evt-allday@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Asueto\r\n\
DTSTART;VALUE=DATE:20261222\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";

        let parsed = parse_ics_resource(raw).expect("parse should succeed");
        assert_eq!(
            parsed.master.dtstart,
            Some(IcsDateTime::Date(
                NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()
            ))
        );
        let serialized = serialize_ics_resource(&parsed).expect("serialize should succeed");
        assert!(serialized.contains("DTSTART;VALUE=DATE:20261222\r\n"));
        assert!(serialized.contains("DTEND;VALUE=DATE:20261223\r\n"));

        // Also ensure same-day DTEND passed via patch normalizes to exclusive +1 day.
        let mutated = apply_recurrence_mutation(
            &parsed,
            RecurrenceScope::All,
            None,
            ComponentPatch {
                dtend: Some(Some(IcsDateTime::Date(
                    NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
                ))),
                ..Default::default()
            },
            "unused",
        )
        .unwrap();
        let res = match mutated {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            _ => panic!("expected UpdateSingle"),
        };
        let serialized2 = serialize_ics_resource(&res).unwrap();
        assert!(serialized2.contains("DTEND;VALUE=DATE:20261223\r\n"));
    }

    #[test]
    fn vtodo_priority_mapping_and_recurring_requires_dtstart() {
        let cases = [
            (0, 0),
            (1, 1),
            (2, 1),
            (3, 1),
            (4, 1),
            (5, 5),
            (6, 9),
            (7, 9),
            (8, 9),
            (9, 9),
        ];
        for (input, expected) in cases {
            let raw = format!(
                "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//Test//Test//EN\r\n\
BEGIN:VTODO\r\n\
UID:todo-p-{input}@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Prioridad {input}\r\n\
PRIORITY:{input}\r\n\
END:VTODO\r\n\
END:VCALENDAR\r\n"
            );
            let parsed = parse_ics_resource(&raw).unwrap();
            assert_eq!(parsed.master.priority, expected, "input priority {input}");
        }

        // Recurring all-day VTODO with only DUE must emit both DTSTART;VALUE=DATE and DUE;VALUE=DATE.
        let recurring_raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VTODO\r\n\
UID:todo-rec-allday@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Publicar guía semanal\r\n\
DUE;VALUE=DATE:20261224\r\n\
RRULE:FREQ=WEEKLY;BYDAY=TH\r\n\
STATUS:NEEDS-ACTION\r\n\
PRIORITY:2\r\n\
END:VTODO\r\n\
END:VCALENDAR\r\n";

        let parsed = parse_ics_resource(recurring_raw).unwrap();
        assert_eq!(parsed.master.priority, 1);
        let serialized = serialize_ics_resource(&parsed).unwrap();
        assert!(serialized.contains("DTSTART;VALUE=DATE:20261224\r\n"));
        assert!(serialized.contains("DUE;VALUE=DATE:20261224\r\n"));
        assert!(serialized.contains("PRIORITY:1\r\n"));
    }

    #[test]
    fn dst_spring_forward_and_fall_back_preserve_wall_clock_0800() {
        let raw = format!(
            "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
{SAMPLE_VTIMEZONE_NY}\r\n\
BEGIN:VEVENT\r\n\
UID:evt-dst-ny@flownotes.local\r\n\
DTSTAMP:20260101T120000Z\r\n\
SUMMARY:Cálculo I\r\n\
DTSTART;TZID=America/New_York:20260302T080000\r\n\
DTEND;TZID=America/New_York:20260302T100000\r\n\
RRULE:FREQ=WEEKLY\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n"
        );

        let parsed = parse_ics_resource(&raw).unwrap();
        let range_start = Utc
            .with_ymd_and_hms(2026, 3, 1, 0, 0, 0)
            .unwrap()
            .timestamp();
        let range_end = Utc
            .with_ymd_and_hms(2026, 11, 15, 23, 59, 59)
            .unwrap()
            .timestamp();
        let occs = expand_occurrences(
            &parsed,
            "docencia",
            range_start,
            range_end,
            chrono_tz::America::New_York,
        )
        .unwrap();

        assert!(
            occs.len() >= 36,
            "expected weekly occurrences across spring & fall DST, got {}",
            occs.len()
        );
        for occ in &occs {
            assert!(
                occ.start.contains("T08:00:00"),
                "expected local wall-clock 08:00, got {}",
                occ.start
            );
            assert!(
                occ.end.as_deref().unwrap_or("").contains("T10:00:00"),
                "expected local wall-clock 10:00, got {:?}",
                occ.end
            );
        }
        // Check EST (-05:00) before spring forward, EDT (-04:00) after, EST (-05:00) after fall back.
        assert!(occs.iter().any(|o| o.start == "2026-03-02T08:00:00-05:00"));
        assert!(occs.iter().any(|o| o.start == "2026-03-09T08:00:00-04:00"));
        assert!(occs.iter().any(|o| o.start == "2026-10-26T08:00:00-04:00"));
        assert!(occs.iter().any(|o| o.start == "2026-11-02T08:00:00-05:00"));
    }

    #[test]
    fn external_description_edit_overrides_stale_body_md_via_hash() {
        let old_desc = "Notas originales";
        let old_hash = compute_desc_hash(old_desc);
        let stale_body_md = "## Notas originales\n\n- item";
        let edited_desc = "Editado desde Apple Calendar";

        // Matching hash keeps rich X-FLOWNOTES-BODY-MD.
        let matching_raw = format!(
            "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VEVENT\r\n\
UID:evt-desc-ok@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Reunión\r\n\
DTSTART:20261222T150000Z\r\n\
DTEND:20261222T160000Z\r\n\
DESCRIPTION:{old_desc}\r\n\
X-FLOWNOTES-BODY-MD:## Notas originales\\n\\n- item\r\n\
X-FLOWNOTES-DESC-HASH:{old_hash}\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n"
        );
        let ok_parsed = parse_ics_resource(&matching_raw).unwrap();
        assert_eq!(ok_parsed.master.body_md, stale_body_md);
        assert!(!ok_parsed.master.desc_conflict);

        // Hash normalization check (\r\n -> \n and trim).
        assert_eq!(
            compute_desc_hash("  linea 1\r\nlinea 2  "),
            compute_desc_hash("linea 1\nlinea 2")
        );

        // External edit to DESCRIPTION leaving old X-FLOWNOTES-BODY-MD and hash must adopt DESCRIPTION.
        let conflict_raw = format!(
            "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VEVENT\r\n\
UID:evt-desc-conflict@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Reunión\r\n\
DTSTART:20261222T150000Z\r\n\
DTEND:20261222T160000Z\r\n\
DESCRIPTION:{edited_desc}\r\n\
X-FLOWNOTES-BODY-MD:## Notas originales\\n\\n- item\r\n\
X-FLOWNOTES-DESC-HASH:{old_hash}\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n"
        );
        let conflict_parsed = parse_ics_resource(&conflict_raw).unwrap();
        assert_eq!(conflict_parsed.master.body_md, edited_desc);
        assert!(conflict_parsed.master.desc_conflict);

        // Re-serializing refreshes hash and body_md to match the adopted description.
        let reserialized = serialize_ics_resource(&conflict_parsed).unwrap();
        let reparsed = parse_ics_resource(&reserialized).unwrap();
        assert_eq!(reparsed.master.body_md, edited_desc);
        assert!(!reparsed.master.desc_conflict);
    }

    #[test]
    fn recurrence_scopes_this_following_and_all() {
        let raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VEVENT\r\n\
UID:series-1@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Standup\r\n\
DTSTART;TZID=UTC:20261201T090000\r\n\
DTEND;TZID=UTC:20261201T093000\r\n\
RRULE:FREQ=DAILY;COUNT=5\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";

        let base = parse_ics_resource(raw).unwrap();

        // 1. THIS edit creates override with RECURRENCE-ID inside same resource.
        let with_override = match apply_recurrence_mutation(
            &base,
            RecurrenceScope::This,
            Some("2026-12-03T09:00:00Z"),
            ComponentPatch {
                summary: Some("Standup especial".to_string()),
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        assert_eq!(with_override.overrides.len(), 1);
        assert_eq!(with_override.overrides[0].summary, "Standup especial");
        let ser_ov = serialize_ics_resource(&with_override).unwrap();
        assert!(ser_ov.contains("RECURRENCE-ID"));

        // 1b. THIS delete adds EXDATE and removes matching override.
        let after_del = match apply_recurrence_mutation(
            &with_override,
            RecurrenceScope::This,
            Some("2026-12-03T09:00:00Z"),
            ComponentPatch {
                delete: true,
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        assert!(after_del.overrides.is_empty());
        assert_eq!(after_del.master.exdates.len(), 1);
        let ser_del = serialize_ics_resource(&after_del).unwrap();
        assert!(ser_del.contains("EXDATE"));

        // 2. FOLLOWING on first occurrence behaves like ALL.
        let first_follow = apply_recurrence_mutation(
            &base,
            RecurrenceScope::Following,
            Some("2026-12-01T09:00:00Z"),
            ComponentPatch {
                summary: Some("Standup renombrado".to_string()),
                ..Default::default()
            },
            "new-series@flownotes.local",
        )
        .unwrap();
        match first_follow {
            RecurrenceMutationResult::UpdateSingle(r) => {
                assert_eq!(r.uid, "series-1@flownotes.local");
                assert_eq!(r.master.summary, "Standup renombrado");
            }
            other => panic!("expected UpdateSingle on first occurrence, got {other:?}"),
        }

        // 2b. FOLLOWING on occurrence #3 splits into truncated master (UNTIL) + new series.
        let split = apply_recurrence_mutation(
            &base,
            RecurrenceScope::Following,
            Some("2026-12-03T09:00:00Z"),
            ComponentPatch {
                summary: Some("Standup v2".to_string()),
                ..Default::default()
            },
            "series-2@flownotes.local",
        )
        .unwrap();
        match split {
            RecurrenceMutationResult::Split {
                truncated_master,
                new_series,
            } => {
                let trunc_rrule = truncated_master.master.rrule.as_deref().unwrap();
                assert!(trunc_rrule.contains("UNTIL=20261203T085959Z"), "{trunc_rrule}");
                assert!(!trunc_rrule.contains("COUNT="), "{trunc_rrule}");
                assert_eq!(new_series.uid, "series-2@flownotes.local");
                assert_eq!(new_series.master.summary, "Standup v2");
                assert_eq!(
                    new_series.master.rrule.as_deref().unwrap(),
                    "FREQ=DAILY;COUNT=3"
                );
            }
            other => panic!("expected Split, got {other:?}"),
        }

        // 3a. ALL shifting DTSTART with same frequency shifts override RECURRENCE-ID (normalized to UTC without TZID=UTC).
        let shifted = match apply_recurrence_mutation(
            &with_override,
            RecurrenceScope::All,
            None,
            ComponentPatch {
                dtstart: Some(Some(IcsDateTime::Utc(
                    Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap(),
                ))),
                dtend: Some(Some(IcsDateTime::Utc(
                    Utc.with_ymd_and_hms(2026, 12, 1, 10, 30, 0).unwrap(),
                ))),
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        assert_eq!(shifted.overrides.len(), 1);
        assert_eq!(
            shifted.overrides[0].recurrence_id,
            Some(IcsDateTime::Utc(
                Utc.with_ymd_and_hms(2026, 12, 3, 10, 0, 0).unwrap(),
            ))
        );
        let shifted_ics = serialize_ics_resource(&shifted).unwrap();
        assert!(!shifted_ics.contains("TZID=UTC"), "{shifted_ics}");
        assert!(shifted_ics.contains("RECURRENCE-ID:20261203T100000Z"), "{shifted_ics}");

        // 3b. ALL changing frequency clears incompatible overrides.
        let freq_changed = match apply_recurrence_mutation(
            &with_override,
            RecurrenceScope::All,
            None,
            ComponentPatch {
                rrule: Some(Some("FREQ=WEEKLY;COUNT=5".to_string())),
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        assert!(freq_changed.overrides.is_empty());
    }

    #[test]
    fn overdue_and_active_occurrence_collapse_within_90_day_window() {
        // Daily all-day VTODO starting 5 days ago (2026-12-17..2026-12-21 overdue relative to 2026-12-22 12:00Z).
        let raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VTODO\r\n\
UID:todo-daily-overdue@flownotes.local\r\n\
DTSTAMP:20261217T000000Z\r\n\
SUMMARY:Repasar apuntes\r\n\
DTSTART;VALUE=DATE:20261217\r\n\
DUE;VALUE=DATE:20261217\r\n\
RRULE:FREQ=DAILY\r\n\
STATUS:NEEDS-ACTION\r\n\
END:VTODO\r\n\
END:VCALENDAR\r\n";

        let parsed = parse_ics_resource(raw).unwrap();
        let now_utc = Utc
            .with_ymd_and_hms(2026, 12, 22, 12, 0, 0)
            .unwrap()
            .timestamp();

        let overdue = compute_overdue_summary(&parsed, now_utc, 90, chrono_tz::UTC)
            .unwrap()
            .expect("should have overdue occurrences");
        assert_eq!(overdue.0, "2026-12-17");
        assert_eq!(overdue.1, 5);

        let active = find_active_todo_occurrence(&parsed, now_utc, 90)
            .unwrap()
            .expect("should have active occurrence");
        assert_eq!(active.0, "2026-12-17");
        assert!(active.1, "infinite daily task should have future pending");
    }

    #[test]
    fn bundle_groups_by_uid_and_regenerates_uid() {
        let raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//Test//Test//EN\r\n\
BEGIN:VEVENT\r\n\
UID:a@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:A master\r\n\
DTSTART:20261201T090000Z\r\n\
DTEND:20261201T100000Z\r\n\
RRULE:FREQ=DAILY;COUNT=3\r\n\
END:VEVENT\r\n\
BEGIN:VEVENT\r\n\
UID:a@example.com\r\n\
RECURRENCE-ID:20261202T090000Z\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:A override\r\n\
DTSTART:20261202T110000Z\r\n\
DTEND:20261202T120000Z\r\n\
END:VEVENT\r\n\
BEGIN:VTODO\r\n\
UID:b@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:B task\r\n\
RELATED-TO;RELTYPE=PARENT:a@example.com\r\n\
END:VTODO\r\n\
END:VCALENDAR\r\n";

        let resources = parse_ics_bundle(raw).unwrap();
        assert_eq!(resources.len(), 2);
        assert_eq!(resources[0].uid, "a@example.com");
        assert_eq!(resources[0].overrides.len(), 1);
        assert_eq!(resources[1].uid, "b@example.com");
        assert_eq!(
            resources[1].master.related_to_uid.as_deref(),
            Some("a@example.com")
        );

        let cloned = regenerate_resource_uid(&resources[0], "a-clone@flownotes.local");
        assert_eq!(cloned.uid, "a-clone@flownotes.local");
        assert_eq!(cloned.master.uid, "a-clone@flownotes.local");
        assert_eq!(cloned.overrides[0].uid, "a-clone@flownotes.local");
        assert_eq!(
            cloned.master.imported_from_uid.as_deref(),
            Some("a@example.com")
        );

        let bundle_ics = serialize_ics_bundle(&resources).unwrap();
        let reparsed = parse_ics_bundle(&bundle_ics).unwrap();
        assert_eq!(reparsed.len(), 2);
    }

    #[test]
    fn following_split_shifts_retained_overrides_and_all_day_conversion_clears_incompatible() {
        let raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VEVENT\r\n\
UID:split-shift@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Clase\r\n\
DTSTART:20261201T090000Z\r\n\
DTEND:20261201T100000Z\r\n\
RRULE:FREQ=DAILY;COUNT=6\r\n\
EXDATE:20261205T090000Z\r\n\
END:VEVENT\r\n\
BEGIN:VEVENT\r\n\
UID:split-shift@flownotes.local\r\n\
RECURRENCE-ID:20261204T090000Z\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Clase movida\r\n\
DTSTART:20261204T110000Z\r\n\
DTEND:20261204T120000Z\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";

        let base = parse_ics_resource(raw).unwrap();
        let split = apply_recurrence_mutation(
            &base,
            RecurrenceScope::Following,
            Some("2026-12-03T09:00:00Z"),
            ComponentPatch {
                dtstart: Some(Some(IcsDateTime::Utc(
                    Utc.with_ymd_and_hms(2026, 12, 3, 10, 0, 0).unwrap(),
                ))),
                dtend: Some(Some(IcsDateTime::Utc(
                    Utc.with_ymd_and_hms(2026, 12, 3, 11, 0, 0).unwrap(),
                ))),
                ..Default::default()
            },
            "split-shift-2@flownotes.local",
        )
        .unwrap();

        let new_series = match split {
            RecurrenceMutationResult::Split { new_series, .. } => new_series,
            other => panic!("expected Split, got {other:?}"),
        };
        assert_eq!(new_series.overrides.len(), 1);
        assert_eq!(
            new_series.overrides[0].recurrence_id,
            Some(IcsDateTime::Utc(
                Utc.with_ymd_and_hms(2026, 12, 4, 10, 0, 0).unwrap()
            ))
        );
        assert_eq!(
            new_series.overrides[0].dtstart,
            Some(IcsDateTime::Utc(
                Utc.with_ymd_and_hms(2026, 12, 4, 12, 0, 0).unwrap()
            ))
        );
        assert_eq!(
            new_series.master.exdates,
            vec![IcsDateTime::Utc(
                Utc.with_ymd_and_hms(2026, 12, 5, 10, 0, 0).unwrap()
            )]
        );

        // Converting a timed series to all-day clears incompatible overrides/EXDATEs deterministically.
        let converted = match apply_recurrence_mutation(
            &base,
            RecurrenceScope::All,
            None,
            ComponentPatch {
                dtstart: Some(Some(IcsDateTime::Date(
                    NaiveDate::from_ymd_opt(2026, 12, 1).unwrap(),
                ))),
                dtend: Some(Some(IcsDateTime::Date(
                    NaiveDate::from_ymd_opt(2026, 12, 2).unwrap(),
                ))),
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        assert!(converted.overrides.is_empty());
        assert!(converted.master.exdates.is_empty());
    }

    #[test]
    fn utc_and_floating_datetimes_match_keys_and_follow_rfc5545() {
        // 1. TZID=UTC normalizes to Utc and never emits TZID=UTC.
        let utc_raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//Test//Test//EN\r\n\
BEGIN:VEVENT\r\n\
UID:utc-norm@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:UTC Event\r\n\
DTSTART;TZID=UTC:20261201T090000\r\n\
DTEND;TZID=UTC:20261201T100000\r\n\
RRULE:FREQ=DAILY;COUNT=3\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";
        let utc_parsed = parse_ics_resource(utc_raw).unwrap();
        let utc_res = match apply_recurrence_mutation(
            &utc_parsed,
            RecurrenceScope::This,
            Some("2026-12-02T09:00:00Z"),
            ComponentPatch {
                summary: Some("Override UTC".to_string()),
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        let utc_ics = serialize_ics_resource(&utc_res).unwrap();
        assert!(!utc_ics.contains("TZID=UTC"), "{utc_ics}");
        assert!(utc_ics.contains("RECURRENCE-ID:20261202T090000Z"), "{utc_ics}");

        // 2. Floating EXDATE and RECURRENCE-ID on a Zoned master match in master's timezone.
        let zoned_raw = format!(
            "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//Test//Test//EN\r\n\
{SAMPLE_VTIMEZONE_NY}\r\n\
BEGIN:VEVENT\r\n\
UID:zoned-floating@example.com\r\n\
DTSTAMP:20260301T120000Z\r\n\
SUMMARY:Daily NY\r\n\
DTSTART;TZID=America/New_York:20260302T080000\r\n\
DTEND;TZID=America/New_York:20260302T090000\r\n\
RRULE:FREQ=DAILY;COUNT=4\r\n\
EXDATE:20260303T080000\r\n\
END:VEVENT\r\n\
BEGIN:VEVENT\r\n\
UID:zoned-floating@example.com\r\n\
RECURRENCE-ID:20260304T080000\r\n\
DTSTAMP:20260301T120000Z\r\n\
SUMMARY:Daily NY Override\r\n\
DTSTART;TZID=America/New_York:20260304T100000\r\n\
DTEND;TZID=America/New_York:20260304T110000\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n"
        );
        let zoned = parse_ics_resource(&zoned_raw).unwrap();
        let occs = expand_occurrences(
            &zoned,
            "personal",
            Utc.with_ymd_and_hms(2026, 3, 1, 0, 0, 0).unwrap().timestamp(),
            Utc.with_ymd_and_hms(2026, 3, 10, 0, 0, 0).unwrap().timestamp(),
            chrono_tz::America::New_York,
        )
        .unwrap();
        // 4 instances minus 1 floating EXDATE (Mar 3) = 3, with Mar 4 replaced by override at 10:00.
        assert_eq!(occs.len(), 3, "{occs:?}");
        assert!(!occs.iter().any(|o| o.start.starts_with("2026-03-03")));
        let mar4 = occs
            .iter()
            .find(|o| o.occurrence_start.starts_with("2026-03-04"))
            .expect("override on Mar 4 should match");
        assert!(mar4.is_override);
        assert_eq!(mar4.summary, "Daily NY Override");
        assert!(mar4.start.contains("T10:00:00"));

        // 3. Floating DTSTART truncated via FOLLOWING emits floating UNTIL (no trailing Z).
        let floating_raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//Test//Test//EN\r\n\
BEGIN:VEVENT\r\n\
UID:floating-series@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Local Alarm\r\n\
DTSTART:20261201T080000\r\n\
DTEND:20261201T083000\r\n\
RRULE:FREQ=DAILY;COUNT=5\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";
        let floating = parse_ics_resource(floating_raw).unwrap();
        let truncated = match apply_recurrence_mutation(
            &floating,
            RecurrenceScope::Following,
            Some("2026-12-03T08:00:00"),
            ComponentPatch {
                delete: true,
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        let rr = truncated.master.rrule.as_deref().unwrap();
        assert_eq!(rr, "FREQ=DAILY;UNTIL=20261203T075959");
        assert!(!rr.contains('Z'));
    }

    #[test]
    fn lossless_roundtrip_preserves_display_valarm_extras_vfreebusy_and_period_rdate() {
        let raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//External//Cal//EN\r\n\
BEGIN:VEVENT\r\n\
UID:rich-lossless@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Evento completo\r\n\
DTSTART:20261222T150000Z\r\n\
DTEND:20261222T160000Z\r\n\
RDATE;VALUE=PERIOD:20261223T150000Z/PT1H\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
TRIGGER;VALUE=DATE-TIME:20261222T144500Z\r\n\
DESCRIPTION:Aviso\r\n\
REPEAT:2\r\n\
DURATION:PT5M\r\n\
UID:alarm-uid-1\r\n\
X-WR-ALARMUID:wr-alarm-1\r\n\
ACKNOWLEDGED:20261222T144600Z\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
BEGIN:VFREEBUSY\r\n\
UID:fb-1@example.com\r\n\
DTSTAMP:20261201T120000Z\r\n\
DTSTART:20261222T000000Z\r\n\
DTEND:20261223T000000Z\r\n\
FREEBUSY:20261222T150000Z/20261222T160000Z\r\n\
END:VFREEBUSY\r\n\
END:VCALENDAR\r\n";

        let parsed = parse_ics_resource(raw).unwrap();
        assert_eq!(parsed.extra_components.len(), 1);
        assert!(parsed.master.extra_props.iter().any(|p| p.name == "RDATE"));

        // Unrelated edit must retain alarm extras, VALUE=DATE-TIME, VFREEBUSY, and RDATE;VALUE=PERIOD.
        let edited = match apply_recurrence_mutation(
            &parsed,
            RecurrenceScope::All,
            None,
            ComponentPatch {
                summary: Some("Evento completo v2".to_string()),
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };

        let out = serialize_ics_resource(&edited).unwrap();
        let unfolded = icalendar::parser::unfold(&out);
        assert!(unfolded.contains("RDATE;VALUE=PERIOD:20261223T150000Z/PT1H"), "{unfolded}");
        assert!(unfolded.contains("TRIGGER;VALUE=DATE-TIME:20261222T144500Z"), "{unfolded}");
        assert!(unfolded.contains("REPEAT:2"), "{unfolded}");
        assert!(unfolded.contains("DURATION:PT5M"), "{unfolded}");
        assert!(unfolded.contains("UID:alarm-uid-1"), "{unfolded}");
        assert!(unfolded.contains("X-WR-ALARMUID:wr-alarm-1"), "{unfolded}");
        assert!(unfolded.contains("ACKNOWLEDGED:20261222T144600Z"), "{unfolded}");
        assert!(unfolded.contains("BEGIN:VFREEBUSY"), "{unfolded}");
        assert!(unfolded.contains("FREEBUSY:20261222T150000Z/20261222T160000Z"), "{unfolded}");
        assert!(unfolded.contains("END:VFREEBUSY"), "{unfolded}");

        // Bundle deduplication emits shared VFREEBUSY only once.
        let bundle = serialize_ics_bundle(&[edited.clone(), regenerate_resource_uid(&edited, "clone-2")]).unwrap();
        assert_eq!(bundle.matches("BEGIN:VFREEBUSY").count(), 1);
    }

    #[test]
    fn external_clearing_of_description_triggers_conflict_and_drops_stale_hash() {
        let old_hash = compute_desc_hash("Texto previo");
        let cleared_raw = format!(
            "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VEVENT\r\n\
UID:evt-desc-cleared@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Reunión\r\n\
DTSTART:20261222T150000Z\r\n\
DTEND:20261222T160000Z\r\n\
DESCRIPTION:\r\n\
X-FLOWNOTES-BODY-MD:## Texto previo\r\n\
X-FLOWNOTES-DESC-HASH:{old_hash}\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n"
        );
        let parsed = parse_ics_resource(&cleared_raw).unwrap();
        assert_eq!(parsed.master.body_md, "");
        assert!(parsed.master.desc_conflict);

        // Re-serializing must not emit stale X-FLOWNOTES-DESC-HASH so reload stays clean.
        let out = serialize_ics_resource(&parsed).unwrap();
        assert!(!out.contains("X-FLOWNOTES-DESC-HASH"), "{out}");
        assert!(!out.contains("X-FLOWNOTES-BODY-MD"), "{out}");
        let reparsed = parse_ics_resource(&out).unwrap();
        assert_eq!(reparsed.master.body_md, "");
        assert!(!reparsed.master.desc_conflict);

        // Missing DESCRIPTION without any stored hash still preserves X-FLOWNOTES-BODY-MD.
        let no_hash_raw = "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
BEGIN:VEVENT\r\n\
UID:evt-no-hash@flownotes.local\r\n\
DTSTAMP:20261201T120000Z\r\n\
SUMMARY:Sin hash\r\n\
DTSTART:20261222T150000Z\r\n\
DTEND:20261222T160000Z\r\n\
X-FLOWNOTES-BODY-MD:## Cuerpo rico\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";
        let no_hash_parsed = parse_ics_resource(no_hash_raw).unwrap();
        assert_eq!(no_hash_parsed.master.body_md, "## Cuerpo rico");
        assert!(!no_hash_parsed.master.desc_conflict);

        // description-only patch updates body_md and hash together.
        let desc_patched = match apply_recurrence_mutation(
            &no_hash_parsed,
            RecurrenceScope::All,
            None,
            ComponentPatch {
                description: Some("Nuevo texto plano".to_string()),
                ..Default::default()
            },
            "unused",
        )
        .unwrap()
        {
            RecurrenceMutationResult::UpdateSingle(r) => r,
            other => panic!("expected UpdateSingle, got {other:?}"),
        };
        assert_eq!(desc_patched.master.body_md, "Nuevo texto plano");
        let desc_out = serialize_ics_resource(&desc_patched).unwrap();
        let desc_unfolded = icalendar::parser::unfold(&desc_out);
        assert!(desc_unfolded.contains(&format!(
            "X-FLOWNOTES-DESC-HASH:{}",
            compute_desc_hash("Nuevo texto plano")
        )));
    }

    #[test]
    fn dst_spanning_event_keeps_end_utc_and_end_iso_consistent() {
        // Master starts 01:00-04:00 EST on Mar 7 (3h elapsed); Mar 8 crosses spring-forward 02:00->03:00.
        let raw = format!(
            "BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//FlowNotes//Calendar 1.0//ES\r\n\
{SAMPLE_VTIMEZONE_NY}\r\n\
BEGIN:VEVENT\r\n\
UID:evt-span-dst@flownotes.local\r\n\
DTSTAMP:20260301T120000Z\r\n\
SUMMARY:Mantenimiento\r\n\
DTSTART;TZID=America/New_York:20260307T010000\r\n\
DTEND;TZID=America/New_York:20260307T040000\r\n\
RRULE:FREQ=DAILY;COUNT=3\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n"
        );
        let parsed = parse_ics_resource(&raw).unwrap();
        // Query a window that would exclude 08:00Z if end_utc diverged from end_iso:
        // On Mar 8: start = 01:00 EST = 06:00Z, +3h elapsed = 09:00Z = 05:00 EDT.
        // Window starts at 08:30Z on Mar 8 -> overlaps ONLY if end_utc > 08:30Z (i.e. 09:00Z, matching end_iso 05:00 EDT).
        let occs = expand_occurrences(
            &parsed,
            "personal",
            Utc.with_ymd_and_hms(2026, 3, 8, 8, 30, 0).unwrap().timestamp(),
            Utc.with_ymd_and_hms(2026, 3, 8, 12, 0, 0).unwrap().timestamp(),
            chrono_tz::America::New_York,
        )
        .unwrap();
        assert_eq!(occs.len(), 1, "{occs:?}");
        let start_dt = DateTime::parse_from_rfc3339(&occs[0].start).unwrap();
        let end_dt = DateTime::parse_from_rfc3339(occs[0].end.as_deref().unwrap()).unwrap();
        assert_eq!(occs[0].start, "2026-03-08T01:00:00-05:00");
        assert_eq!(occs[0].end.as_deref(), Some("2026-03-08T05:00:00-04:00"));
        assert_eq!(end_dt.timestamp() - start_dt.timestamp(), 3 * 3600);
    }
}
