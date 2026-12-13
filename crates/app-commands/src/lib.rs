use app_core::{
    BenchmarkRun, BenchmarkSettings, QueryManager, Settings, UpdateSource, new_benchmark_run_id,
};
use app_rpc_schema::{
    AppMetadata, AppMetadataReq, BenchmarkArtifactReadReq, BenchmarkArtifactReadRes,
    BenchmarkExportSessionReq, BenchmarkExportSessionRes, BenchmarkMirroredSession,
    BenchmarkPerformance, BenchmarkPerformanceReq, BenchmarkProfileInspect,
    BenchmarkProfileInspectReq, BenchmarkRunCancelReq, BenchmarkRunDeleteReq, BenchmarkRunDetail,
    BenchmarkRunEventsReq, BenchmarkRunEventsRes, BenchmarkRunGetReq, BenchmarkRunListReq,
    BenchmarkRunOpenDirectoryReq, BenchmarkRunStartReq, BenchmarkRunStartRes,
    BenchmarkSettingsGetReq, BenchmarkSettingsSetReq, BenchmarkTaskCatalogItem,
    BenchmarkTaskCatalogReq, BenchmarkTaskPerformance, CheckState, DatabaseInfo, DatabaseInfoReq,
    OpenDatabaseDirectoryReq, PluginDiagnostics, PluginDiagnosticsReq, PluginStatus, SettingsGetReq,
    SettingsSetReq, SystemCheck, SystemStatus, SystemStatusReq, TestPreset, TestPresetDeleteReq,
    TestPresetInput, TestPresetListReq, TestPresetUpsertReq,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Core(#[from] app_core::Error),
    #[error("{0}")]
    Validation(String),
    #[error("benchmark: {0}")]
    Runner(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Map a use-case error onto the structured RPC contract so the frontend
/// receives a stable `code`, a human `message`, and a `retryable` hint instead
/// of a flattened string. Validation and lookup failures are not retryable;
/// runner and I/O failures may succeed on a retry once the process or disk
/// state changes, so they are marked retryable. The caller decides what to do
/// with the code.
impl From<Error> for app_rpc::RpcError {
    fn from(error: Error) -> Self {
        match &error {
            Error::Validation(message) => app_rpc::RpcError::new("validation", message.clone()),
            Error::Runner(message) => app_rpc::RpcError::new("runner", message.clone())
                .with_retryable(true),
            Error::Core(app_core::Error::NotFound(id)) => {
                app_rpc::RpcError::new("not_found", id.clone())
                    .with_details(serde_json::json!({ "id": id }))
            }
            Error::Core(app_core::Error::Validation(message)) => {
                app_rpc::RpcError::new("validation", message.clone())
            }
            Error::Core(app_core::Error::Io(_) | app_core::Error::Json(_)) => {
                app_rpc::RpcError::new("command_failed", error.to_string()).with_retryable(true)
            }
        }
    }
}

/// Everything the host needs to launch one benchmark sweep.
#[derive(Debug, Clone)]
pub struct BenchmarkRequest {
    pub task_ids: Vec<String>,
    pub preset: Option<String>,
    pub source_home: Option<String>,
    pub timeout_ms: Option<u32>,
    pub minimize: bool,
    pub artifact_dir: PathBuf,
    /// Overrides the host's default `tools/bench/run.ts`.
    pub runner_path: Option<PathBuf>,
    /// Passed to the runner as `--exe`; absent lets the launcher resolve the
    /// installed desktop app like a normal CLI run.
    pub dsh_exe: Option<PathBuf>,
}

/// Narrow surface a use case needs from its host.
///
/// Tauri implements this with window/config handles; tests and a future CLI
/// can implement it with their own context. Business code never sees `AppHandle`.
pub trait Host {
    fn db(&self) -> &QueryManager;
    fn client_id(&self) -> &str;
    fn app_version(&self) -> String;
    fn config_root(&self) -> &std::path::Path;

    /// Root for benchmark artifact directories.
    fn benchmark_root(&self) -> PathBuf {
        std::env::temp_dir().join("dsh-benchmark-runs")
    }

    /// Repository root containing `bench/tasks`; `None` disables the catalog
    /// and the UI falls back to its static task list.
    fn benchmark_repo_root(&self) -> Option<PathBuf> {
        None
    }

    /// Block a run before the DB row exists when node, the runner script, the
    /// source home credentials, or the configured DSH executable are unusable.
    fn check_benchmark(&self, _request: &BenchmarkRequest, _source_home: &Path) -> Result<()> {
        Ok(())
    }

    /// Launch the Node runner. It must return after the child is spawned;
    /// finishing the DB row is the host's responsibility when the child exits.
    fn start_benchmark(&self, _run_id: &str, _request: &BenchmarkRequest) -> Result<()> {
        Err(Error::Runner(
            "benchmark runner is unavailable in this host".to_string(),
        ))
    }

    fn cancel_benchmark(&self, _run_id: &str) -> Result<()> {
        Err(Error::Runner("no benchmark runner is active".to_string()))
    }

    /// Delete a run directory, refusing anything outside `root`.
    fn delete_benchmark_artifacts(&self, _root: &Path, _artifact_dir: &Path) -> Result<()> {
        Ok(())
    }

    /// Mirror a finished run's sessions into `target_home` and report the
    /// sessions that were copied.
    fn export_benchmark_sessions(
        &self,
        _artifact_dir: &Path,
        _target_home: &Path,
    ) -> Result<Vec<BenchmarkMirroredSession>> {
        Err(Error::Runner(
            "session export is unavailable in this host".to_string(),
        ))
    }
}

/// Resolve the DSH home the runner will copy credentials from, matching the
/// runner's own default (`$DSH_HOME`, then `~/.dsh`).
pub fn resolve_source_home(explicit: Option<&str>) -> PathBuf {
    if let Some(value) = explicit.map(str::trim).filter(|value| !value.is_empty()) {
        return PathBuf::from(value);
    }
    if let Some(value) = std::env::var_os("DSH_HOME").filter(|value| !value.is_empty()) {
        return PathBuf::from(value);
    }
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
        .join(".dsh")
}

pub fn app_metadata(host: &impl Host, _request: AppMetadataReq) -> Result<AppMetadata> {
    Ok(AppMetadata {
        app_version: host.app_version(),
        schema_version: 3,
        capabilities: vec![
            "config-files".to_string(),
            "model-events".to_string(),
            "outbox".to_string(),
            "benchmark".to_string(),
        ],
    })
}

pub fn settings_get(host: &impl Host, _request: SettingsGetReq) -> Result<Settings> {
    Ok(host.db().get_settings()?)
}

pub fn settings_set(host: &impl Host, request: SettingsSetReq) -> Result<Settings> {
    let mut settings = request.settings;
    settings.theme = settings.theme.trim().to_ascii_lowercase();
    if !matches!(settings.theme.as_str(), "light" | "dark" | "system") {
        return Err(Error::Validation(format!(
            "unsupported theme: {}",
            settings.theme
        )));
    }

    let source = UpdateSource::Window {
        label: host.client_id().to_string(),
    };
    Ok(host.db().set_settings(settings, &source)?)
}

pub fn database_info(host: &impl Host, _request: DatabaseInfoReq) -> Result<DatabaseInfo> {
    let root = host.config_root();
    let path = root.to_string_lossy().into_owned();
    Ok(DatabaseInfo {
        path: Some(path.clone()),
        directory: Some(path),
    })
}

pub fn open_database_directory(host: &impl Host, _request: OpenDatabaseDirectoryReq) -> Result<()> {
    open_directory(host.config_root())
}

/// Ask the platform to open an existing directory. The program choice is
/// factored out so it can be tested without spawning anything.
fn open_directory(path: &Path) -> Result<()> {
    let (program, args) = open_dir_command(path);
    std::process::Command::new(program)
        .args(args)
        .spawn()
        .map(|_child| ())
        .map_err(|error| Error::Validation(format!("无法打开目录：{error}")))
}

fn open_dir_command(path: &Path) -> (String, Vec<String>) {
    let path = path.to_string_lossy().into_owned();
    #[cfg(target_os = "windows")]
    {
        ("explorer".to_string(), vec![path])
    }
    #[cfg(target_os = "macos")]
    {
        ("open".to_string(), vec![path])
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        ("xdg-open".to_string(), vec![path])
    }
}

pub fn benchmark_run_start(
    host: &impl Host,
    request: BenchmarkRunStartReq,
) -> Result<BenchmarkRunStartRes> {
    let mut tasks = Vec::new();
    for task in request.tasks {
        let task = task.trim();
        if task.is_empty() {
            return Err(Error::Validation("benchmark task id is empty".to_string()));
        }
        if !tasks.iter().any(|existing| existing == task) {
            tasks.push(task.to_string());
        }
    }
    if tasks.is_empty() {
        return Err(Error::Validation(
            "benchmark needs at least one task".to_string(),
        ));
    }
    if let Some(timeout) = request.timeout_ms {
        if timeout == 0 {
            return Err(Error::Validation("timeoutMs must be positive".to_string()));
        }
    }
    if host
        .db()
        .list_benchmark_runs()?
        .iter()
        .any(|run| run.status == "running")
    {
        return Err(Error::Validation(
            "a benchmark run is already running".to_string(),
        ));
    }

    let settings = host.db().get_benchmark_settings()?;
    let source_home = trim_optional(request.source_home).or_else(|| settings.source_home.clone());
    let preset = trim_optional(request.preset).or_else(|| settings.default_preset.clone());
    let timeout_ms = request.timeout_ms.or(settings.default_timeout_ms);
    let artifact_root = settings
        .artifact_root
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| host.benchmark_root());
    let source_home_path = resolve_source_home(source_home.as_deref());
    let source_home_record = source_home_path.to_string_lossy().into_owned();
    let run_id = new_benchmark_run_id();
    let artifact_dir = artifact_root.join(&run_id);
    let launch = BenchmarkRequest {
        task_ids: tasks.clone(),
        preset: preset.clone(),
        source_home: Some(source_home_record.clone()),
        timeout_ms,
        minimize: request.minimize.unwrap_or(true),
        artifact_dir: artifact_dir.clone(),
        runner_path: settings.runner_path.as_deref().map(PathBuf::from),
        dsh_exe: settings.dsh_exe.as_deref().map(PathBuf::from),
    };

    // Preflight before the DB row exists: a bad Node/runner/credentials setup
    // should fail loudly without leaving a phantom run in the history.
    host.check_benchmark(&launch, &source_home_path)?;
    host.db().create_benchmark_run(
        &run_id,
        &artifact_root,
        &artifact_dir,
        Some(&source_home_record),
        preset.as_deref(),
        &tasks,
    )?;

    if let Err(error) = host.start_benchmark(&run_id, &launch) {
        let _ = host.db().fail_benchmark_run(&run_id, &error.to_string());
        return Err(error);
    }
    Ok(BenchmarkRunStartRes { run_id })
}

fn trim_optional(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub fn benchmark_run_list(
    host: &impl Host,
    request: BenchmarkRunListReq,
) -> Result<Vec<BenchmarkRun>> {
    let mut runs = host.db().list_benchmark_runs()?;
    if let Some(status) = trim_optional(request.status) {
        if !matches!(
            status.as_str(),
            "running" | "completed" | "failed" | "cancelled"
        ) {
            return Err(Error::Validation(format!(
                "unsupported benchmark status filter: {status}"
            )));
        }
        runs.retain(|run| run.status == status);
    }
    let offset = request.offset.unwrap_or(0) as usize;
    if offset > 0 {
        runs = runs.into_iter().skip(offset).collect();
    }
    if let Some(limit) = request.limit {
        runs.truncate(limit as usize);
    }
    Ok(runs)
}

pub fn benchmark_run_get(
    host: &impl Host,
    request: BenchmarkRunGetReq,
) -> Result<BenchmarkRunDetail> {
    let run = host
        .db()
        .get_benchmark_run(&request.run_id)?
        .ok_or_else(|| Error::Validation(format!("benchmark run not found: {}", request.run_id)))?;
    let tasks = host.db().list_benchmark_tasks(&run.id)?;
    let events_path = std::path::Path::new(&run.artifact_dir).join("events.ndjson");
    let mut events: Vec<String> = std::fs::read_to_string(events_path)
        .map(|text| {
            text.lines()
                .filter(|line| !line.trim().is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if events.len() > 200 {
        events = events.split_off(events.len() - 200);
    }
    Ok(BenchmarkRunDetail { run, tasks, events })
}

pub fn benchmark_run_cancel(host: &impl Host, request: BenchmarkRunCancelReq) -> Result<()> {
    let Some(run) = host.db().get_benchmark_run(&request.run_id)? else {
        return Err(Error::Validation(format!(
            "benchmark run not found: {}",
            request.run_id
        )));
    };
    if run.status != "running" {
        return Ok(());
    }
    host.db()
        .mark_benchmark_cancelled(&run.id, "cancel requested by user")?;
    host.cancel_benchmark(&run.id)?;
    Ok(())
}

pub fn benchmark_run_delete(host: &impl Host, request: BenchmarkRunDeleteReq) -> Result<()> {
    let Some(run) = host.db().get_benchmark_run(&request.run_id)? else {
        return Ok(());
    };
    let root = run
        .artifact_root
        .map(PathBuf::from)
        .unwrap_or_else(|| host.benchmark_root());
    // Remove artifacts before the row so a failed file deletion is retried on
    // the next attempt instead of leaving an orphan directory behind a deleted
    // row. This matches the retention path used by `benchmark_runs_to_prune`.
    host.delete_benchmark_artifacts(&root, Path::new(&run.artifact_dir))?;
    host.db().delete_benchmark_run(&request.run_id)?;
    Ok(())
}

/// Finished runs beyond `retain` that retention may delete, oldest first.
/// `retain == 0` disables pruning. The caller removes artifacts before rows so
/// a failed file deletion is retried on the next run.
pub fn benchmark_runs_to_prune(database: &QueryManager, retain: u32) -> Result<Vec<BenchmarkRun>> {
    if retain == 0 {
        return Ok(Vec::new());
    }
    let mut finished = 0usize;
    let mut victims = Vec::new();
    for run in database.list_benchmark_runs()? {
        if run.status == "running" {
            continue;
        }
        if finished < retain as usize {
            finished += 1;
            continue;
        }
        victims.push(run);
    }
    victims.reverse();
    Ok(victims)
}

pub fn benchmark_settings_get(
    host: &impl Host,
    _request: BenchmarkSettingsGetReq,
) -> Result<BenchmarkSettings> {
    Ok(host.db().get_benchmark_settings()?)
}

pub fn benchmark_settings_set(
    host: &impl Host,
    request: BenchmarkSettingsSetReq,
) -> Result<BenchmarkSettings> {
    let settings = normalize_benchmark_settings(request.settings)?;
    Ok(host.db().set_benchmark_settings(settings)?)
}

fn normalize_benchmark_settings(mut settings: BenchmarkSettings) -> Result<BenchmarkSettings> {
    settings.source_home = trim_optional(settings.source_home);
    settings.dsh_exe = trim_optional(settings.dsh_exe);
    settings.runner_path = trim_optional(settings.runner_path);
    settings.artifact_root = trim_optional(settings.artifact_root);
    settings.default_preset = trim_optional(settings.default_preset);
    if settings.retain_runs > 1_000 {
        return Err(Error::Validation("retainRuns must be <= 1000".to_string()));
    }
    if let Some(timeout) = settings.default_timeout_ms {
        if timeout == 0 {
            return Err(Error::Validation(
                "defaultTimeoutMs must be positive".to_string(),
            ));
        }
    }
    for (label, value) in [
        ("sourceHome", settings.source_home.as_deref()),
        ("dshExe", settings.dsh_exe.as_deref()),
        ("runnerPath", settings.runner_path.as_deref()),
        ("artifactRoot", settings.artifact_root.as_deref()),
    ] {
        if let Some(path) = value {
            if !Path::new(path).is_absolute() {
                return Err(Error::Validation(format!(
                    "{label} must be an absolute path: {path}"
                )));
            }
        }
    }
    Ok(settings)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogTaskDoc {
    id: String,
    title: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    verify: Vec<CatalogCheckDoc>,
    #[serde(default = "default_repeat")]
    repeat: u32,
    #[serde(default = "default_task_timeout_ms")]
    timeout_ms: u32,
}

#[derive(Debug, Deserialize)]
struct CatalogCheckDoc {
    #[serde(rename = "type")]
    check_type: String,
}

fn default_repeat() -> u32 {
    1
}

fn default_task_timeout_ms() -> u32 {
    900_000
}

pub fn benchmark_task_catalog(
    host: &impl Host,
    _request: BenchmarkTaskCatalogReq,
) -> Result<Vec<BenchmarkTaskCatalogItem>> {
    let root = host
        .benchmark_repo_root()
        .ok_or_else(|| Error::Validation("benchmark task catalog is unavailable".to_string()))?;
    let directory = root.join("bench").join("tasks");
    let entries = std::fs::read_dir(&directory)
        .map_err(|error| Error::Validation(format!("{}: {error}", directory.display())))?;
    let mut items = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| Error::Validation(error.to_string()))?;
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if !file_name.ends_with(".task.json") {
            continue;
        }
        let text = std::fs::read_to_string(entry.path())
            .map_err(|error| Error::Validation(format!("{file_name}: {error}")))?;
        let doc: CatalogTaskDoc = serde_json::from_str(&text).map_err(|error| {
            Error::Validation(format!("{file_name}: invalid task JSON: {error}"))
        })?;
        items.push(BenchmarkTaskCatalogItem {
            id: doc.id,
            title: doc.title,
            prompt: doc.prompt,
            checks: doc
                .verify
                .into_iter()
                .map(|check| check.check_type)
                .collect(),
            repeat: doc.repeat,
            timeout_ms: doc.timeout_ms,
        });
    }
    items.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(items)
}

pub fn benchmark_profile_inspect(
    host: &impl Host,
    request: BenchmarkProfileInspectReq,
) -> Result<BenchmarkProfileInspect> {
    let settings = host.db().get_benchmark_settings()?;
    let home = resolve_source_home(
        request
            .source_home
            .as_deref()
            .or(settings.source_home.as_deref()),
    );
    let profile_dir = home.join("profiles").join("desktop");
    let cordis = profile_dir.join("cordis.yml");
    let patch = profile_dir.join("cordis.patch.yml");
    let (provider, model, preset) = patch
        .is_file()
        .then(|| read_profile_summary(&patch))
        .unwrap_or((None, None, None));
    let enabled_plugins = detect_enabled_plugins(&[&cordis, &patch]);
    let desktop_cli_path = detect_desktop_cli_path(settings.dsh_exe.as_deref());
    Ok(BenchmarkProfileInspect {
        source_home: home.to_string_lossy().into_owned(),
        exists: home.is_dir(),
        has_credentials: home.join(".credentials.yaml").is_file(),
        profile_dir: profile_dir.to_string_lossy().into_owned(),
        has_cordis: cordis.is_file(),
        has_patch: patch.is_file(),
        profile_patch_sha256: file_sha16(&patch),
        profile_cordis_sha256: file_sha16(&cordis),
        provider,
        model,
        preset,
        enabled_plugins,
        desktop_cli_path,
    })
}

fn detect_enabled_plugins(files: &[&Path]) -> Vec<String> {
    let mut found = Vec::new();
    let contents: Vec<String> = files
        .iter()
        .filter_map(|path| std::fs::read_to_string(path).ok())
        .collect();
    for plugin in ["dsh-ops", "dsh-live-compact"] {
        let active = contents.iter().any(|text| {
            text.lines().any(|line| {
                let trimmed = line.trim();
                !trimmed.is_empty() && !trimmed.starts_with('#') && trimmed.contains(plugin)
            })
        });
        if active {
            found.push(plugin.to_string());
        }
    }
    found
}

fn detect_desktop_cli_path(configured_dsh_exe: Option<&str>) -> Option<String> {
    let mut candidates = Vec::new();
    if let Some(exe) = configured_dsh_exe.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(parent) = Path::new(exe).parent() {
            #[cfg(windows)]
            candidates.push(parent.join("resources").join("runtime").join("cli").join("bin").join("dsh.cmd"));
            #[cfg(not(windows))]
            candidates.push(parent.join("resources").join("runtime").join("cli").join("bin").join("dsh"));
        }
    }
    #[cfg(windows)]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = local_app_data.trim();
        if !base.is_empty() {
            candidates.push(
                PathBuf::from(base)
                    .join("Programs")
                    .join("DeepSeek Harness")
                    .join("resources")
                    .join("runtime")
                    .join("cli")
                    .join("bin")
                    .join("dsh.cmd"),
            );
        }
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

fn file_sha16(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let digest = Sha256::digest(bytes);
    Some(format!("{digest:x}").chars().take(16).collect())
}

/// Read `provider`/`model` from the patch's `agent-default-model` entry and
/// the selected preset from `agent-preset-registry`. The patch is a YAML array
/// of `- id:` entries; this stays a line scanner so no YAML dependency is
/// pulled into the desktop backend.
fn read_profile_summary(patch: &Path) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(text) = std::fs::read_to_string(patch) else {
        return (None, None, None);
    };
    (
        yaml_entry_value(&text, "agent-default-model", "provider"),
        yaml_entry_value(&text, "agent-default-model", "model"),
        yaml_entry_value(&text, "agent-preset-registry", "selectedDefault"),
    )
}

fn yaml_entry_value(text: &str, entry_id: &str, key: &str) -> Option<String> {
    let mut in_entry = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("- id:") {
            in_entry = rest.trim() == entry_id;
            continue;
        }
        if !in_entry {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix(key) {
            if let Some(value) = rest.trim_start().strip_prefix(':') {
                let value = value.trim().trim_matches(['"', '\'']);
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

/// Default cap for `benchmark_artifact_read` when the caller sends none.
const DEFAULT_ARTIFACT_BYTES: usize = 65_536;
const MAX_ARTIFACT_BYTES: usize = 262_144;

pub fn benchmark_artifact_read(
    host: &impl Host,
    request: BenchmarkArtifactReadReq,
) -> Result<BenchmarkArtifactReadRes> {
    let run = host
        .db()
        .get_benchmark_run(&request.run_id)?
        .ok_or_else(|| Error::Validation(format!("benchmark run not found: {}", request.run_id)))?;
    // Artifact paths are built from request data, so run membership of the
    // task is the containment check that matters.
    let task = host
        .db()
        .list_benchmark_tasks(&run.id)?
        .into_iter()
        .find(|task| task.task_id == request.task_id)
        .ok_or_else(|| {
            Error::Validation(format!(
                "task {} is not part of run {}",
                request.task_id, run.id
            ))
        })?;
    let artifact = Path::new(&run.artifact_dir);
    if !safe_path_component(&task.task_id) {
        return Err(Error::Validation(format!(
            "unsafe task id: {}",
            task.task_id
        )));
    }
    let max_bytes = request
        .max_bytes
        .map(|bytes| (bytes as usize).min(MAX_ARTIFACT_BYTES).max(1))
        .unwrap_or(DEFAULT_ARTIFACT_BYTES);
    let file = match request.kind.as_str() {
        "transcript" => {
            if task.transcript_path.is_empty() {
                return Err(Error::Validation(format!(
                    "no transcript recorded for task {}",
                    task.task_id
                )));
            }
            PathBuf::from(&task.transcript_path)
        }
        "result" => artifact
            .join("tasks")
            .join(&task.task_id)
            .join("result.json"),
        "answer" => {
            let relative = request
                .path
                .as_deref()
                .filter(|path| safe_relative_path(path))
                .ok_or_else(|| {
                    Error::Validation(format!(
                        "answer reads need a workspace-relative file path, got {:?}",
                        request.path
                    ))
                })?;
            artifact
                .join("workspaces")
                .join(&task.task_id)
                .join(relative)
        }
        other => return Err(Error::Validation(format!("unknown artifact kind: {other}"))),
    };
    if !file.starts_with(artifact) {
        return Err(Error::Validation(format!(
            "artifact path escapes the run directory: {}",
            file.display()
        )));
    }
    let text = std::fs::read_to_string(&file)
        .map_err(|error| Error::Validation(format!("{}: {error}", file.display())))?;
    let truncated = text.len() > max_bytes;
    let text = if truncated {
        floor_char_boundary(&text, max_bytes).to_string()
    } else {
        text
    };
    Ok(BenchmarkArtifactReadRes { text, truncated })
}

pub fn benchmark_run_open_directory(
    host: &impl Host,
    request: BenchmarkRunOpenDirectoryReq,
) -> Result<()> {
    let run = host
        .db()
        .get_benchmark_run(&request.run_id)?
        .ok_or_else(|| Error::Validation(format!("benchmark run not found: {}", request.run_id)))?;
    let directory = std::fs::canonicalize(&run.artifact_dir)
        .map_err(|error| Error::Validation(format!("{} 不可用：{error}", run.artifact_dir)))?;
    open_directory(&directory)
}

fn safe_path_component(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('.')
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn safe_relative_path(path: &str) -> bool {
    !path.is_empty()
        && !Path::new(path).is_absolute()
        && path
            .split(['/', '\\'])
            .all(|segment| safe_path_component(segment))
}

fn floor_char_boundary(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Mirror a finished run's sessions into a DSH home. The target resolves from
/// the request, then the saved benchmark `sourceHome`, then `$DSH_HOME` /
/// `~/.dsh`. The host performs the actual copy (the Tauri host runs
/// `tools/bench/mirror.ts` with its own Node).
pub fn benchmark_export_session(
    host: &impl Host,
    request: BenchmarkExportSessionReq,
) -> Result<BenchmarkExportSessionRes> {
    let run = host
        .db()
        .get_benchmark_run(&request.run_id)?
        .ok_or_else(|| Error::Validation(format!("benchmark run not found: {}", request.run_id)))?;
    let settings = host.db().get_benchmark_settings()?;
    let requested = trim_optional(request.target_home).or_else(|| settings.source_home.clone());
    let target_home = match requested {
        Some(value) => {
            let path = PathBuf::from(&value);
            if !path.is_absolute() {
                return Err(Error::Validation(format!(
                    "targetHome must be an absolute path: {value}"
                )));
            }
            path
        }
        None => resolve_source_home(None),
    };
    let mirrored = host.export_benchmark_sessions(Path::new(&run.artifact_dir), &target_home)?;
    Ok(BenchmarkExportSessionRes {
        target_home: target_home.to_string_lossy().into_owned(),
        mirrored,
    })
}

/// Default and maximum page sizes for `benchmark_run_events`.
const DEFAULT_EVENT_LINES: usize = 200;
const MAX_EVENT_LINES: usize = 5_000;

/// One page of the run's archived `events.ndjson`, oldest first. The file is
/// the archive; this command exists so the UI can page past the 200-line tail
/// `benchmark_run_get` returns.
pub fn benchmark_run_events(
    host: &impl Host,
    request: BenchmarkRunEventsReq,
) -> Result<BenchmarkRunEventsRes> {
    let run = host
        .db()
        .get_benchmark_run(&request.run_id)?
        .ok_or_else(|| Error::Validation(format!("benchmark run not found: {}", request.run_id)))?;
    let events_path = Path::new(&run.artifact_dir).join("events.ndjson");
    let lines: Vec<String> = std::fs::read_to_string(&events_path)
        .map(|text| {
            text.lines()
                .filter(|line| !line.trim().is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let total = lines.len() as u32;
    let offset = (request.offset.unwrap_or(0) as usize).min(total as usize);
    let limit = (request.limit.unwrap_or(DEFAULT_EVENT_LINES as u32) as usize)
        .min(MAX_EVENT_LINES)
        .max(1);
    let end = offset.saturating_add(limit).min(lines.len());
    Ok(BenchmarkRunEventsRes {
        total,
        lines: lines[offset..end].to_vec(),
    })
}

/// Per-task aggregation across every finished run: pass rate, average elapsed
/// time, and average token usage. Running runs are excluded.
pub fn benchmark_performance(
    host: &impl Host,
    _request: BenchmarkPerformanceReq,
) -> Result<BenchmarkPerformance> {
    let runs: Vec<BenchmarkRun> = host
        .db()
        .list_benchmark_runs()?
        .into_iter()
        .filter(|run| run.status != "running")
        .collect();

    let mut per_task: BTreeMap<String, (u32, u32, f64, f64)> = BTreeMap::new();
    for run in &runs {
        for task in host.db().list_benchmark_tasks(&run.id)? {
            let entry = per_task.entry(task.task_id).or_insert((0, 0, 0.0, 0.0));
            entry.0 += 1;
            if task.ok {
                entry.1 += 1;
            }
            entry.2 += task.elapsed_ms as f64;
            entry.3 += task.total_tokens as f64;
        }
    }

    let tasks = per_task
        .into_iter()
        .map(|(task_id, (count, passed, elapsed_sum, token_sum))| {
            let count = count as f64;
            BenchmarkTaskPerformance {
                task_id,
                runs: count as u32,
                passed,
                pass_rate: passed as f64 / count,
                avg_elapsed_ms: elapsed_sum / count,
                avg_total_tokens: token_sum / count,
            }
        })
        .collect();

    Ok(BenchmarkPerformance {
        finished_runs: runs.len() as u32,
        tasks,
    })
}

/// Report the configured plugin source trees and what was found in them. This
/// is what the settings-page source directories are for: the plugin
/// diagnostics page consumes them.
pub fn plugin_diagnostics(
    host: &impl Host,
    _request: PluginDiagnosticsReq,
) -> Result<PluginDiagnostics> {
    let settings = host.db().get_settings()?;
    let plugins = [
        ("dsh-ops", settings.dsh_ops_source_dir.as_deref(), "lib/index.js"),
        (
            "dsh-live-compact",
            settings.dsh_live_compact_source_dir.as_deref(),
            "shell.js",
        ),
    ];
    let mut items = Vec::new();
    for (id, source_dir, entry_file) in plugins {
        let source_dir = source_dir.map(str::to_string);
        let configured = source_dir.is_some();
        let (directory_exists, has_package_json, version, entry_exists, has_cordis_patch) =
            match source_dir.as_deref() {
                Some(value) => {
                    let path = Path::new(value);
                    let pkg_path = path.join("package.json");
                    let has_pkg = pkg_path.is_file();
                    let version = has_pkg
                        .then(|| read_package_version(&pkg_path))
                        .flatten();
                    (
                        path.is_dir(),
                        has_pkg,
                        version,
                        path.join(entry_file).is_file(),
                        path.join("cordis.patch.yml").is_file(),
                    )
                }
                None => (false, false, None, false, false),
            };
        items.push(PluginStatus {
            id: id.to_string(),
            name: id.to_string(),
            source_dir,
            configured,
            directory_exists,
            has_package_json,
            version,
            entry_file: entry_file.to_string(),
            entry_exists,
            has_cordis_patch,
        });
    }
    Ok(PluginDiagnostics {
        plugins: items,
        env_warnings: collect_benchmark_env_warnings(),
    })
}

fn read_package_version(package_json: &Path) -> Option<String> {
    let text = std::fs::read_to_string(package_json).ok()?;
    let parsed: serde_json::Value = serde_json::from_str(&text).ok()?;
    parsed
        .get("version")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn collect_benchmark_env_warnings() -> Vec<String> {
    const WATCHED_VARS: &[&str] = &[
        "SPINE_THUNDER",
        "SPINE_THUNDER_MODEL",
        "SPINE_ENGINE",
        "SPINE_THRESHOLD_RATIO",
        "SPINE_HEADROOM_TOKENS",
        "SPINE_RETAIN_TOKENS",
    ];
    let mut warnings = Vec::new();
    for key in WATCHED_VARS {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                warnings.push(format!("{key}={trimmed}"));
            }
        }
    }
    warnings
}

pub fn test_preset_list(host: &impl Host, _request: TestPresetListReq) -> Result<Vec<TestPreset>> {
    Ok(host.db().list_test_presets()?)
}

pub fn test_preset_upsert(host: &impl Host, request: TestPresetUpsertReq) -> Result<TestPreset> {
    let input = validate_test_preset(request.preset)?;
    let source = UpdateSource::Window {
        label: host.client_id().to_string(),
    };
    Ok(host.db().upsert_test_preset(input, &source)?)
}

pub fn test_preset_delete(host: &impl Host, request: TestPresetDeleteReq) -> Result<()> {
    let source = UpdateSource::Window {
        label: host.client_id().to_string(),
    };
    Ok(host.db().delete_test_preset(&request.id, &source)?)
}

pub fn system_status(_host: &impl Host, _request: SystemStatusReq) -> Result<SystemStatus> {
    let mut node_check = probe("node", "Node.js", "node", &["--version"]);
    if node_check.state == CheckState::Ok {
        let ok = node_check
            .version
            .as_deref()
            .is_some_and(supports_native_ts);
        if !ok {
            node_check.state = CheckState::Unknown;
            node_check.detail = Some("需要 Node.js 22.6+（推荐 24）".to_string());
        }
    }

    let mut checks = vec![
        node_check,
        probe("npm", "npm", "npm", &["--version"]),
        probe("pnpm", "pnpm", "pnpm", &["--version"]),
        probe("git", "Git", "git", &["--version"]),
        probe("dsh", "dsh", "dsh", &["--version"]),
        probe("cargo", "Cargo", "cargo", &["--version"]),
    ];

    #[cfg(windows)]
    {
        checks.push(probe(
            "powershell",
            "PowerShell 5",
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "$PSVersionTable.PSVersion.ToString()",
            ],
        ));
    }
    checks.push(probe("pwsh", "PowerShell 7", "pwsh", &["--version"]));
    checks.push(probe("bash", "Bash", "bash", &["--version"]));

    Ok(SystemStatus {
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        os_version: os_version(),
        checks,
    })
}

fn supports_native_ts(version: &str) -> bool {
    let mut parts = version.trim().trim_start_matches('v').split('.');
    let Some(major) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    let Some(minor) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    major >= 23 || (major == 22 && minor >= 6)
}

enum ProbeOutcome {
    Installed(std::process::Output),
    Missing,
    Unknown(String),
}

fn probe(id: &str, name: &str, program: &str, args: &[&str]) -> SystemCheck {
    let base = SystemCheck {
        id: id.to_string(),
        name: name.to_string(),
        state: CheckState::Unknown,
        version: None,
        detail: None,
    };

    match run_probe(program, args) {
        ProbeOutcome::Installed(output) => SystemCheck {
            state: CheckState::Ok,
            version: first_line(&output.stdout).or_else(|| first_line(&output.stderr)),
            detail: if output.status.success() {
                None
            } else {
                Some(match output.status.code() {
                    Some(code) => format!("退出码：{code}"),
                    None => "进程被终止".to_string(),
                })
            },
            ..base
        },
        ProbeOutcome::Missing => SystemCheck {
            state: CheckState::Missing,
            detail: Some("未在 PATH 中找到".to_string()),
            ..base
        },
        ProbeOutcome::Unknown(error) => SystemCheck {
            state: CheckState::Unknown,
            detail: Some(error),
            ..base
        },
    }
}

fn first_line(bytes: &[u8]) -> Option<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned)
}

#[cfg(windows)]
fn run_probe(program: &str, args: &[&str]) -> ProbeOutcome {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut locate = std::process::Command::new("where");
    locate.arg(program).creation_flags(CREATE_NO_WINDOW);

    match locate.output() {
        Ok(output) if output.status.success() => {}
        Ok(_) => return ProbeOutcome::Missing,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return ProbeOutcome::Missing;
        }
        Err(error) => return ProbeOutcome::Unknown(error.to_string()),
    }

    let mut command = std::process::Command::new("cmd");
    command
        .arg("/C")
        .arg(program)
        .args(args)
        .creation_flags(CREATE_NO_WINDOW);

    match command.output() {
        Ok(output) => ProbeOutcome::Installed(output),
        Err(error) => ProbeOutcome::Unknown(error.to_string()),
    }
}

#[cfg(not(windows))]
fn run_probe(program: &str, args: &[&str]) -> ProbeOutcome {
    match std::process::Command::new(program).args(args).output() {
        Ok(output) => ProbeOutcome::Installed(output),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => ProbeOutcome::Missing,
        Err(error) => ProbeOutcome::Unknown(error.to_string()),
    }
}

#[cfg(windows)]
fn os_version() -> Option<String> {
    use std::os::windows::process::CommandExt;

    let mut command = std::process::Command::new("cmd");
    command.arg("/C").arg("ver").creation_flags(0x0800_0000);

    let output = command.output().ok()?;
    parse_windows_version(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(windows)]
fn parse_windows_version(text: &str) -> Option<String> {
    let start = text.find("10.0.")?;
    let build = text[start..]
        .split('.')
        .nth(2)?
        .split(|character: char| !character.is_ascii_digit())
        .next()?
        .parse::<u32>()
        .ok()?;

    if build >= 22_000 {
        Some("Windows 11".to_string())
    } else {
        Some("Windows 10".to_string())
    }
}

#[cfg(not(windows))]
fn os_version() -> Option<String> {
    None
}

fn validate_test_preset(input: TestPresetInput) -> Result<TestPresetInput> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(Error::Validation("预设名称不能为空".to_string()));
    }
    if name.chars().count() > 100 {
        return Err(Error::Validation(
            "预设名称必须不超过 100 个字符".to_string(),
        ));
    }

    let agent_mode = input.agent_mode.trim().to_ascii_lowercase();
    if !matches!(agent_mode.as_str(), "standard" | "ptc" | "ops-ptc") {
        return Err(Error::Validation(format!(
            "不支持的 Agent 预设：{agent_mode}"
        )));
    }

    let permission = input.permission.trim().to_ascii_lowercase();
    if !matches!(permission.as_str(), "workspace" | "full") {
        return Err(Error::Validation(format!("不支持的权限模式：{permission}")));
    }

    let terminal_version = input.terminal_version.trim().to_ascii_lowercase();
    if !matches!(
        terminal_version.as_str(),
        "powershell5" | "powershell7" | "niubash"
    ) {
        return Err(Error::Validation(format!(
            "不支持的终端版本：{terminal_version}"
        )));
    }

    let run_mode = input.run_mode.trim().to_ascii_lowercase();
    if !matches!(run_mode.as_str(), "headless" | "web" | "desktop") {
        return Err(Error::Validation(format!(
            "不支持的 DeepSeek Harness 运行模式：{run_mode}"
        )));
    }

    let mut plugins: Vec<String> = Vec::new();
    for plugin in input.plugins {
        let plugin = plugin.trim().to_ascii_lowercase();
        if !matches!(plugin.as_str(), "dsh-ops" | "dsh-live-compact") {
            return Err(Error::Validation(format!("不支持的插件：{plugin}")));
        }
        if !plugins.contains(&plugin) {
            plugins.push(plugin);
        }
    }

    Ok(TestPresetInput {
        id: input.id,
        name,
        agent_mode,
        permission,
        terminal_version,
        plugins,
        run_mode,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn detects_windows_version() {
        let version = os_version().expect("windows version");
        println!("detected {version}");
        assert!(matches!(version.as_str(), "Windows 10" | "Windows 11"));
    }

    #[cfg(windows)]
    #[test]
    fn parses_windows_version_samples() {
        assert_eq!(
            parse_windows_version("Microsoft Windows [Version 10.0.26100.9711]"),
            Some("Windows 11".to_string())
        );
        assert_eq!(
            parse_windows_version("Microsoft Windows [Version 10.0.19045.5737]"),
            Some("Windows 10".to_string())
        );
    }

    #[test]
    fn detects_installed_and_missing_commands() {
        let installed = probe("cargo", "Cargo", "cargo", &["--version"]);
        assert_eq!(installed.state, CheckState::Ok);
        assert!(installed.version.is_some());

        let missing = probe(
            "missing",
            "Missing",
            "dsh-command-that-does-not-exist",
            &["--version"],
        );
        assert_eq!(missing.state, CheckState::Missing);
    }

    struct FakeHost {
        db: QueryManager,
        root: PathBuf,
        deleted: std::sync::Mutex<Vec<PathBuf>>,
        exported: std::sync::Mutex<Vec<(PathBuf, PathBuf)>>,
    }

    impl FakeHost {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir()
                .join(format!("dsh-commands-test-{tag}-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&root).expect("test root");
            let (events_tx, _events_rx) = std::sync::mpsc::channel::<app_core::ModelPayload>();
            let db = QueryManager::new(root.clone(), events_tx);
            Self {
                db,
                root,
                deleted: std::sync::Mutex::new(Vec::new()),
                exported: std::sync::Mutex::new(Vec::new()),
            }
        }
    }

    impl Host for FakeHost {
        fn db(&self) -> &QueryManager {
            &self.db
        }
        fn client_id(&self) -> &str {
            "test"
        }
        fn app_version(&self) -> String {
            "0.0-test".to_string()
        }
        fn config_root(&self) -> &Path {
            &self.root
        }
        fn benchmark_root(&self) -> PathBuf {
            self.root.clone()
        }
        fn benchmark_repo_root(&self) -> Option<PathBuf> {
            Some(self.root.clone())
        }
        fn delete_benchmark_artifacts(&self, _root: &Path, dir: &Path) -> Result<()> {
            self.deleted
                .lock()
                .expect("deleted lock")
                .push(dir.to_path_buf());
            Ok(())
        }
        fn export_benchmark_sessions(
            &self,
            artifact_dir: &Path,
            target_home: &Path,
        ) -> Result<Vec<BenchmarkMirroredSession>> {
            self.exported
                .lock()
                .expect("exported lock")
                .push((artifact_dir.to_path_buf(), target_home.to_path_buf()));
            Ok(vec![BenchmarkMirroredSession {
                task_id: "csv-sum".to_string(),
                session_id: "session-1".to_string(),
                slug: "slug".to_string(),
                workspace: artifact_dir.join("workspaces").join("csv-sum").to_string_lossy().into_owned(),
                workspace_id: "workspace-1".to_string(),
                title: "bench-csv-sum".to_string(),
                new_workspace: true,
                session_copied: true,
                cache_copied: false,
            }])
        }
    }

    #[test]
    fn delete_run_routes_the_artifact_directory_to_the_host_hook() {
        let host = FakeHost::new("delete-route");
        let artifact = host.root.join("run-1");
        std::fs::create_dir_all(&artifact).expect("artifact dir");
        host.db
            .create_benchmark_run(
                "run-1",
                &host.root,
                &artifact,
                None,
                None,
                &["csv-sum".to_string()],
            )
            .expect("create run");

        benchmark_run_delete(
            &host,
            BenchmarkRunDeleteReq {
                run_id: "run-1".to_string(),
            },
        )
        .expect("delete");

        assert_eq!(host.deleted.lock().expect("lock").as_slice(), [artifact]);
        assert!(host.db.get_benchmark_run("run-1").expect("query").is_none());
    }

    #[test]
    fn artifact_read_serves_whitelisted_kinds_and_flags_truncation() {
        let host = FakeHost::new("artifact-read");
        let artifact = host.root.join("run-2");
        let task_dir = artifact.join("tasks").join("t1");
        let workspace = artifact.join("workspaces").join("t1");
        std::fs::create_dir_all(&task_dir).expect("task dir");
        std::fs::create_dir_all(&workspace).expect("workspace dir");
        std::fs::write(
            task_dir.join("transcript.json"),
            "{\"taskId\":\"t1\",\"entries\":[]}",
        )
        .expect("transcript");
        std::fs::write(
            task_dir.join("result.json"),
            "{\"taskId\":\"t1\",\"ok\":true,\"verify\":{\"passed\":true,\"checks\":[]}}",
        )
        .expect("result");
        std::fs::write(workspace.join("answer.txt"), "answer line\n").expect("answer");
        std::fs::write(
            artifact.join("summary.json"),
            format!(
                "{{\"ok\":true,\"passed\":1,\"failed\":0,\"tasks\":[{{\"taskId\":\"t1\",\"title\":\"T 1\",\"transcriptPath\":\"{}\"}}]}}",
                task_dir.join("transcript.json").display().to_string().replace('\\', "\\\\")
            ),
        )
        .expect("summary");
        host.db
            .create_benchmark_run(
                "run-2",
                &host.root,
                &artifact,
                None,
                None,
                &["t1".to_string()],
            )
            .expect("create run");
        host.db
            .finish_benchmark_run("run-2", &artifact)
            .expect("import summary");
        let read = |run_id: &str,
                    task_id: &str,
                    kind: &str,
                    path: Option<String>,
                    max_bytes: Option<u32>| {
            benchmark_artifact_read(
                &host,
                BenchmarkArtifactReadReq {
                    run_id: run_id.to_string(),
                    task_id: task_id.to_string(),
                    kind: kind.to_string(),
                    path,
                    max_bytes,
                },
            )
        };

        let answer = read(
            "run-2",
            "t1",
            "answer",
            Some("answer.txt".to_string()),
            None,
        )
        .expect("read answer");
        assert_eq!(answer.text, "answer line\n");
        assert!(!answer.truncated);

        let transcript = read("run-2", "t1", "transcript", None, None).expect("read transcript");
        assert!(transcript.text.contains("entries"));

        let capped = read("run-2", "t1", "result", None, Some(8)).expect("read with cap");
        assert!(capped.truncated);
        assert!(
            capped.text.len() <= 8,
            "the cap is honoured: {}",
            capped.text.len()
        );

        assert!(
            read(
                "run-2",
                "t1",
                "answer",
                Some("../answer.txt".to_string()),
                None
            )
            .is_err(),
            "a path escaping the workspace must be refused"
        );
        assert!(
            read("run-2", "t1", "session", None, None).is_err(),
            "only whitelisted kinds are readable"
        );
        let stranger = host
            .db
            .create_benchmark_run(
                "run-3",
                &host.root,
                &host.root.join("run-3"),
                None,
                None,
                &["t1".to_string()],
            )
            .expect("second run");
        assert!(
            read(
                &stranger.id,
                "t1",
                "answer",
                Some("answer.txt".to_string()),
                None
            )
            .is_err(),
            "a task must belong to the run being read"
        );
    }

    #[test]
    fn task_catalog_reads_task_files_with_defaults() {
        let host = FakeHost::new("catalog");
        let tasks = host.root.join("bench").join("tasks");
        std::fs::create_dir_all(&tasks).expect("tasks dir");
        std::fs::write(
            tasks.join("csv-sum.task.json"),
            r#"{
              "id": "csv-sum",
              "title": "CSV sum",
              "prompt": "sum it",
              "fixture": {"generator": "largeCsv", "params": {}},
              "verify": [{"type": "fileEquals", "path": "answer.txt"}],
              "repeat": 2,
              "timeoutMs": 120000
            }"#,
        )
        .expect("task file");
        std::fs::write(
            tasks.join("config-hunt.task.json"),
            r#"{
              "id": "config-hunt",
              "title": "Config",
              "prompt": "find it",
              "fixture": {"generator": "configHunt", "params": {}},
              "verify": [{"type": "fileContains", "path": "answer.txt"}]
            }"#,
        )
        .expect("task file");

        let items = benchmark_task_catalog(&host, BenchmarkTaskCatalogReq {}).expect("catalog");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "config-hunt");
        assert_eq!(items[0].checks, vec!["fileContains".to_string()]);
        assert_eq!(items[0].repeat, 1);
        assert_eq!(items[0].timeout_ms, 900_000);
        assert_eq!(items[1].id, "csv-sum");
        assert_eq!(items[1].checks, vec!["fileEquals".to_string()]);
        assert_eq!(items[1].repeat, 2);
        assert_eq!(items[1].timeout_ms, 120_000);
    }

    #[test]
    fn profile_inspect_reads_credentials_and_model_config() {
        let host = FakeHost::new("profile");
        let profile = host.root.join("profiles").join("desktop");
        std::fs::create_dir_all(&profile).expect("profile dir");
        std::fs::write(host.root.join(".credentials.yaml"), "apiKey: secret\n")
            .expect("credentials");
        std::fs::write(profile.join("cordis.yml"), "[]\n").expect("cordis");
        std::fs::write(
            profile.join("cordis.patch.yml"),
            "- id: agent-default-model\n  name: \"@x\"\n  config:\n    provider: douyin\n    model: deepseek-v4-1-flash\n- id: agent-preset-registry\n  config:\n    selectedDefault: ptc\n",
        )
        .expect("patch");

        let inspected = benchmark_profile_inspect(
            &host,
            BenchmarkProfileInspectReq {
                source_home: Some(host.root.to_string_lossy().into_owned()),
            },
        )
        .expect("inspect");
        assert!(inspected.exists);
        assert!(inspected.has_credentials);
        assert!(inspected.has_cordis);
        assert!(inspected.has_patch);
        assert_eq!(inspected.provider.as_deref(), Some("douyin"));
        assert_eq!(inspected.model.as_deref(), Some("deepseek-v4-1-flash"));
        assert_eq!(inspected.preset.as_deref(), Some("ptc"));
        assert!(inspected.profile_patch_sha256.is_some());
    }

    #[test]
    fn settings_round_trip_and_reject_relative_paths() {
        let host = FakeHost::new("settings");
        let settings = BenchmarkSettings {
            source_home: Some(host.root.join("home").to_string_lossy().into_owned()),
            dsh_exe: None,
            runner_path: None,
            artifact_root: Some(host.root.join("artifacts").to_string_lossy().into_owned()),
            default_preset: Some("OPS (PTC)".to_string()),
            default_timeout_ms: Some(300_000),
            retain_runs: 4,
        };
        let saved = benchmark_settings_set(
            &host,
            BenchmarkSettingsSetReq {
                settings: settings.clone(),
            },
        )
        .expect("save");
        assert_eq!(saved, settings);
        assert_eq!(
            benchmark_settings_get(&host, BenchmarkSettingsGetReq {}).expect("get"),
            settings
        );

        let relative = BenchmarkSettings {
            source_home: Some("relative/.dsh".to_string()),
            ..settings
        };
        assert!(
            benchmark_settings_set(&host, BenchmarkSettingsSetReq { settings: relative },).is_err(),
            "relative paths must be rejected"
        );
    }

    #[test]
    fn run_list_filters_by_status_and_limit() {
        let host = FakeHost::new("list-filter");
        for (index, id) in ["run-a", "run-b", "run-c"].into_iter().enumerate() {
            let dir = host.root.join(id);
            std::fs::create_dir_all(&dir).expect("run dir");
            host.db
                .create_benchmark_run(id, &host.root, &dir, None, None, &["csv-sum".to_string()])
                .expect("create");
            if index < 2 {
                host.db
                    .mark_benchmark_cancelled(id, "test")
                    .expect("cancel");
            }
        }

        let cancelled = benchmark_run_list(
            &host,
            BenchmarkRunListReq {
                status: Some("cancelled".to_string()),
                limit: None,
                offset: None,
            },
        )
        .expect("list");
        assert_eq!(cancelled.len(), 2);

        let limited = benchmark_run_list(
            &host,
            BenchmarkRunListReq {
                status: Some("cancelled".to_string()),
                limit: Some(1),
                offset: Some(1),
            },
        )
        .expect("list");
        assert_eq!(limited.len(), 1);

        assert!(
            benchmark_run_list(
                &host,
                BenchmarkRunListReq {
                    status: Some("bogus".to_string()),
                    limit: None,
                    offset: None,
                },
            )
            .is_err()
        );
    }

    #[test]
    fn prune_keeps_the_newest_finished_runs_and_skips_running() {
        let host = FakeHost::new("prune");
        for id in ["run-1", "run-2", "run-3"] {
            let dir = host.root.join(id);
            std::fs::create_dir_all(&dir).expect("run dir");
            host.db
                .create_benchmark_run(id, &host.root, &dir, None, None, &["csv-sum".to_string()])
                .expect("create");
            host.db
                .mark_benchmark_cancelled(id, "test")
                .expect("cancel");
        }
        let running = host.root.join("run-live");
        std::fs::create_dir_all(&running).expect("run dir");
        host.db
            .create_benchmark_run(
                "run-live",
                &host.root,
                &running,
                None,
                None,
                &["csv-sum".to_string()],
            )
            .expect("create");

        let victims = benchmark_runs_to_prune(&host.db, 1).expect("prune list");
        assert_eq!(victims.len(), 2);
        assert!(victims.iter().all(|run| run.status == "cancelled"));
        assert!(
            benchmark_runs_to_prune(&host.db, 0)
                .expect("disabled")
                .is_empty()
        );
    }

    #[test]
    fn directory_opener_matches_the_platform() {
        let (program, args) = open_dir_command(Path::new("C:/tmp/dsh-benchmark"));
        #[cfg(target_os = "windows")]
        assert_eq!(program, "explorer");
        #[cfg(target_os = "macos")]
        assert_eq!(program, "open");
        #[cfg(all(unix, not(target_os = "macos")))]
        assert_eq!(program, "xdg-open");
        assert_eq!(args, vec!["C:/tmp/dsh-benchmark".to_string()]);
    }

    #[test]
    fn export_session_resolves_the_target_home_and_reports_host_result() {
        let host = FakeHost::new("export");
        let artifact = host.root.join("run-export");
        std::fs::create_dir_all(&artifact).expect("artifact dir");
        host.db
            .create_benchmark_run(
                "run-export",
                &host.root,
                &artifact,
                None,
                None,
                &["csv-sum".to_string()],
            )
            .expect("create run");

        assert!(
            benchmark_export_session(
                &host,
                BenchmarkExportSessionReq {
                    run_id: "missing".to_string(),
                    target_home: None,
                },
            )
            .is_err(),
            "an unknown run must be rejected"
        );
        assert!(
            benchmark_export_session(
                &host,
                BenchmarkExportSessionReq {
                    run_id: "run-export".to_string(),
                    target_home: Some("relative/.dsh".to_string()),
                },
            )
            .is_err(),
            "a relative target home must be rejected"
        );

        let saved_home = host.root.join("saved-home");
        host.db
            .set_benchmark_settings(BenchmarkSettings {
                source_home: Some(saved_home.to_string_lossy().into_owned()),
                ..BenchmarkSettings::default()
            })
            .expect("settings");

        let result = benchmark_export_session(
            &host,
            BenchmarkExportSessionReq {
                run_id: "run-export".to_string(),
                target_home: None,
            },
        )
        .expect("export");
        assert_eq!(
            result.target_home,
            saved_home.to_string_lossy().to_string()
        );
        assert_eq!(result.mirrored.len(), 1);
        assert_eq!(result.mirrored[0].task_id, "csv-sum");

        let exported = host.exported.lock().expect("lock");
        assert_eq!(exported.len(), 1);
        assert_eq!(exported[0].0, artifact);
        assert_eq!(exported[0].1, saved_home);
    }

    #[test]
    fn run_events_pages_the_archived_events_file() {
        let host = FakeHost::new("events");
        let artifact = host.root.join("run-events");
        std::fs::create_dir_all(&artifact).expect("artifact dir");
        let mut lines = String::new();
        for index in 0..250 {
            lines.push_str(&format!("{{\"seq\":{},\"kind\":\"tick\"}}\n", index));
        }
        std::fs::write(artifact.join("events.ndjson"), lines).expect("events");
        host.db
            .create_benchmark_run(
                "run-events",
                &host.root,
                &artifact,
                None,
                None,
                &["csv-sum".to_string()],
            )
            .expect("create run");

        let first = benchmark_run_events(
            &host,
            BenchmarkRunEventsReq {
                run_id: "run-events".to_string(),
                offset: None,
                limit: None,
            },
        )
        .expect("page");
        assert_eq!(first.total, 250);
        assert_eq!(first.lines.len(), 200);

        let tail = benchmark_run_events(
            &host,
            BenchmarkRunEventsReq {
                run_id: "run-events".to_string(),
                offset: Some(200),
                limit: Some(100),
            },
        )
        .expect("page");
        assert_eq!(tail.lines.len(), 50);
        assert!(tail.lines[0].contains("\"seq\":200"));

        let capped = benchmark_run_events(
            &host,
            BenchmarkRunEventsReq {
                run_id: "run-events".to_string(),
                offset: Some(0),
                limit: Some(10_000),
            },
        )
        .expect("page");
        assert_eq!(capped.lines.len(), 250);
    }

    #[test]
    fn performance_aggregates_finished_runs_only() {
        let host = FakeHost::new("perf");
        for (run_id, ok, elapsed_ms, total_tokens) in [
            ("run-a", true, 1_000i32, 500i32),
            ("run-b", false, 3_000, 1_500),
        ] {
            let dir = host.root.join(run_id);
            std::fs::create_dir_all(&dir).expect("run dir");
            host.db
                .create_benchmark_run(
                    run_id,
                    &host.root,
                    &dir,
                    None,
                    None,
                    &["csv-sum".to_string()],
                )
                .expect("create run");
            std::fs::write(
                dir.join("summary.json"),
                format!(
                    "{{\"ok\":{ok},\"passed\":{},\"failed\":{},\"tasks\":[{{\"taskId\":\"csv-sum\",\"title\":\"T\",\"elapsedMs\":{elapsed_ms},\"completed\":true,\"ok\":{ok},\"session\":{{\"totalTokens\":{total_tokens}}},\"verify\":{{\"passed\":{ok},\"checks\":[]}}}}]}}",
                    if ok { 1 } else { 0 },
                    if ok { 0 } else { 1 },
                ),
            )
            .expect("summary");
            host.db
                .finish_benchmark_run(run_id, &dir)
                .expect("finish");
        }

        let performance = benchmark_performance(&host, BenchmarkPerformanceReq {}).expect("perf");
        assert_eq!(performance.finished_runs, 2);
        assert_eq!(performance.tasks.len(), 1);
        let task = &performance.tasks[0];
        assert_eq!(task.task_id, "csv-sum");
        assert_eq!(task.runs, 2);
        assert_eq!(task.passed, 1);
        assert!((task.pass_rate - 0.5).abs() < 1e-9);
        assert!((task.avg_elapsed_ms - 2_000.0).abs() < 1e-9);
        assert!((task.avg_total_tokens - 1_000.0).abs() < 1e-9);
    }

    #[test]
    fn plugin_diagnostics_reports_source_directory_state() {
        let host = FakeHost::new("plugins");
        let source = host.root.join("dsh-ops-src");
        std::fs::create_dir_all(source.join("lib")).expect("source dir");
        std::fs::write(source.join("package.json"), r#"{"version":"0.5.7"}"#).expect("manifest");
        std::fs::write(source.join("lib").join("index.js"), "export {};").expect("entry");
        std::fs::write(source.join("cordis.patch.yml"), "- id: dsh-ops\n").expect("patch");
        host.db
            .set_settings(
                Settings {
                    theme: "dark".to_string(),
                    dsh_ops_source_dir: Some(source.to_string_lossy().into_owned()),
                    dsh_live_compact_source_dir: None,
                },
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("settings");

        let diagnostics = plugin_diagnostics(&host, PluginDiagnosticsReq {}).expect("diagnostics");
        assert_eq!(diagnostics.plugins.len(), 2);

        let ops = &diagnostics.plugins[0];
        assert_eq!(ops.id, "dsh-ops");
        assert!(ops.configured);
        assert!(ops.directory_exists);
        assert!(ops.has_package_json);
        assert_eq!(ops.version.as_deref(), Some("0.5.7"));
        assert_eq!(ops.entry_file, "lib/index.js");
        assert!(ops.entry_exists);
        assert!(ops.has_cordis_patch);

        let compact = &diagnostics.plugins[1];
        assert_eq!(compact.id, "dsh-live-compact");
        assert!(!compact.configured);
        assert!(!compact.directory_exists);
        assert!(!compact.has_package_json);
        assert_eq!(compact.version, None);
        assert_eq!(compact.entry_file, "shell.js");
        assert!(!compact.entry_exists);
        assert!(!compact.has_cordis_patch);
    }

    #[test]
    fn profile_inspect_detects_enabled_plugins_ignoring_comments() {
        let host = FakeHost::new("profile");
        let home = host.root.join("dsh-home");
        let profile_dir = home.join("profiles").join("desktop");
        std::fs::create_dir_all(&profile_dir).expect("profile dir");
        std::fs::write(
            profile_dir.join("cordis.yml"),
            "# name: dsh-live-compact\nplugins:\n  - name: dsh-ops\n",
        )
        .expect("cordis");

        let inspected = benchmark_profile_inspect(
            &host,
            BenchmarkProfileInspectReq {
                source_home: Some(home.to_string_lossy().into_owned()),
            },
        )
        .expect("inspect");
        assert_eq!(inspected.enabled_plugins, vec!["dsh-ops".to_string()]);
    }
}