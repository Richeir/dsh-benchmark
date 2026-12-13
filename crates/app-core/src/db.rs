//! JSON file persistence for application state.
//!
//! Everything used to live in SQLite now lives as small JSON documents under
//! the user's home directory (`~/.tranquillitatis-lab/dsh-benchmark` by
//! default): settings,
//! workspace entries, test presets, benchmark run metadata, and an append-only
//! change outbox (`changes.jsonl`) so other processes still notice writes.
//!
//! A process-wide mutex serializes reads and writes; every operation reloads
//! from disk first, so an external writer's changes are observed just like
//! they were with the database. Writes go through a temporary file and a
//! rename, so a crash never leaves a half-written document behind.

use crate::models::{
    AnyModel, Entry, EntryInput, ModelChange, ModelPayload, Settings, TestPreset, TestPresetInput,
    UpdateSource, Workspace,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde::de::DeserializeOwned;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard};
use uuid::Uuid;

/// Default configuration directory inside the user's home directory.
pub fn default_config_root() -> Result<PathBuf> {
    let home = home_dir()
        .ok_or_else(|| Error::Validation("home directory unavailable".to_string()))?;
    Ok(home.join(".tranquillitatis-lab").join("dsh-benchmark"))
}

/// The legacy configuration directory (`~/.dsh-benchmark`) used before the
/// configuration moved under `~/.tranquillitatis-lab`.
fn legacy_config_root() -> Option<PathBuf> {
    home_dir().map(|home| home.join(".dsh-benchmark"))
}

fn home_dir() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .filter(|value| !value.as_os_str().is_empty())?;
    Some(PathBuf::from(home))
}

/// Move leftover legacy configuration files into the new configuration
/// directory, then remove the old one. Files already present in the new
/// directory win. Returns the legacy path when files were migrated.
pub fn migrate_legacy_config_root() -> Result<Option<PathBuf>> {
    let Some(legacy) = legacy_config_root() else {
        return Ok(None);
    };
    if !legacy.exists() {
        return Ok(None);
    }

    let root = default_config_root()?;
    std::fs::create_dir_all(&root)?;

    let mut migrated = 0;
    for entry in std::fs::read_dir(&legacy)? {
        let path = entry?.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name() else { continue };
        let target = root.join(name);
        if target.exists() {
            continue;
        }
        std::fs::rename(&path, &target)?;
        migrated += 1;
    }

    std::fs::remove_dir_all(&legacy)?;
    Ok(if migrated == 0 { None } else { Some(legacy) })
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("invalid input: {0}")]
    Validation(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

pub(crate) fn utc_now() -> String {
    Utc::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

/// Read a JSON document; `None` when the file does not exist yet.
pub(crate) fn read_document<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(serde_json::from_str(&text)?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(Error::Io(error)),
    }
}

/// Write a JSON document atomically (temporary file, then rename).
pub(crate) fn write_document<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let text = serde_json::to_string_pretty(value)?;
    let temporary = path.with_extension(format!("json.{}.tmp", std::process::id()));
    fs::write(&temporary, text)?;
    fs::rename(&temporary, path)?;
    Ok(())
}

fn settings_path(root: &Path) -> PathBuf {
    root.join("settings.json")
}

pub(crate) fn bench_settings_path(root: &Path) -> PathBuf {
    root.join("bench-settings.json")
}

fn workspace_path(root: &Path) -> PathBuf {
    root.join("workspace-data.json")
}

fn presets_path(root: &Path) -> PathBuf {
    root.join("test-presets.json")
}

fn changes_path(root: &Path) -> PathBuf {
    root.join("changes.jsonl")
}

