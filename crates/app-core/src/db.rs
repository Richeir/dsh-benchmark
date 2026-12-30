//! JSON file persistence for application state.
//!
//! Everything used to live in SQLite now lives as small JSON documents under
//! the user's home directory (`~/.tranquillitatis-lab/dsh-benchmark` by
//! default): settings, test presets, benchmark run metadata, and an
//! append-only change outbox (`changes.jsonl`) so other processes still
//! notice writes.
//!
//! A process-wide mutex serializes reads and writes; every operation reloads
//! from disk first, so an external writer's changes are observed just like
//! they were with the database. Writes go through a temporary file and a
//! rename, so a crash never leaves a half-written document behind.

use crate::models::{AnyModel, ModelChange, ModelPayload, Settings, TestPreset, TestPresetInput, UpdateSource};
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

fn presets_path(root: &Path) -> PathBuf {
    root.join("test-presets.json")
}

fn changes_path(root: &Path) -> PathBuf {
    root.join("changes.jsonl")
}

const BASELINE_STANDARD_NAME: &str = "DSH 默认";
const LEGACY_BASELINE_STANDARD_NAME: &str = "默认预设";
const BASELINE_PTC_NAME: &str = "DSH（PTC）";
const LEGACY_BASELINE_PTC_NAME: &str = "默认 PTC";

fn seed_preset(
    name: &str,
    agent_mode: &str,
    permission: &str,
    terminal_version: &str,
    is_default: bool,
    plugins: Vec<String>,
    now: &str,
) -> TestPreset {
    TestPreset {
        id: Uuid::new_v4().to_string(),
        name: name.to_string(),
        agent_mode: agent_mode.to_string(),
        permission: permission.to_string(),
        terminal_version: terminal_version.to_string(),
        is_default,
        plugins,
        run_mode: "desktop".to_string(),
        created_at: now.to_string(),
        updated_at: now.to_string(),
    }
}

fn preset_sort_rank(preset: &TestPreset) -> u8 {
    if preset.is_default {
        if preset.name == BASELINE_STANDARD_NAME {
            0
        } else if preset.name == BASELINE_PTC_NAME {
            1
        } else {
            2
        }
    } else {
        3
    }
}

fn base_presets(now: &str) -> Vec<TestPreset> {
    vec![
        seed_preset(
            BASELINE_STANDARD_NAME,
            "standard",
            "full",
            "powershell5",
            true,
            Vec::new(),
            now,
        ),
        seed_preset(
            BASELINE_PTC_NAME,
            "ptc",
            "full",
            "powershell5",
            true,
            Vec::new(),
            now,
        ),
        seed_preset(
            "DSH-OPS 默认",
            "standard",
            "full",
            "niubash",
            false,
            vec!["dsh-ops".to_string()],
            now,
        ),
        seed_preset(
            "DSH-OPS (PTC)",
            "ops-ptc",
            "full",
            "niubash",
            false,
            vec!["dsh-ops".to_string()],
            now,
        ),
    ]
}

