use super::{
    inventory::{folded_path, validate_snapshot, Entry, Kind, Snapshot},
    journal::{hex_hash, Journal},
};
use crate::{calendar_ics::parse_ics_resource, error::AppError};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub id: String,
    pub revision: u64,
    pub base: Snapshot,
    pub local: Snapshot,
    pub remote: Snapshot,
}

pub struct Merge {
    pub target: Snapshot,
    pub base: Snapshot,
    pub conflicts: Vec<Conflict>,
}

fn same(left: Option<&Entry>, right: Option<&Entry>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(left), Some(right)) => left.same_version(right),
        _ => false,
    }
}

#[derive(Default)]
struct Dependencies {
    paths: BTreeSet<String>,
    identities: BTreeSet<(Kind, String)>,
    references: BTreeSet<(Kind, String)>,
    folders: BTreeSet<String>,
    trashed: BTreeSet<String>,
    trash_groups: BTreeSet<String>,
    calendar: bool,
    calendar_catalog: bool,
    note: bool,
    tags_catalog: bool,
}

fn marker_refs(raw: &str) -> impl Iterator<Item = &str> {
    raw.split("<!--").skip(1).filter_map(|comment| {
        let (comment, _) = comment.split_once("-->")?;
        let comment = comment.trim();
        comment
            .strip_prefix("fn-cal:")
            .or_else(|| comment.strip_prefix("fn-event:"))
            .map(str::trim)
            .filter(|uid| !uid.is_empty())
    })
}

fn dependencies(
    entries: impl Iterator<Item = Entry>,
    journal: Option<&Journal>,
) -> Result<Dependencies, AppError> {
    let mut result = Dependencies::default();
    let mut seen = BTreeSet::new();
    for entry in entries {
        result.paths.insert(folded_path(&entry.path));
        result
            .identities
            .insert((entry.kind, entry.logical_id.clone()));
        if entry.kind == Kind::Folder {
            result.folders.insert(folded_path(&entry.path));
        }
        let parts: Vec<_> = entry.path.split('/').collect();
        if parts.len() >= 3 && parts[0] == ".flownotes" && parts[1] == "trash" {
            result.trash_groups.insert(parts[2].to_string());
        }
        result.calendar |=
            entry.kind == Kind::CalendarItem || entry.path.starts_with(".flownotes/calendars/");
        result.calendar_catalog |=
            entry.kind == Kind::Catalog && entry.path == ".flownotes/calendars/calendars.json";
        result.note |= entry.kind == Kind::Note;
        result.tags_catalog |= entry.kind == Kind::Catalog && entry.path == ".flownotes/tags.json";
        let Some(journal) = journal else { continue };
        if !seen.insert(entry.hash.clone()) {
            continue;
        }
        if entry.kind == Kind::Note {
            let text = std::fs::read_to_string(journal.content_path(&entry.hash)?)?;
            result
                .references
                .extend(marker_refs(&text).map(|uid| (Kind::CalendarItem, uid.to_string())));
        } else if entry.kind == Kind::CalendarItem {
            let text = std::fs::read_to_string(journal.content_path(&entry.hash)?)?;
            let resource = parse_ics_resource(&text)?;
            for comp in std::iter::once(&resource.master).chain(resource.overrides.iter()) {
                if let Some(uid) = &comp.related_to_uid {
                    result.references.insert((Kind::CalendarItem, uid.clone()));
                }
                if let Some(id) = &comp.source_note_id {
                    result.references.insert((Kind::Note, id.clone()));
                }
            }
        } else if entry.kind == Kind::Trash && entry.path.ends_with("/metadata.json") {
            let metadata: serde_json::Value =
                serde_json::from_reader(std::fs::File::open(journal.content_path(&entry.hash)?)?)?;
            if let Some(path) = metadata
                .get("entry")
                .and_then(|value| value.get("originalRelPath"))
                .or_else(|| metadata.get("originalRelPath"))
                .and_then(|value| value.as_str())
            {
                result.trashed.insert(folded_path(path));
            }
        }
    }
    Ok(result)
}

fn group_root(parents: &mut [usize], mut index: usize) -> usize {
    while parents[index] != index {
        parents[index] = parents[parents[index]];
        index = parents[index];
    }
    index
}

fn select(snapshot: &Snapshot, ids: &[String]) -> Snapshot {
    ids.iter()
        .filter_map(|id| snapshot.get(id).map(|entry| (id.clone(), entry.clone())))
        .collect()
}