#[derive(Serialize, Deserialize)]
struct WorkspaceDoc {
    #[serde(default)]
    workspaces: Vec<Workspace>,
    #[serde(default)]
    entries: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
struct PresetDoc {
    #[serde(default)]
    presets: Vec<TestPreset>,
}

/// Application state access.
///
/// Reads reload the JSON documents from disk; writes update the document and
/// append the change to the outbox before publishing the model event.
#[derive(Clone)]
pub struct QueryManager {
    pub(crate) inner: Arc<Inner>,
}

pub(crate) struct Inner {
    root: PathBuf,
    events_tx: mpsc::Sender<ModelPayload>,
    lock: Mutex<()>,
}

impl QueryManager {
    pub fn new(root: PathBuf, events_tx: mpsc::Sender<ModelPayload>) -> Self {
        Self {
            inner: Arc::new(Inner {
                root,
                events_tx,
                lock: Mutex::new(()),
            }),
        }
    }

    pub(crate) fn root(&self) -> &Path {
        &self.inner.root
    }

    /// Serialize every operation inside this process; the lock is recovered
    /// after a panic instead of poisoning the whole store.
    pub(crate) fn lock(&self) -> MutexGuard<'_, ()> {
        self.inner
            .lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn append_change(&self, payload: &ModelPayload) -> Result<()> {
        let path = changes_path(&self.inner.root);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file = fs::OpenOptions::new().create(true).append(true).open(path)?;
        writeln!(file, "{}", serde_json::to_string(payload)?)?;
        Ok(())
    }

    /// Persist the change, then publish it to the in-process event channel.
    fn record_change(&self, payload: &ModelPayload) -> Result<()> {
        self.append_change(payload)?;
        let _ = self.inner.events_tx.send(payload.clone());
        Ok(())
    }

    /// Create the rows a fresh install needs. Safe to call repeatedly.
    pub fn bootstrap(&self) -> Result<()> {
        let _lock = self.lock();

        if read_document::<Settings>(&settings_path(&self.inner.root))?.is_none() {
            self.write_settings_file(&Settings::default())?;
        }

        let mut events = Vec::new();

        let mut presets_doc = self.load_presets()?;
        if presets_doc.presets.is_empty() {
            let now = utc_now();
            let preset = TestPreset {
                id: Uuid::new_v4().to_string(),
                name: "默认预设".to_string(),
                agent_mode: "standard".to_string(),
                permission: "full".to_string(),
                terminal_version: "powershell5".to_string(),
                is_default: true,
                plugins: Vec::new(),
                run_mode: "desktop".to_string(),
                created_at: now.clone(),
                updated_at: now.clone(),
            };
            presets_doc.presets.push(preset.clone());
            self.write_presets_file(&presets_doc)?;
            events.push(ModelPayload {
                model: AnyModel::TestPreset(preset),
                change: ModelChange::Upsert { created: true },
                update_source: UpdateSource::Background,
            });
        }

        let mut workspace_doc = self.load_workspaces()?;
        if workspace_doc.workspaces.is_empty() {
            let now = utc_now();
            let workspace = Workspace {
                id: Uuid::new_v4().to_string(),
                name: "My Workspace".to_string(),
                created_at: now.clone(),
                updated_at: now,
            };
            workspace_doc.workspaces.push(workspace.clone());
            self.write_workspaces_file(&workspace_doc)?;
            events.push(ModelPayload {
                model: AnyModel::Workspace(workspace),
                change: ModelChange::Upsert { created: true },
                update_source: UpdateSource::Background,
            });
        }

        for event in events {
            let _ = self.inner.events_tx.send(event);
        }

        Ok(())
    }

    fn load_workspaces(&self) -> Result<WorkspaceDoc> {
        Ok(read_document(&workspace_path(&self.inner.root))?.unwrap_or(WorkspaceDoc {
            workspaces: Vec::new(),
            entries: Vec::new(),
        }))
    }

    fn write_workspaces_file(&self, doc: &WorkspaceDoc) -> Result<()> {
        write_document(&workspace_path(&self.inner.root), doc)
    }

    fn load_presets(&self) -> Result<PresetDoc> {
        Ok(read_document(&presets_path(&self.inner.root))?.unwrap_or(PresetDoc {
            presets: Vec::new(),
        }))
    }