fn sort_test_presets(presets: &mut [TestPreset]) {
    presets.sort_by(|left, right| {
        (preset_sort_rank(left), &left.created_at, &left.id)
            .cmp(&(preset_sort_rank(right), &right.created_at, &right.id))
    });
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
            let seeded = base_presets(&now);
            for preset in seeded {
                presets_doc.presets.push(preset.clone());
                events.push(ModelPayload {
                    model: AnyModel::TestPreset(preset),
                    change: ModelChange::Upsert { created: true },
                    update_source: UpdateSource::Background,
                });
            }
            self.write_presets_file(&presets_doc)?;
        } else {
            let now = utc_now();
            let mut dirty = false;

            let baselines: [(&str, &str, &str); 2] = [
                (
                    BASELINE_STANDARD_NAME,
                    LEGACY_BASELINE_STANDARD_NAME,
                    "standard",
                ),
                (BASELINE_PTC_NAME, LEGACY_BASELINE_PTC_NAME, "ptc"),
            ];
            for (name, legacy_name, agent_mode) in baselines {
                if let Some(existing) = presets_doc
                    .presets
                    .iter_mut()
                    .find(|preset| preset.name == name || preset.name == legacy_name)
                {
                    if existing.name != name || !existing.is_default {
                        existing.name = name.to_string();
                        existing.is_default = true;
                        existing.updated_at = now.clone();
                        dirty = true;
                        events.push(ModelPayload {
                            model: AnyModel::TestPreset(existing.clone()),
                            change: ModelChange::Upsert { created: false },
                            update_source: UpdateSource::Background,
                        });
                    }
                } else {
                    let preset = seed_preset(
                        name,
                        agent_mode,
                        "full",
                        "powershell5",
                        true,
                        Vec::new(),
                        &now,
                    );
                    presets_doc.presets.push(preset.clone());
                    dirty = true;
                    events.push(ModelPayload {
                        model: AnyModel::TestPreset(preset),
                        change: ModelChange::Upsert { created: true },
                        update_source: UpdateSource::Background,
                    });
                }
            }

            if dirty {
                self.write_presets_file(&presets_doc)?;
            }
        }

        prune_retired_outbox_models(&self.inner.root)?;

        for event in events {
            let _ = self.inner.events_tx.send(event);
        }

        Ok(())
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
        sort_test_presets(&mut presets);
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
        {
            return Err(Error::Validation("基准预设不能编辑".to_string()));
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
            return Err(Error::Validation("基准预设不能删除".to_string()));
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

/// Drop outbox lines for models that no longer exist. The `workspace` and
/// `entry` models were retired when the product narrowed to benchmarking;
/// leftover lines would otherwise stall `poll_changes`, because an
/// unparseable line stops the cursor. Outbox ids are line order and the poll
/// cursor starts from the current line count at boot, so rewriting here is
/// safe.
fn prune_retired_outbox_models(root: &Path) -> Result<()> {
    let path = changes_path(root);
    let Ok(text) = fs::read_to_string(&path) else {
        return Ok(());
    };
    let retired = |line: &str| {
        line.contains("\"modelType\":\"workspace\"") || line.contains("\"modelType\":\"entry\"")
    };
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    let kept: Vec<&str> = lines.iter().copied().filter(|line| !retired(line)).collect();
    if kept.len() == lines.len() {
        return Ok(());
    }
    let mut rewritten = String::new();
    for line in &kept {
        rewritten.push_str(line);
        rewritten.push('\n');
    }
    fs::write(&path, rewritten)?;
    Ok(())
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
        let presets = database.list_test_presets().expect("presets");
        assert_eq!(presets.len(), 4);
        assert_eq!(presets[0].name, "DSH 默认");
        assert!(presets[0].is_default);
        assert_eq!(presets[1].name, "DSH（PTC）");
        assert!(presets[1].is_default);
        assert!(!presets[2].is_default);
        assert!(!presets[3].is_default);
        let optional_names: std::collections::HashSet<&str> =
            presets[2..].iter().map(|p| p.name.as_str()).collect();
        assert!(optional_names.contains("DSH-OPS 默认"));
        assert!(optional_names.contains("DSH-OPS (PTC)"));
    }

    #[test]
    fn bootstrap_upgrades_existing_default_ptc_and_orders_baselines_first() {
        let root = std::env::temp_dir().join(format!("dsh-core-upgrade-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).expect("root");
        let doc = PresetDoc {
            presets: vec![
                TestPreset {
                    id: "std".to_string(),
                    name: "默认预设".to_string(),
                    agent_mode: "standard".to_string(),
                    permission: "full".to_string(),
                    terminal_version: "powershell5".to_string(),
                    is_default: true,
                    plugins: Vec::new(),
                    run_mode: "desktop".to_string(),
                    created_at: "2026-12-13 07:28:12".to_string(),
                    updated_at: "2026-12-13 07:28:12".to_string(),
                },
                TestPreset {
                    id: "ops-ptc".to_string(),
                    name: "DSH-OPS (PTC)".to_string(),
                    agent_mode: "ops-ptc".to_string(),
                    permission: "full".to_string(),
                    terminal_version: "niubash".to_string(),
                    is_default: false,
                    plugins: vec!["dsh-ops".to_string()],
                    run_mode: "desktop".to_string(),
                    created_at: "2026-12-13 07:33:15".to_string(),
                    updated_at: "2026-12-19 06:12:59".to_string(),
                },
                TestPreset {
                    id: "ptc".to_string(),
                    name: "默认 PTC".to_string(),
                    agent_mode: "ptc".to_string(),
                    permission: "full".to_string(),
                    terminal_version: "powershell5".to_string(),
                    is_default: false,
                    plugins: Vec::new(),
                    run_mode: "desktop".to_string(),
                    created_at: "2026-12-19 06:10:39".to_string(),
                    updated_at: "2026-12-19 06:11:01".to_string(),
                },
            ],
        };
        write_document(&presets_path(&root), &doc).expect("write presets");

        let (events_tx, _events_rx) = mpsc::channel();
        let database = QueryManager::new(root.clone(), events_tx);
        database.bootstrap().expect("bootstrap");

        let listed = database.list_test_presets().expect("presets");
        assert_eq!(listed.len(), 3);
        assert_eq!(listed[0].id, "std");
        assert_eq!(listed[0].name, "DSH 默认");
        assert!(listed[0].is_default);
        assert_eq!(listed[1].id, "ptc");
        assert_eq!(listed[1].name, "DSH（PTC）");
        assert!(listed[1].is_default);
        assert_eq!(listed[2].id, "ops-ptc");
        assert!(!listed[2].is_default);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn settings_write_emits_after_commit_and_is_recorded_in_outbox() {
        let (database, rx) = test_db();
        drain(&rx);
        let cursor = database.latest_change_id().expect("cursor");

        database
            .set_settings(
                Settings {
                    theme: "dark".to_string(),
                    dsh_install_dir: None,
                    dsh_ops_source_dir: None,
                    dsh_live_compact_source_dir: None,
                    ..Settings::default()
                },
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("set settings");

        let event = rx.recv().expect("local event");
        match event.model {
            AnyModel::Settings(model) => assert_eq!(model.theme, "dark"),
            other => panic!("unexpected model: {other:?}"),
        }

        let (polled, next_cursor) = database.poll_changes(cursor, 200).expect("poll");
        assert!(
            polled.is_empty(),
            "window events must not be replayed by the poller"
        );
        assert!(next_cursor > cursor);
    }

    #[test]
    fn external_writer_changes_are_polled_by_a_second_instance() {
        let root = std::env::temp_dir().join(format!("dsh-core-outbox-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).expect("root");
        let (events_tx, _events_rx) = mpsc::channel();
        let local = QueryManager::new(root.clone(), events_tx);
        local.bootstrap().expect("bootstrap");
        let cursor = local.latest_change_id().expect("cursor");

        // A second QueryManager on the same root simulates another process:
        // its own mutex and event channel, shared disk state.
        let (external_tx, _external_rx) = mpsc::channel();
        let external = QueryManager::new(root.clone(), external_tx);
        external
            .set_settings(
                Settings {
                    theme: "light".to_string(),
                    dsh_install_dir: None,
                    dsh_ops_source_dir: None,
                    dsh_live_compact_source_dir: None,
                    ..Settings::default()
                },
                &UpdateSource::Background,
            )
            .expect("external write");

        let (polled, next_cursor) = local.poll_changes(cursor, 200).expect("poll");
        assert_eq!(polled.len(), 1);
        match &polled[0].model {
            AnyModel::Settings(model) => assert_eq!(model.theme, "light"),
            other => panic!("unexpected model: {other:?}"),
        }
        assert!(next_cursor > cursor);

        assert_eq!(local.get_settings().expect("get").theme, "light");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn bootstrap_prunes_retired_workspace_and_entry_outbox_lines() {
        let root = std::env::temp_dir().join(format!("dsh-core-prune-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).expect("root");
        let (events_tx, _events_rx) = mpsc::channel();
        let database = QueryManager::new(root.clone(), events_tx);
        database.bootstrap().expect("bootstrap");

        fs::write(
            changes_path(&root),
            concat!(
                "{\"model\":{\"modelType\":\"workspace\",\"data\":{\"id\":\"w1\"}},\"change\":{\"type\":\"upsert\",\"created\":true},\"updateSource\":{\"type\":\"window\",\"label\":\"main\"}}\n",
                "{\"model\":{\"modelType\":\"entry\",\"data\":{\"id\":\"e1\"}},\"change\":{\"type\":\"delete\"},\"updateSource\":{\"type\":\"background\"}}\n",
                "{\"model\":{\"modelType\":\"settings\",\"data\":{\"theme\":\"dark\"}},\"change\":{\"type\":\"upsert\",\"created\":true},\"updateSource\":{\"type\":\"window\",\"label\":\"main\"}}\n",
            ),
        )
        .expect("outbox");

        database.bootstrap().expect("second bootstrap");

        let lines = read_change_lines(&root).expect("lines");
        assert_eq!(lines.len(), 1);
        assert!(lines[0].contains("\"modelType\":\"settings\""));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn test_preset_round_trip() {
        let (database, _rx) = test_db();
        let seeded = database.list_test_presets().expect("presets");
        assert_eq!(seeded.len(), 4);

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
        assert_eq!(listed.len(), 5);
        assert!(listed.iter().any(|candidate| candidate.id == preset.id));
    }

    #[test]
    fn test_preset_baseline_cannot_be_edited() {
        let (database, _rx) = test_db();
        let source = UpdateSource::Window {
            label: "main".to_string(),
        };
        let seeded = database.list_test_presets().expect("presets");
        for baseline in &seeded[..2] {
            assert!(baseline.is_default);

            let rename_rejected = database.upsert_test_preset(
                TestPresetInput {
                    id: Some(baseline.id.clone()),
                    name: format!("改名后的 {}", baseline.name),
                    agent_mode: baseline.agent_mode.clone(),
                    permission: baseline.permission.clone(),
                    terminal_version: baseline.terminal_version.clone(),
                    plugins: baseline.plugins.clone(),
                    run_mode: baseline.run_mode.clone(),
                },
                &source,
            );
            assert!(matches!(rename_rejected, Err(Error::Validation(_))));

            let edit_rejected = database.upsert_test_preset(
                TestPresetInput {
                    id: Some(baseline.id.clone()),
                    name: baseline.name.clone(),
                    agent_mode: "standard".to_string(),
                    permission: "workspace".to_string(),
                    terminal_version: "niubash".to_string(),
                    plugins: vec!["dsh-live-compact".to_string()],
                    run_mode: "headless".to_string(),
                },
                &source,
            );
            assert!(matches!(edit_rejected, Err(Error::Validation(_))));
        }
    }

    #[test]
    fn test_preset_delete_rejects_default_and_removes_others() {
        let (database, rx) = test_db();
        drain(&rx);
        let source = UpdateSource::Window {
            label: "main".to_string(),
        };
        let seeded = database.list_test_presets().expect("presets");
        assert_eq!(seeded.len(), 4);
        assert!(seeded[0].is_default);
        assert!(seeded[1].is_default);

        assert!(matches!(
            database.delete_test_preset(&seeded[0].id, &source),
            Err(Error::Validation(_))
        ));
        assert!(matches!(
            database.delete_test_preset(&seeded[1].id, &source),
            Err(Error::Validation(_))
        ));
        assert_eq!(database.list_test_presets().expect("presets").len(), 4);

        let optional = seeded.iter().find(|p| p.name == "DSH-OPS 默认").expect("ops default");
        database
            .delete_test_preset(&optional.id, &source)
            .expect("delete optional");
        assert_eq!(database.list_test_presets().expect("presets").len(), 3);

        // Re-running bootstrap must not re-add deleted optional base presets.
        database.bootstrap().expect("re-bootstrap");
        assert_eq!(database.list_test_presets().expect("presets").len(), 3);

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
        assert_eq!(listed.len(), 3);
        assert!(listed.iter().any(|p| p.id == seeded[0].id));
        assert!(listed.iter().any(|p| p.id == seeded[1].id));

        let payload = rx.try_recv().expect("delete event");
        assert!(matches!(payload.change, ModelChange::Delete));
        assert_eq!(payload.model.id(), created.id);
    }

    #[test]
    fn settings_round_trip() {
        let (database, _rx) = test_db();
        let settings = Settings {
            theme: "dark".to_string(),
            dsh_install_dir: Some("D:\\Program Files\\DeepSeek Harness".to_string()),
            dsh_ops_source_dir: Some("D:\\dev\\github\\dsh-ops".to_string()),
            dsh_live_compact_source_dir: Some("D:\\dev\\github\\dsh-live-compact".to_string()),
            ..Settings::default()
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
        assert_eq!(
            stored.dsh_install_dir.as_deref(),
            Some("D:\\Program Files\\DeepSeek Harness")
        );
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