fn replace(snapshot: &mut Snapshot, id: &str, entry: Option<&Entry>) {
    if let Some(entry) = entry {
        snapshot.insert(id.to_string(), entry.clone());
    } else {
        snapshot.remove(id);
    }
}

fn merge(
    base: &Snapshot,
    local: &Snapshot,
    remote: &Snapshot,
    revision: u64,
    journal: Option<&Journal>,
) -> Result<Merge, AppError> {
    validate_snapshot(base)?;
    validate_snapshot(local)?;
    validate_snapshot(remote)?;
    let ids: Vec<String> = base
        .keys()
        .chain(local.keys())
        .chain(remote.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|id| !same(base.get(*id), local.get(*id)) || !same(base.get(*id), remote.get(*id)))
        .cloned()
        .collect();
    let dependencies = ids
        .iter()
        .map(|id| {
            dependencies(
                [base.get(id), local.get(id), remote.get(id)]
                    .into_iter()
                    .flatten()
                    .cloned(),
                journal,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut parents: Vec<_> = (0..ids.len()).collect();
    let mut path_groups = BTreeMap::new();
    let mut identity_groups = BTreeMap::new();
    let mut folder_groups = BTreeMap::new();
    let mut trash_groups = BTreeMap::new();
    let mut calendar_catalog = None;
    let mut tags_catalog = None;
    for (index, dependency) in dependencies.iter().enumerate() {
        let mut connect = |other: usize| {
            let left = group_root(&mut parents, index);
            let right = group_root(&mut parents, other);
            parents[left] = right;
        };
        for path in &dependency.paths {
            if let Some(other) = path_groups.insert(path.clone(), index) {
                connect(other);
            }
        }
        for identity in &dependency.identities {
            if let Some(other) = identity_groups.insert(identity.clone(), index) {
                connect(other);
            }
        }
        for folder in dependency.folders.iter().chain(&dependency.trashed) {
            if let Some(other) = folder_groups.insert(folder.clone(), index) {
                connect(other);
            }
        }
        for id in &dependency.trash_groups {
            if let Some(other) = trash_groups.insert(id.clone(), index) {
                connect(other);
            }
        }
        if dependency.calendar_catalog {
            if let Some(other) = calendar_catalog.replace(index) {
                connect(other);
            }
        }
        if dependency.tags_catalog {
            if let Some(other) = tags_catalog.replace(index) {
                connect(other);
            }
        }
    }
    for (index, dependency) in dependencies.iter().enumerate() {
        let mut connect = |other: usize| {
            let left = group_root(&mut parents, index);
            let right = group_root(&mut parents, other);
            parents[left] = right;
        };
        for path in &dependency.paths {
            if let Some(other) = folder_groups.get(path) {
                connect(*other);
            }
            for (offset, _) in path.match_indices('/') {
                if let Some(other) = folder_groups.get(&path[..offset]) {
                    connect(*other);
                }
                // File-to-folder swaps involve a blocking ancestor even if the
                // other side introduced a directory without a folder object.
                if let Some(other) = path_groups.get(&path[..offset]) {
                    if !dependencies[*other].folders.contains(&path[..offset]) {
                        connect(*other);
                    }
                }
            }
        }
        for identity in &dependency.references {
            if let Some(other) = identity_groups.get(identity) {
                connect(*other);
            }
        }
        if dependency.calendar {
            if let Some(other) = calendar_catalog {
                connect(other);
            }
        }
        if dependency.note {
            if let Some(other) = tags_catalog {
                connect(other);
            }
        }
    }
    let mut groups = BTreeMap::<usize, Vec<String>>::new();
    for (index, id) in ids.into_iter().enumerate() {
        groups
            .entry(group_root(&mut parents, index))
            .or_default()
            .push(id);
    }

    let mut result = Merge {
        target: local.clone(),
        base: base.clone(),
        conflicts: Vec::new(),
    };
    for (_, group) in groups {
        let local_changed = group.iter().any(|id| !same(base.get(id), local.get(id)));
        let remote_changed = group.iter().any(|id| !same(base.get(id), remote.get(id)));
        let identical = group.iter().all(|id| same(local.get(id), remote.get(id)));
        if local_changed && remote_changed && !identical {
            result.conflicts.push(Conflict {
                id: hex_hash(group.join("\0").as_bytes())[..32].into(),
                revision,
                base: select(base, &group),
                local: select(local, &group),
                remote: select(remote, &group),
            });
            continue;
        }
        for id in &group {
            // The merge keeps locally edited objects pending, while accepting a
            // remote version only after the atomic apply on disk has completed.
            replace(&mut result.base, id, remote.get(id));
            if remote_changed {
                replace(&mut result.target, id, remote.get(id));
            }
        }
    }
    validate_snapshot(&result.target)?;
    validate_snapshot(&result.base)?;
    Ok(result)
}

pub fn reconcile(
    base: &Snapshot,
    local: &Snapshot,
    remote: &Snapshot,
    revision: u64,
) -> Result<Merge, AppError> {
    merge(base, local, remote, revision, None)
}

pub fn reconcile_with_journal(
    base: &Snapshot,
    local: &Snapshot,
    remote: &Snapshot,
    revision: u64,
    journal: &Journal,
) -> Result<Merge, AppError> {
    merge(base, local, remote, revision, Some(journal))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::{inventory::opaque_id, journal::hex_hash};
    use tempfile::TempDir;

    fn entry(id: &str, path: &str, text: &str) -> Entry {
        Entry {
            object_id: id.into(),
            kind: Kind::Note,
            path: path.into(),
            logical_id: id.into(),
            hash: hex_hash(text.as_bytes()),
            size: text.len() as u64,
            blocks: vec![],
        }
    }
    fn snapshot(entries: &[Entry]) -> Snapshot {
        entries
            .iter()
            .map(|entry| (entry.object_id.clone(), entry.clone()))
            .collect()
    }
    #[test]
    fn three_way_disjoint_and_delete_edit() {
        let a = opaque_id();
        let b = opaque_id();
        let base = snapshot(&[entry(&a, "A.md", "a"), entry(&b, "B.md", "b")]);
        let local = snapshot(&[entry(&a, "A.md", "aa"), entry(&b, "B.md", "b")]);
        let remote = snapshot(&[entry(&a, "A.md", "a"), entry(&b, "B.md", "bb")]);
        let merged = reconcile(&base, &local, &remote, 1).unwrap();
        assert!(merged.conflicts.is_empty());
        assert_eq!(merged.target[&a].hash, local[&a].hash);
        assert_eq!(merged.target[&b].hash, remote[&b].hash);
        let mut remote = remote;
        remote.remove(&a);
        let merged = reconcile(&base, &local, &remote, 2).unwrap();
        assert_eq!(merged.conflicts.len(), 1);
        assert!(merged.conflicts[0].remote.is_empty());
        assert_eq!(merged.conflicts[0].local[&a].hash, local[&a].hash);
    }

    #[test]
    fn same_path_different_id_is_a_conflict() {
        let a = opaque_id();
        let b = opaque_id();
        let local = snapshot(&[entry(&a, "Nota.md", "a")]);
        let remote = snapshot(&[entry(&b, "nota.md", "b")]);
        let merged = reconcile(&Snapshot::new(), &local, &remote, 1).unwrap();
        assert_eq!(merged.target, local);
        assert_eq!(merged.conflicts.len(), 1);
    }

    #[test]
    fn associated_files_are_grouped_conservatively() {
        let tmp = TempDir::new().unwrap();
        let journal = Journal::open(&tmp.path().join("sync.db")).unwrap();
        let note_id = opaque_id();
        let object_id = opaque_id();
        let uid = "T1";
        let note_before = format!("---\nid: {note_id}\n---\n<!-- fn-cal:{uid} -->");
        let note_after = format!("{note_before}\nCambio de nota");
        let before = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:T1\r\nSUMMARY:Tarea\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        let after = before.replace("SUMMARY:Tarea", "SUMMARY:Terminada");
        for bytes in [&note_before, &note_after, &before.to_string(), &after] {
            journal.store_content(bytes.as_bytes()).unwrap();
        }
        let mut todo = entry(&object_id, ".flownotes/calendars/default/T1.ics", before);
        todo.kind = Kind::CalendarItem;
        todo.logical_id = uid.into();
        let mut todo_after = todo.clone();
        todo_after.hash = hex_hash(after.as_bytes());
        todo_after.size = after.len() as u64;
        let base = snapshot(&[entry(&note_id, "N.md", &note_before), todo.clone()]);
        let local = snapshot(&[entry(&note_id, "N.md", &note_after), todo.clone()]);
        let remote = snapshot(&[entry(&note_id, "N.md", &note_before), todo_after]);
        let merged = reconcile_with_journal(&base, &local, &remote, 1, &journal).unwrap();
        assert_eq!(merged.conflicts.len(), 1);
        assert_eq!(merged.conflicts[0].base.len(), 2);
    }
}