    fn write_presets_file(&self, doc: &PresetDoc) -> Result<()> {
        write_document(&presets_path(&self.inner.root), doc)
    }

    fn write_settings_file(&self, settings: &Settings) -> Result<()> {
        write_document(&settings_path(&self.inner.root), settings)
    }

    pub fn list_workspaces(&self) -> Result<Vec<Workspace>> {
        let _lock = self.lock();
        let mut workspaces = self.load_workspaces()?.workspaces;
        workspaces.sort_by(|left, right| {
            (&left.created_at, &left.id).cmp(&(&right.created_at, &right.id))
        });
        Ok(workspaces)
    }

    pub fn workspace_exists(&self, id: &str) -> Result<bool> {
        let _lock = self.lock();
        Ok(self
            .load_workspaces()?
            .workspaces
            .iter()
            .any(|workspace| workspace.id == id))
    }

    pub fn list_entries(&self, workspace_id: &str) -> Result<Vec<Entry>> {
        let _lock = self.lock();
        let mut entries: Vec<Entry> = self
            .load_workspaces()?
            .entries
            .into_iter()
            .filter(|entry| entry.workspace_id == workspace_id)
            .collect();
        entries.sort_by(|left, right| {
            left.sort_priority
                .partial_cmp(&right.sort_priority)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| (&left.created_at, &left.id).cmp(&(&right.created_at, &right.id)))
        });
        Ok(entries)
    }

    pub fn get_entry(&self, id: &str) -> Result<Option<Entry>> {
        let _lock = self.lock();
        Ok(self
            .load_workspaces()?
            .entries
            .into_iter()
            .find(|entry| entry.id == id))
    }

    pub fn upsert_entry(&self, input: EntryInput, source: &UpdateSource) -> Result<Entry> {
        let _lock = self.lock();
        let id = input
            .id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let mut doc = self.load_workspaces()?;
        let existing = doc.entries.iter().find(|entry| entry.id == id);
        let sort_priority = input
            .sort_priority
            .or_else(|| existing.map(|entry| entry.sort_priority))
            .unwrap_or(0.0);

        let now = utc_now();
        let entry = Entry {
            id: id.clone(),
            workspace_id: input.workspace_id,
            title: input.title,
            body: input.body,
            sort_priority,
            created_at: existing
                .map(|entry| entry.created_at.clone())
                .unwrap_or_else(|| now.clone()),
            updated_at: now,
        };
        let created = existing.is_none();

        doc.entries.retain(|entry| entry.id != id);
        doc.entries.push(entry.clone());
        self.write_workspaces_file(&doc)?;

        self.record_change(&ModelPayload {
            model: AnyModel::Entry(entry.clone()),
            change: ModelChange::Upsert { created },
            update_source: source.clone(),
        })?;

        Ok(entry)
    }

    pub fn delete_entry(&self, id: &str, source: &UpdateSource) -> Result<()> {
        let _lock = self.lock();
        let mut doc = self.load_workspaces()?;
        let Some(position) = doc.entries.iter().position(|entry| entry.id == id) else {
            return Ok(());
        };
        let entry = doc.entries.remove(position);
        self.write_workspaces_file(&doc)?;

        self.record_change(&ModelPayload {
            model: AnyModel::Entry(entry),
            change: ModelChange::Delete,
            update_source: source.clone(),
        })?;

        Ok(())
    }

    pub fn get_settings(&self) -> Result<Settings> {
        let _lock = self.lock();
        Ok(read_document(&settings_path(&self.inner.root))?.unwrap_or_default())
    }

    pub fn set_settings(&self, settings: Settings, source: &UpdateSource) -> Result<Settings> {
        let _lock = self.lock();
        self.write_settings_file(&settings)?;

        self.record_change(&ModelPayload {
            model: AnyModel::Settings(settings.clone()),
            change: ModelChange::Upsert { created: true },
            update_source: source.clone(),
        })?;

        Ok(settings)
    }

    pub fn list_test_presets(&self) -> Result<Vec<TestPreset>> {
        let _lock = self.lock();
        let mut presets = self.load_presets()?.presets;
        presets.sort_by(|left, right| {
            (&left.created_at, &left.id).cmp(&(&right.created_at, &right.id))
        });
        Ok(presets)
    }

    pub fn upsert_test_preset(
        &self,
        input: TestPresetInput,
        source: &UpdateSource,
    ) -> Result<TestPreset> {
        let _lock = self.lock();
        let id = input
            .id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let mut doc = self.load_presets()?;
        let existing = doc.presets.iter().find(|preset| preset.id == id);
        if let Some(existing) = existing
            && existing.is_default
            && existing.name != input.name
        {
            return Err(Error::Validation("默认预设不能改名".to_string()));
        }

        let now = utc_now();
        let preset = TestPreset {
            id: id.clone(),
            name: input.name,
            agent_mode: input.agent_mode,
            permission: input.permission,
            terminal_version: input.terminal_version,
            is_default: existing.map(|preset| preset.is_default).unwrap_or(false),
            plugins: input.plugins,
            run_mode: input.run_mode,
            created_at: existing
                .map(|preset| preset.created_at.clone())
                .unwrap_or_else(|| now.clone()),
            updated_at: now,
        };
        let created = existing.is_none();

        doc.presets.retain(|preset| preset.id != id);
        doc.presets.push(preset.clone());
        self.write_presets_file(&doc)?;

        self.record_change(&ModelPayload {
            model: AnyModel::TestPreset(preset.clone()),
            change: ModelChange::Upsert { created },
            update_source: source.clone(),
        })?;

        Ok(preset)
    }

    pub fn delete_test_preset(&self, id: &str, source: &UpdateSource) -> Result<()> {
        let _lock = self.lock();
        let mut doc = self.load_presets()?;
        let Some(position) = doc.presets.iter().position(|preset| preset.id == id) else {
            return Ok(());
        };
        if doc.presets[position].is_default {
            return Err(Error::Validation("默认预设不能删除".to_string()));
        }
        let preset = doc.presets.remove(position);
        self.write_presets_file(&doc)?;

        self.record_change(&ModelPayload {
            model: AnyModel::TestPreset(preset),
            change: ModelChange::Delete,
            update_source: source.clone(),
        })?;

        Ok(())
    }

    /// Number of outbox entries written so far (1-based ids match line order).
    pub fn latest_change_id(&self) -> Result<i64> {
        let _lock = self.lock();
        Ok(read_change_lines(&self.inner.root)?.len() as i64)
    }

    /// Return external (non-window) changes after `after_id`, plus the new cursor.
    ///
    /// Window-originated writes are delivered immediately over the in-process
    /// channel; polling only exists so external writers (another process, a CLI)
    /// are still noticed.
    pub fn poll_changes(&self, after_id: i64, limit: i64) -> Result<(Vec<ModelPayload>, i64)> {
        let _lock = self.lock();
        let lines = read_change_lines(&self.inner.root)?;

        let mut cursor = after_id;
        let mut events = Vec::new();
        let mut taken = 0i64;
        for line in &lines {
            if taken >= limit {
                break;
            }
            taken += 1;
            // A trailing line that does not parse belongs to a writer that is
            // still mid-append; leave the cursor before it.
            let payload: ModelPayload = match serde_json::from_str(line) {
                Ok(payload) => payload,
                Err(_) => break,
            };
            cursor += 1;
            if !matches!(payload.update_source, UpdateSource::Window { .. }) {
                events.push(payload);
            }
        }

        Ok((events, cursor))
    }
}

fn read_change_lines(root: &Path) -> Result<Vec<String>> {
    match fs::read_to_string(changes_path(root)) {
        Ok(text) => Ok(text
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(str::to_string)
            .collect()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(Error::Io(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn test_db() -> (QueryManager, mpsc::Receiver<ModelPayload>) {
        let root = std::env::temp_dir().join(format!("dsh-core-test-{}", Uuid::new_v4()));
        let (events_tx, events_rx) = mpsc::channel();
        let database = QueryManager::new(root, events_tx);
        database.bootstrap().expect("bootstrap");
        (database, events_rx)
    }

    fn drain(rx: &mpsc::Receiver<ModelPayload>) {
        while rx.try_recv().is_ok() {}
    }

    #[test]
    fn bootstrap_is_idempotent() {
        let (database, _rx) = test_db();
        database.bootstrap().expect("second bootstrap");

        let workspaces = database.list_workspaces().expect("workspaces");
        assert_eq!(workspaces.len(), 1);
    }

    #[test]
    fn entry_write_emits_after_commit_and_is_recorded_in_outbox() {
        let (database, rx) = test_db();
        drain(&rx);
        let workspace = database.list_workspaces().expect("workspaces").remove(0);
        let cursor = database.latest_change_id().expect("cursor");

        let entry = database
            .upsert_entry(
                EntryInput {
                    id: None,
                    workspace_id: workspace.id,
                    title: "First entry".to_string(),
                    body: "body".to_string(),
                    sort_priority: Some(1.0),
                },
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("upsert");

        let event = rx.recv().expect("local event");
        match event.model {
            AnyModel::Entry(model) => assert_eq!(model.id, entry.id),
            other => panic!("unexpected model: {other:?}"),
        }

        let (polled, next_cursor) = database.poll_changes(cursor, 200).expect("poll");
        assert!(
            polled.is_empty(),
            "window events must not be replayed by the poller"
        );
        assert!(next_cursor > cursor);

        let stored = database.get_entry(&entry.id).expect("read").expect("entry");
        assert_eq!(stored.title, "First entry");
    }

    #[test]
    fn delete_is_idempotent_and_emits_once() {
        let (database, rx) = test_db();
        drain(&rx);
        let workspace = database.list_workspaces().expect("workspaces").remove(0);

        let entry = database
            .upsert_entry(
                EntryInput {
                    id: None,
                    workspace_id: workspace.id,
                    title: "Delete me".to_string(),
                    body: String::new(),
                    sort_priority: None,
                },
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("upsert");
        drain(&rx);

        database
            .delete_entry(
                &entry.id,
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("delete");
        assert!(rx.try_recv().is_ok(), "delete should emit an event");

        database
            .delete_entry(
                &entry.id,
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("second delete");
        assert!(database.get_entry(&entry.id).expect("read").is_none());
    }

    #[test]
    fn test_preset_round_trip() {
        let (database, _rx) = test_db();
        let seeded = database.list_test_presets().expect("presets");
        assert_eq!(seeded.len(), 1);

        let source = UpdateSource::Window {
            label: "main".to_string(),
        };
        let preset = database
            .upsert_test_preset(
                TestPresetInput {
                    id: None,
                    name: "PTC 预设".to_string(),
                    agent_mode: "ptc".to_string(),
                    permission: "full".to_string(),
                    terminal_version: "powershell7".to_string(),
                    plugins: vec!["dsh-ops".to_string()],
                    run_mode: "web".to_string(),
                },
                &source,
            )
            .expect("upsert");
        assert_eq!(preset.name, "PTC 预设");
        assert_eq!(preset.plugins, vec!["dsh-ops".to_string()]);
        assert_eq!(preset.run_mode, "web");

        let updated = database
            .upsert_test_preset(
                TestPresetInput {
                    id: Some(preset.id.clone()),
                    name: "改名后的预设".to_string(),
                    agent_mode: "standard".to_string(),
                    permission: "workspace".to_string(),
                    terminal_version: "powershell5".to_string(),
                    plugins: Vec::new(),
                    run_mode: "desktop".to_string(),
                },
                &source,
            )
            .expect("update");
        assert_eq!(updated.name, "改名后的预设");

        let listed = database.list_test_presets().expect("presets");
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|candidate| candidate.id == preset.id));
    }

    #[test]
    fn test_preset_default_cannot_be_renamed() {
        let (database, _rx) = test_db();
        let source = UpdateSource::Window {
            label: "main".to_string(),
        };
        let seeded = database.list_test_presets().expect("presets").remove(0);

        let rejected = database.upsert_test_preset(
            TestPresetInput {
                id: Some(seeded.id.clone()),
                name: "改名后的默认预设".to_string(),
                agent_mode: seeded.agent_mode.clone(),
                permission: seeded.permission.clone(),
                terminal_version: seeded.terminal_version.clone(),
                plugins: Vec::new(),
                run_mode: "desktop".to_string(),
            },
            &source,
        );
        assert!(matches!(rejected, Err(Error::Validation(_))));

        let updated = database
            .upsert_test_preset(
                TestPresetInput {
                    id: Some(seeded.id.clone()),
                    name: seeded.name.clone(),
                    agent_mode: "standard".to_string(),
                    permission: "workspace".to_string(),
                    terminal_version: "niubash".to_string(),
                    plugins: vec!["dsh-live-compact".to_string()],
                    run_mode: "headless".to_string(),
                },
                &source,
            )
            .expect("update");
        assert_eq!(updated.name, seeded.name);
        assert_eq!(updated.permission, "workspace");
        assert_eq!(updated.terminal_version, "niubash");
        assert_eq!(updated.plugins, vec!["dsh-live-compact".to_string()]);
        assert_eq!(updated.run_mode, "headless");
    }

    #[test]
    fn test_preset_delete_rejects_default_and_removes_others() {
        let (database, rx) = test_db();
        drain(&rx);
        let source = UpdateSource::Window {
            label: "main".to_string(),
        };
        let seeded = database.list_test_presets().expect("presets").remove(0);
        assert!(seeded.is_default);

        let rejected = database.delete_test_preset(&seeded.id, &source);
        assert!(matches!(rejected, Err(Error::Validation(_))));
        assert_eq!(database.list_test_presets().expect("presets").len(), 1);

        let created = database
            .upsert_test_preset(
                TestPresetInput {
                    id: None,
                    name: "可删除预设".to_string(),
                    agent_mode: "standard".to_string(),
                    permission: "full".to_string(),
                    terminal_version: "powershell5".to_string(),
                    plugins: Vec::new(),
                    run_mode: "desktop".to_string(),
                },
                &source,
            )
            .expect("upsert");
        assert!(!created.is_default);
        drain(&rx);

        database
            .delete_test_preset(&created.id, &source)
            .expect("delete");
        let listed = database.list_test_presets().expect("presets");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, seeded.id);

        let payload = rx.try_recv().expect("delete event");
        assert!(matches!(payload.change, ModelChange::Delete));
        assert_eq!(payload.model.id(), created.id);
    }

    #[test]
    fn settings_round_trip() {
        let (database, _rx) = test_db();
        let settings = Settings {
            theme: "dark".to_string(),
            last_workspace_id: Some("workspace".to_string()),
            dsh_ops_source_dir: Some("D:\\dev\\github\\dsh-ops".to_string()),
            dsh_live_compact_source_dir: Some("D:\\dev\\github\\dsh-live-compact".to_string()),
        };
        database
            .set_settings(
                settings.clone(),
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("set settings");

        let stored = database.get_settings().expect("get settings");
        assert_eq!(stored.theme, "dark");
        assert_eq!(stored.last_workspace_id.as_deref(), Some("workspace"));
        assert_eq!(
            stored.dsh_ops_source_dir.as_deref(),
            Some("D:\\dev\\github\\dsh-ops")
        );
        assert_eq!(
            stored.dsh_live_compact_source_dir.as_deref(),
            Some("D:\\dev\\github\\dsh-live-compact")
        );
    }
}