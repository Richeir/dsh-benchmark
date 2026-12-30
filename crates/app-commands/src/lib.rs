use app_core::{
    BenchmarkRun, BenchmarkRunMeta, BenchmarkSettings, QueryManager, Settings, UpdateSource,
    new_benchmark_run_id,
};
use app_rpc_schema::{
    AppMetadata, AppMetadataReq, BenchmarkArtifactReadReq, BenchmarkArtifactReadRes,
    BenchmarkDatasetCatalogItem, BenchmarkDatasetCatalogReq, BenchmarkDatasetCatalogRes,
    BenchmarkExportSessionReq, BenchmarkExportSessionRes, BenchmarkMirroredSession,
    BenchmarkPerformance, BenchmarkPerformanceReq, BenchmarkProfileInspect,
    BenchmarkProfileInspectReq, BenchmarkRunCancelReq, BenchmarkRunDeleteReq, BenchmarkRunDetail,
    BenchmarkRunEventsReq, BenchmarkRunEventsRes, BenchmarkRunGetReq, BenchmarkRunListReq,
    BenchmarkRunOpenDirectoryReq, BenchmarkRunStartReq, BenchmarkRunStartRes,
    BenchmarkSettingsGetReq, BenchmarkSettingsSetReq, BenchmarkTaskCancelReq,
    BenchmarkTaskCatalogItem, BenchmarkTaskCatalogReq, BenchmarkTaskPerformance,
    BenchmarkTaskRerunReq, CheckState, DatabaseInfo, DatabaseInfoReq,
    OpenDatabaseDirectoryReq, PluginBuildInstallReq, PluginBuildInstallRes, PluginDiagnostics,
    PluginDiagnosticsReq, PluginStatus, ProfilePluginStatus, SettingsGetReq,
    SettingsSetReq, SwebenchDiagnostics, SwebenchDiagnosticsReq, SwebenchQuickSetupReq,
    SwebenchQuickSetupRes, SystemCheck, SystemStatus, SystemStatusReq, TestPreset,
    TestPresetDeleteReq, TestPresetInput, TestPresetListReq, TestPresetUpsertReq,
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
    /// Explicit plugin allowlist for the isolated run home:
    /// `Some([])` disables all non-core plugins, `Some(list)` keeps only those,
    /// `None` preserves the source profile's plugins verbatim.
    pub plugins: Option<Vec<String>>,
    pub source_home: Option<String>,
    pub timeout_ms: Option<u32>,
    pub minimize: bool,
    pub concurrency: u32,
    pub retries: u32,
    pub rerun: bool,
    pub artifact_dir: PathBuf,
    /// Overrides the host's default `tools/bench/run.ts`.
    pub runner_path: Option<PathBuf>,
    /// Passed to the runner as `--exe`; absent lets the launcher resolve the
    /// installed desktop app like a normal CLI run.
    pub dsh_exe: Option<PathBuf>,
    /// Benchmark suite: `None` / `"builtin"` or `"swebench"`.
    pub suite: Option<String>,
    /// Local SWE-bench JSON/JSONL dataset file path.
    pub dataset_path: Option<PathBuf>,
    /// Official SWE-bench harness dataset name/path.
    pub swebench_dataset: Option<String>,
    /// Optional Python executable with the `swebench` package installed.
    pub swebench_python: Option<PathBuf>,
    /// Skip official SWE-bench grading and record patch/metrics only.
    pub no_grade: bool,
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
            "mcp".to_string(),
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
    if settings.mcp_port != 0 && settings.mcp_port < 1024 {
        return Err(Error::Validation(
            "MCP 端口必须为 0（随机端口）或 1024–65535".to_string(),
        ));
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

    let app_settings = host.db().get_settings()?;
    let settings = host.db().get_benchmark_settings()?;
    let source_home = trim_optional(request.source_home).or_else(|| settings.source_home.clone());
    let requested_preset = trim_optional(request.preset).or_else(|| settings.default_preset.clone());
    let presets = host.db().list_test_presets()?;
    let (launch_preset, run_preset_record, launch_plugins) =
        resolve_launch_preset(&presets, requested_preset.as_deref());
    let timeout_ms = request.timeout_ms.or(settings.default_timeout_ms);
    let concurrency = request.concurrency.unwrap_or(1);
    if !(1..=3).contains(&concurrency) {
        return Err(Error::Validation(
            "并行任务数必须在 1 到 3 之间".to_string(),
        ));
    }
    let retries = request.retries.unwrap_or(1);
    if !(0..=3).contains(&retries) {
        return Err(Error::Validation(
            "失败重试次数必须在 0 到 3 之间".to_string(),
        ));
    }
    let artifact_root = settings
        .artifact_root
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| host.benchmark_root());
    let source_home_path = resolve_source_home(source_home.as_deref());
    let source_home_record = source_home_path.to_string_lossy().into_owned();
    let run_id = new_benchmark_run_id();
    let artifact_dir = artifact_root.join(&run_id);
    let dsh_exe = settings
        .dsh_exe
        .as_deref()
        .map(PathBuf::from)
        .or_else(|| detect_desktop_exe_path(app_settings.dsh_install_dir.as_deref()));
    let suite = trim_optional(request.suite);
    match suite.as_deref() {
        None | Some("builtin") | Some("swebench") => {}
        Some("terminal-bench") => {
            return Err(Error::Validation(
                "Terminal-Bench 暂未接入桌面端运行，请先使用命令行 tools/experiments/cli.ts".to_string(),
            ));
        }
        Some(other) => {
            return Err(Error::Validation(format!(
                "不支持的测试套件：{other}"
            )));
        }
    }
    let is_swebench = suite.as_deref() == Some("swebench");
    let dataset_path = trim_optional(request.dataset_path);
    if is_swebench {
        let Some(ref path_str) = dataset_path else {
            return Err(Error::Validation("SWE-bench 需要指定题库文件路径".to_string()));
        };
        if !Path::new(path_str).is_file() {
            return Err(Error::Validation(format!(
                "找不到 SWE-bench 题库文件：{path_str}"
            )));
        }
    }
    let swebench_dataset = if is_swebench {
        trim_optional(request.swebench_dataset)
    } else {
        None
    };
    let swebench_python = if is_swebench {
        trim_optional(request.swebench_python)
    } else {
        None
    };
    let no_grade = if is_swebench {
        request.no_grade.unwrap_or(false)
    } else {
        false
    };
    let launch = BenchmarkRequest {
        task_ids: tasks.clone(),
        preset: launch_preset,
        plugins: launch_plugins,
        source_home: Some(source_home_record.clone()),
        timeout_ms,
        minimize: request.minimize.unwrap_or(true),
        concurrency,
        retries,
        rerun: false,
        artifact_dir: artifact_dir.clone(),
        runner_path: settings.runner_path.as_deref().map(PathBuf::from),
        dsh_exe,
        suite: suite.clone(),
        dataset_path: dataset_path.as_deref().map(PathBuf::from),
        swebench_dataset: swebench_dataset.clone(),
        swebench_python: swebench_python.as_deref().map(PathBuf::from),
        no_grade,
    };

    // Preflight before the DB row exists: a bad Node/runner/credentials setup
    // should fail loudly without leaving a phantom run in the history.
    host.check_benchmark(&launch, &source_home_path)?;
    host.db().create_benchmark_run_with_meta(
        &run_id,
        &artifact_root,
        &artifact_dir,
        Some(&source_home_record),
        run_preset_record.as_deref(),
        &tasks,
        BenchmarkRunMeta {
            suite,
            dataset_path,
            swebench_dataset,
            swebench_python,
            no_grade,
        },
    )?;

    if let Err(error) = host.start_benchmark(&run_id, &launch) {
        let _ = host.db().fail_benchmark_run(&run_id, &error.to_string());
        return Err(error);
    }
    Ok(BenchmarkRunStartRes { run_id })
}

fn resolve_launch_preset(
    presets: &[app_core::TestPreset],
    requested: Option<&str>,
) -> (Option<String>, Option<String>, Option<Vec<String>>) {
    match requested {
        Some(name) => {
            if let Some(found) = presets.iter().find(|preset| preset.name == name) {
                let seat = match found.agent_mode.as_str() {
                    "ops-ptc" => Some("OPS (PTC)".to_string()),
                    "ptc" => Some("PTC 模式".to_string()),
                    _ => None,
                };
                (seat, Some(found.name.clone()), Some(found.plugins.clone()))
            } else {
                (Some(name.to_string()), Some(name.to_string()), None)
            }
        }
        None => (None, None, Some(Vec::new())),
    }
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

fn validate_task_id_segment(task_id: &str) -> Result<()> {
    if task_id.is_empty()
        || task_id == "."
        || task_id == ".."
        || task_id.contains('/')
        || task_id.contains('\\')
        || task_id.contains(':')
    {
        return Err(Error::Validation(format!("无效的任务 ID：{task_id}")));
    }
    Ok(())
}

/// Request cancellation of a single running task without stopping sibling workers.
pub fn benchmark_task_cancel(host: &impl Host, request: BenchmarkTaskCancelReq) -> Result<()> {
    validate_task_id_segment(&request.task_id)?;
    let Some(run) = host.db().get_benchmark_run(&request.run_id)? else {
        return Err(Error::Validation(format!(
            "benchmark run not found: {}",
            request.run_id
        )));
    };
    if run.status != "running" {
        return Ok(());
    }
    let cancel_dir = PathBuf::from(&run.artifact_dir).join("cancel-tasks");
    std::fs::create_dir_all(&cancel_dir)
        .map_err(|error| Error::Runner(format!("create cancel dir: {error}")))?;
    std::fs::write(cancel_dir.join(format!("{}.stop", request.task_id)), b"")
        .map_err(|error| Error::Runner(format!("write cancel sentinel: {error}")))?;
    Ok(())
}

/// Rerun a single failed or cancelled task in-place inside its existing run session.
pub fn benchmark_task_rerun(host: &impl Host, request: BenchmarkTaskRerunReq) -> Result<()> {
    validate_task_id_segment(&request.task_id)?;
    let Some(run) = host.db().get_benchmark_run(&request.run_id)? else {
        return Err(Error::Validation(format!(
            "benchmark run not found: {}",
            request.run_id
        )));
    };
    if run.status == "running" {
        return Err(Error::Validation(
            "当前运行仍在进行中，请先停止后再重跑".to_string(),
        ));
    }

    let app_settings = host.db().get_settings()?;
    let settings = host.db().get_benchmark_settings()?;
    let source_home = run
        .source_home
        .clone()
        .or_else(|| settings.source_home.clone());
    let source_home_path = resolve_source_home(source_home.as_deref());
    let source_home_record = source_home_path.to_string_lossy().into_owned();
    let presets = host.db().list_test_presets()?;
    let (launch_preset, _record, launch_plugins) =
        resolve_launch_preset(&presets, run.preset.as_deref());
    let dsh_exe = settings
        .dsh_exe
        .as_deref()
        .map(PathBuf::from)
        .or_else(|| detect_desktop_exe_path(app_settings.dsh_install_dir.as_deref()));

    let launch = BenchmarkRequest {
        task_ids: vec![request.task_id.clone()],
        preset: launch_preset,
        plugins: launch_plugins,
        source_home: Some(source_home_record),
        timeout_ms: settings.default_timeout_ms,
        minimize: true,
        concurrency: 1,
        retries: 0,
        rerun: true,
        artifact_dir: PathBuf::from(&run.artifact_dir),
        runner_path: settings.runner_path.as_deref().map(PathBuf::from),
        dsh_exe,
        suite: run.suite.clone(),
        dataset_path: run.dataset_path.as_deref().map(PathBuf::from),
        swebench_dataset: run.swebench_dataset.clone(),
        swebench_python: run.swebench_python.as_deref().map(PathBuf::from),
        no_grade: run.no_grade,
    };

    host.check_benchmark(&launch, &source_home_path)?;
    host.db()
        .reopen_benchmark_run_for_task(&request.run_id, &request.task_id)?;

    if let Err(error) = host.start_benchmark(&request.run_id, &launch) {
        let _ = host
            .db()
            .fail_benchmark_run(&request.run_id, &error.to_string());
        return Err(error);
    }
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
    60_000
}

pub fn benchmark_task_catalog(
    host: &impl Host,
    _request: BenchmarkTaskCatalogReq,
) -> Result<Vec<BenchmarkTaskCatalogItem>> {
    let root = host.benchmark_repo_root().ok_or_else(|| {
        Error::Validation(
            "benchmark task catalog is unavailable (bench-runtime/tools/bench/run.ts not found; keep bench-runtime next to the executable or set DSH_BENCH_REPO_ROOT)"
                .to_string(),
        )
    })?;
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

pub fn benchmark_dataset_catalog(
    host: &impl Host,
    request: BenchmarkDatasetCatalogReq,
) -> Result<BenchmarkDatasetCatalogRes> {
    let suite = request.suite.trim().to_string();
    match suite.as_str() {
        "swebench" => {
            let explicit = trim_optional(request.data_path);
            let resolved_path = if let Some(path_str) = explicit {
                PathBuf::from(path_str)
            } else {
                let Some(root) = host.benchmark_repo_root() else {
                    return Ok(BenchmarkDatasetCatalogRes {
                        suite,
                        data_path: None,
                        items: Vec::new(),
                    });
                };
                let builtin_path = root
                    .join("bench")
                    .join("datasets")
                    .join("swebench-lite-first4.jsonl");
                let legacy_path = root
                    .join("target")
                    .join("experiments")
                    .join("data")
                    .join("swebench-lite-first4.jsonl");
                if builtin_path.is_file() {
                    builtin_path
                } else if legacy_path.is_file() {
                    legacy_path
                } else {
                    return Ok(BenchmarkDatasetCatalogRes {
                        suite,
                        data_path: None,
                        items: Vec::new(),
                    });
                }
            };
            if !resolved_path.is_file() {
                return Err(Error::Validation(format!(
                    "找不到 SWE-bench 题库文件：{}",
                    resolved_path.display()
                )));
            }
            let text = std::fs::read_to_string(&resolved_path).map_err(|error| {
                Error::Validation(format!("读取题库失败 ({}): {error}", resolved_path.display()))
            })?;
            let items = parse_swebench_catalog(&text, &resolved_path)?;
            Ok(BenchmarkDatasetCatalogRes {
                suite,
                data_path: Some(resolved_path.to_string_lossy().into_owned()),
                items,
            })
        }
        "terminal-bench" => Ok(BenchmarkDatasetCatalogRes {
            suite,
            data_path: trim_optional(request.data_path),
            items: Vec::new(),
        }),
        other => Err(Error::Validation(format!("不支持的测试套件：{other}"))),
    }
}

fn parse_swebench_catalog(text: &str, path: &Path) -> Result<Vec<BenchmarkDatasetCatalogItem>> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(Error::Validation(format!(
            "题库文件为空：{}",
            path.display()
        )));
    }
    let records: Vec<serde_json::Value> = if trimmed.starts_with('[') {
        serde_json::from_str::<Vec<serde_json::Value>>(trimmed).map_err(|error| {
            Error::Validation(format!("题库 JSON 解析失败 ({}): {error}", path.display()))
        })?
    } else if trimmed.starts_with('{') {
        let lines: Vec<&str> = trimmed
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        if lines.len() == 1 {
            let parsed: serde_json::Value = serde_json::from_str(lines[0]).map_err(|error| {
                Error::Validation(format!("题库 JSON 解析失败 ({}): {error}", path.display()))
            })?;
            if let Some(arr) = parsed.as_array() {
                arr.clone()
            } else if let Some(arr) = parsed.get("instances").and_then(|v| v.as_array()) {
                arr.clone()
            } else {
                vec![parsed]
            }
        } else {
            let mut out = Vec::with_capacity(lines.len());
            for (idx, line) in lines.iter().enumerate() {
                let parsed: serde_json::Value = serde_json::from_str(line).map_err(|error| {
                    Error::Validation(format!(
                        "题库 JSONL 第 {} 行解析失败 ({}): {error}",
                        idx + 1,
                        path.display()
                    ))
                })?;
                out.push(parsed);
            }
            out
        }
    } else {
        return Err(Error::Validation(format!(
            "题库文件格式无效，期望 JSON 数组、JSON 对象或 JSONL：{}",
            path.display()
        )));
    };

    let mut seen = std::collections::HashSet::new();
    let mut items = Vec::with_capacity(records.len());
    for (idx, entry) in records.iter().enumerate() {
        let Some(obj) = entry.as_object() else {
            return Err(Error::Validation(format!(
                "题库第 {} 条记录不是对象：{}",
                idx + 1,
                path.display()
            )));
        };
        let id = obj
            .get("instance_id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                Error::Validation(format!(
                    "题库第 {} 条记录缺少 instance_id",
                    idx + 1
                ))
            })?
            .to_string();
        if !seen.insert(id.clone()) {
            return Err(Error::Validation(format!("题库存在重复 instance_id：{id}")));
        }
        let repo = obj
            .get("repo")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let base_commit = obj
            .get("base_commit")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let problem_statement = obj
            .get("problem_statement")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let title = match &repo {
            Some(r) => format!("{r} · {id}"),
            None => id.clone(),
        };
        items.push(BenchmarkDatasetCatalogItem {
            id,
            title,
            repo,
            base_commit,
            problem_statement,
        });
    }
    Ok(items)
}

pub fn benchmark_profile_inspect(
    host: &impl Host,
    request: BenchmarkProfileInspectReq,
) -> Result<BenchmarkProfileInspect> {
    let app_settings = host.db().get_settings()?;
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
    let plugins = inspect_profile_plugins(&profile_dir, &[&cordis, &patch]);
    let enabled_plugins = plugins
        .iter()
        .filter(|plugin| plugin.in_cordis || plugin.bundle_enabled)
        .map(|plugin| plugin.id.clone())
        .collect();
    let desktop_cli_path = detect_desktop_cli_path(
        app_settings.dsh_install_dir.as_deref(),
        settings.dsh_exe.as_deref(),
    );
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
        plugins,
        desktop_cli_path,
    })
}

fn inspect_profile_plugins(profile_dir: &Path, cordis_files: &[&Path]) -> Vec<ProfilePluginStatus> {
    let profile_manifest: Option<serde_json::Value> =
        std::fs::read_to_string(profile_dir.join("package.json"))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok());
    let cordis_texts: Vec<String> = cordis_files
        .iter()
        .filter_map(|path| std::fs::read_to_string(path).ok())
        .collect();

    let bundles: Vec<String> = profile_manifest
        .as_ref()
        .and_then(|val| val.get("dsh"))
        .and_then(|val| val.get("profile"))
        .and_then(|val| val.get("bundles"))
        .and_then(|val| val.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    ["dsh-ops", "dsh-live-compact"]
        .into_iter()
        .map(|id| {
            let dependency = profile_manifest
                .as_ref()
                .and_then(|val| val.get("dependencies"))
                .and_then(|val| val.get(id))
                .and_then(|val| val.as_str())
                .map(str::to_string);
            let bundle_enabled = bundles.iter().any(|entry| entry == id);
            let node_pkg = profile_dir.join("node_modules").join(id).join("package.json");
            let installed_in_node_modules = node_pkg.is_file();
            let installed_version = installed_in_node_modules
                .then(|| read_package_version(&node_pkg))
                .flatten();
            let in_cordis = cordis_texts.iter().any(|text| {
                text.lines().any(|line| {
                    let trimmed = line.trim();
                    !trimmed.is_empty() && !trimmed.starts_with('#') && trimmed.contains(id)
                })
            });

            let broken_file_dep = dependency
                .as_deref()
                .and_then(|spec| spec.strip_prefix("file:"))
                .is_some_and(|raw_path| {
                    let target = Path::new(raw_path);
                    let resolved = if target.is_absolute() {
                        target.to_path_buf()
                    } else {
                        profile_dir.join(target)
                    };
                    !resolved.exists()
                });

            let (state, detail) = if broken_file_dep {
                (
                    "warning",
                    "依赖指向的本地包路径已不存在（建议重新编译安装）",
                )
            } else if dependency.is_none()
                && !installed_in_node_modules
                && !bundle_enabled
                && !in_cordis
            {
                ("not_installed", "未安装")
            } else if dependency.is_some() && !installed_in_node_modules {
                ("warning", "已写入 package.json，但 node_modules 中缺失")
            } else if (in_cordis || bundle_enabled)
                && (installed_in_node_modules || dependency.is_some())
            {
                ("enabled", "已安装并启用")
            } else if in_cordis && !installed_in_node_modules && dependency.is_none() {
                ("warning", "仅在 cordis 中配置，但缺少已安装包")
            } else {
                ("warning", "已安装但未在 bundles / cordis 中启用")
            };

            ProfilePluginStatus {
                id: id.to_string(),
                dependency,
                bundle_enabled,
                installed_in_node_modules,
                installed_version,
                in_cordis,
                state: state.to_string(),
                detail: detail.to_string(),
            }
        })
        .collect()
}

fn detect_desktop_exe_path(dsh_install_dir: Option<&str>) -> Option<PathBuf> {
    let dir = dsh_install_dir.map(str::trim).filter(|s| !s.is_empty())?;
    let base = Path::new(dir);
    #[cfg(windows)]
    let candidates = [base.join("DeepSeek Harness.exe")];
    #[cfg(target_os = "macos")]
    let candidates = [
        base.join("Contents").join("MacOS").join("DeepSeek Harness"),
        base.join("DeepSeek Harness"),
    ];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates = [base.join("deepseek-harness"), base.join("DeepSeek Harness")];
    candidates.into_iter().find(|path| path.is_file())
}

fn detect_desktop_cli_path(
    dsh_install_dir: Option<&str>,
    configured_dsh_exe: Option<&str>,
) -> Option<String> {
    let mut candidates = Vec::new();
    if let Some(dir) = dsh_install_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let base = Path::new(dir);
        #[cfg(windows)]
        candidates.push(
            base.join("resources")
                .join("runtime")
                .join("cli")
                .join("bin")
                .join("dsh.cmd"),
        );
        #[cfg(target_os = "macos")]
        {
            candidates.push(
                base.join("Contents")
                    .join("Resources")
                    .join("runtime")
                    .join("cli")
                    .join("bin")
                    .join("dsh"),
            );
            candidates.push(
                base.join("resources")
                    .join("runtime")
                    .join("cli")
                    .join("bin")
                    .join("dsh"),
            );
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        candidates.push(
            base.join("resources")
                .join("runtime")
                .join("cli")
                .join("bin")
                .join("dsh"),
        );
    }
    if let Some(exe) = configured_dsh_exe.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(parent) = Path::new(exe).parent() {
            #[cfg(windows)]
            candidates.push(
                parent
                    .join("resources")
                    .join("runtime")
                    .join("cli")
                    .join("bin")
                    .join("dsh.cmd"),
            );
            #[cfg(not(windows))]
            candidates.push(
                parent
                    .join("resources")
                    .join("runtime")
                    .join("cli")
                    .join("bin")
                    .join("dsh"),
            );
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
    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from(
            "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
        ));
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

pub fn plugin_build_install(
    host: &impl Host,
    request: PluginBuildInstallReq,
) -> Result<PluginBuildInstallRes> {
    let plugin_id = request.plugin_id.trim();
    let settings = host.db().get_settings()?;
    let source_dir_opt = match plugin_id {
        "dsh-ops" => settings.dsh_ops_source_dir.as_deref(),
        "dsh-live-compact" => settings.dsh_live_compact_source_dir.as_deref(),
        other => {
            return Err(Error::Validation(format!(
                "不支持的插件：{other}（仅支持 dsh-ops 与 dsh-live-compact）"
            )));
        }
    };
    let source_dir_str = source_dir_opt
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| Error::Validation(format!("未在设置页配置 {plugin_id} 源码目录")))?;
    let source_dir = Path::new(source_dir_str);
    if !source_dir.is_dir() {
        return Err(Error::Validation(format!(
            "{plugin_id} 源码目录不存在：{source_dir_str}"
        )));
    }
    let pkg_path = source_dir.join("package.json");
    if !pkg_path.is_file() {
        return Err(Error::Validation(format!(
            "{plugin_id} 源码目录缺少 package.json：{source_dir_str}"
        )));
    }
    let version = read_package_version(&pkg_path);

    let bench_settings = host.db().get_benchmark_settings()?;
    let cli_path = detect_desktop_cli_path(
        settings.dsh_install_dir.as_deref(),
        bench_settings.dsh_exe.as_deref(),
    )
    .ok_or_else(|| {
        Error::Validation(
            "未检测到 DeepSeek Harness Desktop 自带 CLI，请在设置页配置 DeepSeek Harness 安装目录"
                .to_string(),
        )
    })?;

    // Keep packed tarballs in config_root/plugin-packages so any `file:`
    // dependency written into profiles/desktop/package.json stays valid.
    let staging_dir = host.config_root().join("plugin-packages");
    std::fs::create_dir_all(&staging_dir)
        .map_err(|error| Error::Runner(format!("无法创建插件包缓存目录：{error}")))?;
    clean_old_tarballs(&staging_dir, plugin_id);

    let mut log_sections = Vec::new();
    let pack_out = run_npm_pack(source_dir, &staging_dir)?;
    if !pack_out.is_empty() {
        log_sections.push(format!("[npm pack]\n{pack_out}"));
    }

    let tarball_path = find_tarball(&staging_dir, plugin_id)?;
    let tarball_name = tarball_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| tarball_path.to_string_lossy().into_owned());

    let install_out = run_desktop_cli_plugin_add(&cli_path, &tarball_path)?;
    if !install_out.is_empty() {
        log_sections.push(format!("[dsh plugin add]\n{install_out}"));
    }

    let combined = log_sections.join("\n\n");
    Ok(PluginBuildInstallRes {
        plugin_id: plugin_id.to_string(),
        version,
        tarball_name,
        cli_path,
        profile: "desktop".to_string(),
        output: tail_chars(&combined, 8_192),
    })
}

fn clean_old_tarballs(staging_dir: &Path, plugin_id: &str) {
    let prefix = format!("{plugin_id}-");
    let Ok(entries) = std::fs::read_dir(staging_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file()
            && path.extension().is_some_and(|ext| ext == "tgz")
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(&prefix))
        {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn find_tarball(staging_dir: &Path, plugin_id: &str) -> Result<PathBuf> {
    let prefix = format!("{plugin_id}-");
    let entries = std::fs::read_dir(staging_dir)
        .map_err(|error| Error::Runner(format!("读取打包目录失败：{error}")))?;
    let mut fallback = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.extension().is_some_and(|ext| ext == "tgz") {
            let matches_prefix = path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(&prefix));
            if matches_prefix {
                return Ok(path);
            }
            fallback = Some(path);
        }
    }
    fallback.ok_or_else(|| Error::Runner("npm pack 未生成 .tgz 安装包".to_string()))
}

fn run_npm_pack(source_dir: &Path, staging_dir: &Path) -> Result<String> {
    let dest = staging_dir.to_string_lossy().into_owned();
    #[cfg(windows)]
    let output = {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "npm", "pack", "--pack-destination", &dest])
            .current_dir(source_dir)
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|error| Error::Runner(format!("启动 npm pack 失败：{error}")))?
    };
    #[cfg(not(windows))]
    let output = std::process::Command::new("npm")
        .args(["pack", "--pack-destination", &dest])
        .current_dir(source_dir)
        .output()
        .map_err(|error| Error::Runner(format!("启动 npm pack 失败：{error}")))?;

    let text = combine_process_output(&output);
    if !output.status.success() {
        return Err(Error::Runner(format!(
            "编译/打包失败（退出码 {}）：\n{}",
            output
                .status
                .code()
                .map_or_else(|| "unknown".to_string(), |c| c.to_string()),
            tail_chars(&text, 2_048)
        )));
    }
    Ok(text)
}

fn run_desktop_cli_plugin_add(cli_path: &str, tarball_path: &Path) -> Result<String> {
    let tarball = tarball_path.to_string_lossy().into_owned();
    #[cfg(windows)]
    let output = {
        use std::os::windows::process::CommandExt;
        for (label, value) in [("CLI 路径", cli_path), ("安装包路径", tarball.as_str())] {
            if value
                .chars()
                .any(|ch| matches!(ch, '"' | '\r' | '\n' | '&' | '|' | '<' | '>' | '%' | '!'))
            {
                return Err(Error::Validation(format!(
                    "{label} 包含 cmd 不安全字符：{value}"
                )));
            }
        }
        let cmd_line = format!("/d /s /c \"\"{cli_path}\" plugin --profile desktop add \"{tarball}\"\"");
        std::process::Command::new("cmd.exe")
            .raw_arg(cmd_line)
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|error| Error::Runner(format!("启动桌面 CLI 失败：{error}")))?
    };
    #[cfg(not(windows))]
    let output = std::process::Command::new(cli_path)
        .args(["plugin", "--profile", "desktop", "add", &tarball])
        .output()
        .map_err(|error| Error::Runner(format!("启动桌面 CLI 失败：{error}")))?;

    let text = combine_process_output(&output);
    if !output.status.success() {
        return Err(Error::Runner(format!(
            "安装到 desktop profile 失败（退出码 {}）：\n{}",
            output
                .status
                .code()
                .map_or_else(|| "unknown".to_string(), |c| c.to_string()),
            tail_chars(&text, 2_048)
        )));
    }
    Ok(text)
}

fn decode_command_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let has_utf16le_bom = bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE;
    let looks_utf16le = bytes.len() >= 4 && bytes.len() % 2 == 0 && {
        let odd_zeros = bytes.iter().skip(1).step_by(2).filter(|&&b| b == 0).count();
        odd_zeros * 4 > bytes.len() / 2
    };
    if has_utf16le_bom || looks_utf16le {
        let start = if has_utf16le_bom { 2 } else { 0 };
        let units: Vec<u16> = bytes[start..]
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        return String::from_utf16_lossy(&units)
            .trim_start_matches('\u{FEFF}')
            .replace('\0', "");
    }
    String::from_utf8_lossy(bytes).replace('\0', "")
}

fn combine_process_output(output: &std::process::Output) -> String {
    let stdout = decode_command_output(&output.stdout);
    let stderr = decode_command_output(&output.stderr);
    [stdout.trim(), stderr.trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn tail_chars(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    text.chars().skip(count - max_chars).collect()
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
    checks.push(probe_container_runtime());

    Ok(SystemStatus {
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        os_version: os_version(),
        checks,
    })
}

fn swebench_venv_python_path(repo_root: &Path) -> PathBuf {
    let venv = repo_root.join("target").join("swebench-venv");
    #[cfg(windows)]
    {
        venv.join("Scripts").join("python.exe")
    }
    #[cfg(not(windows))]
    {
        venv.join("bin").join("python")
    }
}

fn swebench_sample_dataset_path(repo_root: &Path) -> PathBuf {
    let builtin = repo_root
        .join("bench")
        .join("datasets")
        .join("swebench-lite-first4.jsonl");
    if builtin.is_file() {
        return builtin;
    }
    let legacy = repo_root
        .join("target")
        .join("experiments")
        .join("data")
        .join("swebench-lite-first4.jsonl");
    if legacy.is_file() {
        return legacy;
    }
    builtin
}

#[cfg(windows)]
fn has_docker_engine_pipe() -> bool {
    Path::new(r"\\.\pipe\docker_engine").exists()
}

#[cfg(not(windows))]
fn has_docker_engine_pipe() -> bool {
    false
}

fn run_hidden_command(program: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    let mut command = std::process::Command::new(program);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.output()
}

fn find_podman_binary() -> Option<PathBuf> {
    if let Ok(output) = run_hidden_command(Path::new("podman"), &["--version"]) {
        if output.status.success() {
            return Some(PathBuf::from("podman"));
        }
    }
    #[cfg(windows)]
    {
        let mut candidates = Vec::new();
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(local)
                    .join("Programs")
                    .join("Podman")
                    .join("podman.exe"),
            );
        }
        candidates.push(PathBuf::from(r"C:\Program Files\RedHat\Podman\podman.exe"));
        for candidate in candidates {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn first_version_line(output: &std::process::Output) -> Option<String> {
    let stdout = decode_command_output(&output.stdout);
    let stderr = decode_command_output(&output.stderr);
    stdout
        .lines()
        .chain(stderr.lines())
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

/// Probe Docker or Podman availability and daemon readiness for SWE-bench grading.
pub fn probe_container_runtime() -> SystemCheck {
    // 1. Prefer Docker CLI if installed on PATH.
    if let Ok(ver_out) = run_hidden_command(Path::new("docker"), &["--version"]) {
        if ver_out.status.success() {
            let version = first_version_line(&ver_out);
            let info_ok = run_hidden_command(
                Path::new("docker"),
                &["info", "--format", "{{.ServerVersion}}"],
            )
            .map(|out| out.status.success())
            .unwrap_or(false)
                || has_docker_engine_pipe();
            return SystemCheck {
                id: "container".to_string(),
                name: "Docker / Podman".to_string(),
                state: if info_ok {
                    CheckState::Ok
                } else {
                    CheckState::Unknown
                },
                version,
                detail: Some(if info_ok {
                    "Docker 运行中，可用于 SWE-bench 判卷".to_string()
                } else {
                    "已检测到 Docker，但守护进程未启动（请启动 Docker Desktop）".to_string()
                }),
            };
        }
    }

    // 2. Fallback to Podman (PATH or common Windows install locations).
    if let Some(podman) = find_podman_binary() {
        let ver_out = run_hidden_command(&podman, &["--version"]).ok();
        let version = ver_out.as_ref().and_then(first_version_line);
        let pipe_ok = has_docker_engine_pipe();
        let machine_ok = run_hidden_command(
            &podman,
            &["info", "--format", "{{.Version.Version}}"],
        )
        .map(|out| out.status.success())
        .unwrap_or(false);
        let ready = pipe_ok || machine_ok;
        let detail = if pipe_ok {
            "Podman 运行中，Docker 兼容接口（docker_engine）已就绪".to_string()
        } else if machine_ok {
            "Podman 运行中（如 swebench 连接失败，请在 Podman Desktop 开启 Docker 兼容）"
                .to_string()
        } else {
            "已检测到 Podman，但虚拟机未启动（请启动 Podman Machine）".to_string()
        };
        return SystemCheck {
            id: "container".to_string(),
            name: "Docker / Podman".to_string(),
            state: if ready {
                CheckState::Ok
            } else {
                CheckState::Unknown
            },
            version,
            detail: Some(detail),
        };
    }

    SystemCheck {
        id: "container".to_string(),
        name: "Docker / Podman".to_string(),
        state: CheckState::Missing,
        version: None,
        detail: Some("未检测到 Docker 或 Podman（SWE-bench 判卷必需）".to_string()),
    }
}

fn inspect_swebench_python(python: &Path) -> (Vec<String>, Option<PathBuf>) {
    let script = concat!(
        "import importlib.util as u, json\n",
        "req = ['swebench', 'datasets', 'docker']\n",
        "missing = [m for m in req if u.find_spec(m) is None]\n",
        "eval_py = None\n",
        "spec = u.find_spec('swebench.harness.run_evaluation')\n",
        "if spec and spec.origin:\n",
        "    eval_py = spec.origin\n",
        "print(json.dumps({'missing': missing, 'eval_py': eval_py}))\n",
    );
    let Ok(output) = run_hidden_command(python, &["-c", script]) else {
        return (
            vec![
                "swebench".to_string(),
                "datasets".to_string(),
                "docker".to_string(),
            ],
            None,
        );
    };
    if !output.status.success() {
        return (
            vec![
                "swebench".to_string(),
                "datasets".to_string(),
                "docker".to_string(),
            ],
            None,
        );
    }
    let text = decode_command_output(&output.stdout);
    let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim()) else {
        return (
            vec![
                "swebench".to_string(),
                "datasets".to_string(),
                "docker".to_string(),
            ],
            None,
        );
    };
    let missing = val
        .get("missing")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let eval_py = val
        .get("eval_py")
        .and_then(|v| v.as_str())
        .map(PathBuf::from);
    (missing, eval_py)
}

/// Patch Windows CRLF writes inside `swebench/harness/run_evaluation.py`.
/// Returns `(patched_content, changed)`.
fn patch_swebench_crlf_source(source: &str) -> (String, bool) {
    let mut changed = false;
    let mut out = String::with_capacity(source.len() + 64);

    for segment in source.split_inclusive('\n') {
        let (line, ending) = if let Some(stripped) = segment.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = segment.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (segment, "")
        };

        let mut updated_line = line.to_string();
        if (updated_line.contains("patch_file.write_text(")
            || updated_line.contains("eval_file.write_text("))
            && !updated_line.contains("newline=")
        {
            let trimmed = updated_line.trim_end();
            if trimmed.ends_with(')') {
                let close_idx = trimmed.len() - 1;
                updated_line.insert_str(close_idx, ", newline=\"\\n\"");
                changed = true;
            }
        }

        for (from, to) in [
            (
                "open(eval_file, \"w\")",
                "open(eval_file, \"w\", newline=\"\\n\")",
            ),
            (
                "open(patch_file, \"w\")",
                "open(patch_file, \"w\", newline=\"\\n\")",
            ),
            (
                "open(eval_file, 'w')",
                "open(eval_file, 'w', newline='\\n')",
            ),
            (
                "open(patch_file, 'w')",
                "open(patch_file, 'w', newline='\\n')",
            ),
        ] {
            if updated_line.contains(from) {
                updated_line = updated_line.replace(from, to);
                changed = true;
            }
        }

        out.push_str(&updated_line);
        out.push_str(ending);
    }

    (out, changed)
}

/// Patch hardcoded `docker` CLI calls inside `swebench/harness/docker_utils.py`
/// so Podman-only setups (e.g. Podman Desktop on Windows) can stop/remove containers.
/// Returns `(patched_content, changed)`.
fn patch_swebench_docker_utils_source(source: &str) -> (String, bool) {
    if source.contains("def _docker_cli(") || !source.contains("cmd = [\"docker\", ") {
        return (source.to_string(), false);
    }
    let helper = concat!(
        "def _docker_cli():\n",
        "    import os, shutil\n",
        "    for name in (\"docker\", \"podman\"):\n",
        "        found = shutil.which(name)\n",
        "        if found:\n",
        "            return found\n",
        "    for candidate in (\n",
        "        os.path.join(os.environ.get(\"LOCALAPPDATA\", \"\"), \"Programs\", \"Podman\", \"podman.exe\"),\n",
        "        r\"C:\\Program Files\\RedHat\\Podman\\podman.exe\",\n",
        "    ):\n",
        "        if candidate and os.path.isfile(candidate):\n",
        "            return candidate\n",
        "    return \"docker\"\n\n\n",
    );
    let mut updated = if source.contains("def cleanup_container(") {
        source.replacen(
            "def cleanup_container(",
            &format!("{helper}def cleanup_container("),
            1,
        )
    } else {
        format!("{helper}{source}")
    };
    updated = updated.replace("cmd = [\"docker\", ", "cmd = [_docker_cli(), ");
    (updated, true)
}

/// Guard the post-eval diagnostic `git_diff_output_after` call inside
/// `swebench/harness/run_evaluation.py` so a stale Podman Windows named-pipe
/// connection does not abort grading before `report.json` is written.
/// Returns `(patched_content, changed)`.
fn patch_swebench_eval_diff_source(source: &str) -> (String, bool) {
    if source.contains("# dsh-podman-safe-diff") {
        return (source.to_string(), false);
    }
    let needle_lf = concat!(
        "        git_diff_output_after = (\n",
        "            container.exec_run(\n",
        "                \"git -c core.fileMode=false diff\", workdir=CONTAINER_WORKDIR\n",
        "            )\n",
        "            .output.decode(\"utf-8\")\n",
        "            .strip()\n",
        "        )",
    );
    let needle_crlf = needle_lf.replace('\n', "\r\n");
    let replacement_lf = concat!(
        "        # dsh-podman-safe-diff\n",
        "        try:\n",
        "            git_diff_output_after = (\n",
        "                container.exec_run(\n",
        "                    \"git -c core.fileMode=false diff\", workdir=CONTAINER_WORKDIR\n",
        "                )\n",
        "                .output.decode(\"utf-8\")\n",
        "                .strip()\n",
        "            )\n",
        "        except Exception as _diff_err:\n",
        "            logger.warning(f\"Skipping git diff after eval due to container error: {_diff_err}\")\n",
        "            git_diff_output_after = \"\"",
    );
    if source.contains(&needle_crlf) {
        let replacement_crlf = replacement_lf.replace('\n', "\r\n");
        return (source.replacen(&needle_crlf, &replacement_crlf, 1), true);
    }
    if source.contains(needle_lf) {
        return (source.replacen(needle_lf, replacement_lf, 1), true);
    }
    (source.to_string(), false)
}

fn is_swebench_crlf_patched(eval_py: &Path) -> bool {
    if !cfg!(windows) {
        return true;
    }
    let Ok(source) = std::fs::read_to_string(eval_py) else {
        return false;
    };
    source.contains("newline=\"\\n\"") || source.contains("newline='\\n'")
}

fn count_jsonl_lines(path: &Path) -> u32 {
    let Ok(text) = std::fs::read_to_string(path) else {
        return 0;
    };
    text.lines().filter(|line| !line.trim().is_empty()).count() as u32
}

fn swebench_repo_cache_dir(repo_root: &Path) -> PathBuf {
    repo_root
        .join("target")
        .join("experiments")
        .join("_cache")
        .join("repos")
}

fn safe_swebench_repo_name(repo: &str) -> String {
    let mut s = repo.trim();
    // Strip leading Windows drive prefix (e.g. "C:\") or leading slash.
    let bytes = s.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        s = &s[3..];
    }
    s = s.trim_start_matches(['/', '\\']);

    let mut out = String::with_capacity(s.len());
    let mut last_was_sep = false;
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' || ch == '_' || ch == '-' {
            out.push(ch);
            last_was_sep = false;
        } else if !last_was_sep {
            out.push_str("__");
            last_was_sep = true;
        }
    }
    while out.ends_with("__") {
        out.truncate(out.len() - 2);
    }
    if out.is_empty() {
        "repo".to_string()
    } else {
        out
    }
}

fn required_swebench_repos(repo_root: &Path) -> Vec<String> {
    let sample_path = swebench_sample_dataset_path(repo_root);
    let Ok(text) = std::fs::read_to_string(&sample_path) else {
        return Vec::new();
    };
    let Ok(items) = parse_swebench_catalog(&text, &sample_path) else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut repos = Vec::new();
    for item in items {
        if let Some(repo) = item.repo {
            if seen.insert(repo.clone()) {
                repos.push(repo);
            }
        }
    }
    repos
}

fn run_hidden_git_clone_mirror(repo: &str, tmp_dest: &Path) -> std::io::Result<std::process::Output> {
    let url = format!("https://github.com/{repo}.git");
    let mut command = std::process::Command::new("git");
    command
        .args(["clone", "--mirror", "--", &url])
        .arg(tmp_dest)
        .env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.output()
}

pub fn swebench_diagnostics(
    host: &impl Host,
    _request: SwebenchDiagnosticsReq,
) -> Result<SwebenchDiagnostics> {
    let container = probe_container_runtime();
    let repo_root = host
        .benchmark_repo_root()
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
    let venv_python = swebench_venv_python_path(&repo_root);
    let venv_exists = venv_python.is_file();
    let (missing_packages, eval_py) = if venv_exists {
        inspect_swebench_python(&venv_python)
    } else {
        (
            vec![
                "swebench".to_string(),
                "datasets".to_string(),
                "docker".to_string(),
            ],
            None,
        )
    };
    let packages_ready = venv_exists && missing_packages.is_empty();
    let crlf_patched = eval_py.as_deref().map(is_swebench_crlf_patched);
    let sample_path = swebench_sample_dataset_path(&repo_root);
    let sample_exists = sample_path.is_file();
    let sample_count = if sample_exists {
        count_jsonl_lines(&sample_path)
    } else {
        0
    };
    let repo_cache_dir = swebench_repo_cache_dir(&repo_root);
    let required_repos = required_swebench_repos(&repo_root);
    let mut cached_repos = Vec::new();
    let mut missing_repos = Vec::new();
    for repo in &required_repos {
        let mirror = repo_cache_dir.join(format!("{}.git", safe_swebench_repo_name(repo)));
        if mirror.join("HEAD").is_file() {
            cached_repos.push(repo.clone());
        } else {
            missing_repos.push(repo.clone());
        }
    }
    let ready = container.state == CheckState::Ok
        && venv_exists
        && packages_ready
        && missing_repos.is_empty();

    Ok(SwebenchDiagnostics {
        container_state: container.state,
        container_runtime: container.version,
        container_detail: container.detail.unwrap_or_default(),
        venv_python: venv_python.to_string_lossy().into_owned(),
        venv_exists,
        packages_ready,
        missing_packages,
        crlf_patched,
        sample_dataset_path: sample_path.to_string_lossy().into_owned(),
        sample_dataset_exists: sample_exists,
        sample_dataset_count: sample_count,
        repo_cache_dir: repo_cache_dir.to_string_lossy().into_owned(),
        required_repos,
        cached_repos,
        missing_repos,
        ready,
    })
}

pub fn swebench_quick_setup(
    host: &impl Host,
    request: SwebenchQuickSetupReq,
) -> Result<SwebenchQuickSetupRes> {
    let repo_root = host.benchmark_repo_root().ok_or_else(|| {
        Error::Validation("未找到仓库根目录（无法创建 target/swebench-venv）".to_string())
    })?;
    let venv_dir = repo_root.join("target").join("swebench-venv");
    let venv_python = swebench_venv_python_path(&repo_root);
    let sample_path = swebench_sample_dataset_path(&repo_root);
    let mut logs = String::new();
    let mut ok = true;
    let mut fail_summary: Option<String> = None;

    let append_output = |logs: &mut String, label: &str, out: &std::process::Output| {
        logs.push_str(&format!("\n=== {label} (exit {:?}) ===\n", out.status.code()));
        let stdout = decode_command_output(&out.stdout);
        let stderr = decode_command_output(&out.stderr);
        if !stdout.trim().is_empty() {
            logs.push_str(&stdout);
            if !stdout.ends_with('\n') {
                logs.push('\n');
            }
        }
        if !stderr.trim().is_empty() {
            logs.push_str(&stderr);
            if !stderr.ends_with('\n') {
                logs.push('\n');
            }
        }
    };

    // Step 1: Create venv if missing.
    if !venv_python.is_file() {
        let venv_str = venv_dir.to_string_lossy().into_owned();
        let mut created = false;
        for (prog, args, label) in [
            ("uv", vec!["venv", "--python", "3.12", &venv_str], "uv venv"),
            ("py", vec!["-3.12", "-m", "venv", &venv_str], "py -3.12 -m venv"),
            ("python", vec!["-m", "venv", &venv_str], "python -m venv"),
        ] {
            if let Ok(out) = run_hidden_command(Path::new(prog), &args) {
                append_output(&mut logs, label, &out);
                if out.status.success() && venv_python.is_file() {
                    created = true;
                    break;
                }
            }
        }
        if !created {
            ok = false;
            fail_summary = Some("创建 target/swebench-venv 失败，请检查 Python 3.12 或 uv".to_string());
        }
    }

    // Step 2: Install swebench / datasets / docker if any missing.
    if ok {
        let (missing, _) = inspect_swebench_python(&venv_python);
        if !missing.is_empty() {
            let py_str = venv_python.to_string_lossy().into_owned();
            let mut installed = false;
            if let Ok(out) = run_hidden_command(
                Path::new("uv"),
                &["pip", "install", "--python", &py_str, "swebench", "datasets", "docker"],
            ) {
                append_output(&mut logs, "uv pip install", &out);
                if out.status.success() {
                    installed = true;
                }
            }
            if !installed {
                if let Ok(out) = run_hidden_command(
                    &venv_python,
                    &["-m", "pip", "install", "swebench", "datasets", "docker"],
                ) {
                    append_output(&mut logs, "pip install", &out);
                    if out.status.success() {
                        installed = true;
                    }
                }
            }
            if !installed {
                ok = false;
                fail_summary = Some("安装 swebench / datasets / docker 失败，请查看日志（如需代理请先在终端安装）".to_string());
            }
        }
    }

    // Step 3: Patch CRLF writes on Windows and hardcoded docker CLI calls in docker_utils.py (idempotent).
    if ok {
        let (_, eval_py) = inspect_swebench_python(&venv_python);
        if let Some(path) = eval_py {
            if let Ok(source) = std::fs::read_to_string(&path) {
                let (mut patched, mut changed) = if cfg!(windows) {
                    patch_swebench_crlf_source(&source)
                } else {
                    (source, false)
                };
                let (diff_patched, diff_changed) = patch_swebench_eval_diff_source(&patched);
                if diff_changed {
                    patched = diff_patched;
                    changed = true;
                }
                if changed {
                    if let Err(error) = std::fs::write(&path, patched) {
                        logs.push_str(&format!("\n[run_evaluation patch failed]: {error}\n"));
                    } else {
                        logs.push_str(&format!("\n[run_evaluation patched]: {}\n", path.display()));
                    }
                } else {
                    logs.push_str("\n[run_evaluation]: 无需重复修补\n");
                }
            }
            if let Some(harness_dir) = path.parent() {
                let docker_utils = harness_dir.join("docker_utils.py");
                if docker_utils.is_file() {
                    if let Ok(source) = std::fs::read_to_string(&docker_utils) {
                        let (patched, changed) = patch_swebench_docker_utils_source(&source);
                        if changed {
                            if let Err(error) = std::fs::write(&docker_utils, patched) {
                                logs.push_str(&format!("\n[docker_utils patch failed]: {error}\n"));
                            } else {
                                logs.push_str(&format!(
                                    "\n[docker_utils patched]: {}\n",
                                    docker_utils.display()
                                ));
                            }
                        } else {
                            logs.push_str("\n[docker_utils]: 无需重复修补\n");
                        }
                    }
                }
            }
        }
    }

    // Step 4: Pre-clone built-in SWE-bench repository mirrors into cache.
    if ok {
        let cache_dir = swebench_repo_cache_dir(&repo_root);
        let required_repos = required_swebench_repos(&repo_root);
        let missing_repos: Vec<String> = required_repos
            .into_iter()
            .filter(|repo| {
                let mirror = cache_dir.join(format!("{}.git", safe_swebench_repo_name(repo)));
                !mirror.join("HEAD").is_file()
            })
            .collect();
        if !missing_repos.is_empty() {
            let _ = std::fs::create_dir_all(&cache_dir);
            for repo in missing_repos {
                let mirror = cache_dir.join(format!("{}.git", safe_swebench_repo_name(&repo)));
                let tmp = cache_dir.join(format!(
                    "{}.git.tmp-{}",
                    safe_swebench_repo_name(&repo),
                    std::process::id()
                ));
                let _ = std::fs::remove_dir_all(&tmp);
                match run_hidden_git_clone_mirror(&repo, &tmp) {
                    Ok(out) => {
                        append_output(&mut logs, &format!("git clone --mirror {repo}"), &out);
                        if out.status.success() {
                            let _ = std::fs::remove_dir_all(&mirror);
                            if let Err(error) = std::fs::rename(&tmp, &mirror) {
                                let _ = std::fs::remove_dir_all(&tmp);
                                ok = false;
                                logs.push_str(&format!("\n[rename failed]: {error}\n"));
                                fail_summary = Some(format!("移动仓库镜像缓存失败（{repo}）：{error}"));
                                break;
                            }
                        } else {
                            let _ = std::fs::remove_dir_all(&tmp);
                            ok = false;
                            fail_summary = Some(format!(
                                "拉取 Git 镜像缓存失败（{repo}），如需代理请配置 git http.proxy 后重试"
                            ));
                            break;
                        }
                    }
                    Err(error) => {
                        let _ = std::fs::remove_dir_all(&tmp);
                        ok = false;
                        logs.push_str(&format!("\n[git clone failed]: {error}\n"));
                        fail_summary = Some(format!("无法启动 git 拉取 {repo}：{error}"));
                        break;
                    }
                }
            }
        }
    }

    // Step 5: Export default first4 sample JSONL only if explicitly requested and missing.
    if ok && request.export_sample == Some(true) && !sample_path.is_file() {
        if let Some(parent) = sample_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let sample_str = sample_path.to_string_lossy().into_owned();
        let export_script = format!(
            "import json\nfrom datasets import load_dataset\nds = load_dataset('SWE-bench/SWE-bench_Lite', split='test')\nwith open(r'{sample_str}', 'w', encoding='utf-8') as f:\n    for i in range(4):\n        f.write(json.dumps(dict(ds[i]), ensure_ascii=False) + '\\n')\nprint('exported 4 instances')\n"
        );
        match run_hidden_command(&venv_python, &["-c", &export_script]) {
            Ok(out) => {
                append_output(&mut logs, "export sample dataset", &out);
                if !out.status.success() {
                    ok = false;
                    fail_summary = Some("导出 SWE-bench_Lite 前 4 题失败，请查看日志（如需代理请在终端导出）".to_string());
                }
            }
            Err(error) => {
                ok = false;
                logs.push_str(&format!("\n[export failed]: {error}\n"));
                fail_summary = Some(format!("导出样本题库失败：{error}"));
            }
        }
    }

    let diagnostics = swebench_diagnostics(host, SwebenchDiagnosticsReq {})?;
    let summary = if let Some(msg) = fail_summary {
        msg
    } else if diagnostics.ready {
        "Docker / Podman、Python swebench 环境与 Git 镜像缓存已全部就绪".to_string()
    } else if !diagnostics.missing_repos.is_empty() {
        format!(
            "Python 环境已准备，但仍缺少 Git 镜像缓存：{}",
            diagnostics.missing_repos.join(", ")
        )
    } else if diagnostics.container_state != CheckState::Ok {
        "Python 环境与 Git 镜像缓存已准备，但 Docker / Podman 尚未就绪".to_string()
    } else {
        "SWE-bench 快速准备已执行完成，请查看诊断状态".to_string()
    };

    Ok(SwebenchQuickSetupRes {
        ok,
        summary,
        output: logs.trim().to_string(),
        diagnostics,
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
            state: if output.status.success() {
                CheckState::Ok
            } else {
                CheckState::Unknown
            },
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
    decode_command_output(bytes)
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

    let found_in_path = match locate.output() {
        Ok(output) => output.status.success(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return ProbeOutcome::Unknown(error.to_string()),
    };

    if found_in_path {
        let mut command = std::process::Command::new("cmd");
        command
            .arg("/C")
            .arg(program)
            .args(args)
            .creation_flags(CREATE_NO_WINDOW);

        match command.output() {
            Ok(output) if output.status.success() || program != "bash" => {
                return ProbeOutcome::Installed(output);
            }
            Ok(fallback_source) => {
                // On Windows, `C:\Windows\System32\bash.exe` (WSL launcher) often
                // returns UTF-16LE `E_ACCESSDENIED` when WSL isn't installed or
                // accessible; fall back to Git Bash if available.
                for candidate in [
                    r"C:\Program Files\Git\bin\bash.exe",
                    r"C:\Program Files\Git\usr\bin\bash.exe",
                    r"C:\Program Files (x86)\Git\bin\bash.exe",
                ] {
                    if !Path::new(candidate).is_file() {
                        continue;
                    }
                    if let Ok(output) = std::process::Command::new(candidate)
                        .args(args)
                        .creation_flags(CREATE_NO_WINDOW)
                        .output()
                        && output.status.success()
                    {
                        return ProbeOutcome::Installed(output);
                    }
                }
                return ProbeOutcome::Installed(fallback_source);
            }
            Err(error) => return ProbeOutcome::Unknown(error.to_string()),
        }
    }

    if program == "bash" {
        for candidate in [
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files\Git\usr\bin\bash.exe",
            r"C:\Program Files (x86)\Git\bin\bash.exe",
        ] {
            if !Path::new(candidate).is_file() {
                continue;
            }
            if let Ok(output) = std::process::Command::new(candidate)
                .args(args)
                .creation_flags(CREATE_NO_WINDOW)
                .output()
            {
                return ProbeOutcome::Installed(output);
            }
        }
    }

    ProbeOutcome::Missing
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
        assert_eq!(items[0].timeout_ms, 60_000);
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
                    dsh_install_dir: None,
                    dsh_ops_source_dir: Some(source.to_string_lossy().into_owned()),
                    dsh_live_compact_source_dir: None,
                    ..Settings::default()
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

    #[test]
    fn plugin_build_install_validates_id_and_configured_dir() {
        let host = FakeHost::new("build-install");
        let unknown = plugin_build_install(
            &host,
            PluginBuildInstallReq {
                plugin_id: "other-plugin".to_string(),
            },
        )
        .expect_err("unknown plugin must fail");
        assert!(unknown.to_string().contains("不支持的插件"));

        let missing_cfg = plugin_build_install(
            &host,
            PluginBuildInstallReq {
                plugin_id: "dsh-ops".to_string(),
            },
        )
        .expect_err("unconfigured plugin must fail");
        assert!(missing_cfg.to_string().contains("未在设置页配置"));

        let dir = host.root.join("dsh-ops-empty");
        std::fs::create_dir_all(&dir).expect("dir");
        host.db
            .set_settings(
                Settings {
                    theme: "dark".to_string(),
                    dsh_install_dir: None,
                    dsh_ops_source_dir: Some(dir.to_string_lossy().into_owned()),
                    dsh_live_compact_source_dir: None,
                    ..Settings::default()
                },
                &UpdateSource::Window {
                    label: "main".to_string(),
                },
            )
            .expect("settings");
        let no_pkg = plugin_build_install(
            &host,
            PluginBuildInstallReq {
                plugin_id: "dsh-ops".to_string(),
            },
        )
        .expect_err("missing package.json must fail");
        assert!(no_pkg.to_string().contains("缺少 package.json"));
    }

    #[test]
    fn detect_desktop_cli_path_resolves_from_custom_install_dir() {
        let root = std::env::temp_dir().join(format!("dsh-install-dir-{}", std::process::id()));
        #[cfg(windows)]
        let cli = root.join("resources").join("runtime").join("cli").join("bin").join("dsh.cmd");
        #[cfg(not(windows))]
        let cli = root.join("resources").join("runtime").join("cli").join("bin").join("dsh");
        std::fs::create_dir_all(cli.parent().expect("parent")).expect("create dir");
        std::fs::write(&cli, "").expect("write stub cli");

        let resolved = detect_desktop_cli_path(Some(root.to_string_lossy().as_ref()), None);
        assert_eq!(resolved.as_deref(), Some(cli.to_string_lossy().as_ref()));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn profile_inspect_diagnoses_installed_broken_file_and_enabled_plugins() {
        let host = FakeHost::new("profile-plugins");
        let home = host.root.join("dsh-home");
        let profile_dir = home.join("profiles").join("desktop");
        std::fs::create_dir_all(profile_dir.join("node_modules").join("dsh-ops"))
            .expect("dsh-ops nm");
        std::fs::create_dir_all(profile_dir.join("node_modules").join("dsh-live-compact"))
            .expect("dsh-live-compact nm");
        std::fs::write(
            profile_dir.join("node_modules").join("dsh-ops").join("package.json"),
            r#"{"version":"0.5.7"}"#,
        )
        .expect("ops pkg");
        std::fs::write(
            profile_dir
                .join("node_modules")
                .join("dsh-live-compact")
                .join("package.json"),
            r#"{"version":"1.1.1"}"#,
        )
        .expect("compact pkg");
        std::fs::write(
            profile_dir.join("package.json"),
            r#"{
              "dependencies": {
                "dsh-ops": "^0.5.7",
                "dsh-live-compact": "file:missing/dsh-live-compact-1.1.1.tgz"
              },
              "dsh": { "profile": { "bundles": ["dsh-ops", "dsh-live-compact"] } }
            }"#,
        )
        .expect("profile pkg");
        std::fs::write(profile_dir.join("cordis.yml"), "- name: dsh-ops\n").expect("cordis");

        let inspected = benchmark_profile_inspect(
            &host,
            BenchmarkProfileInspectReq {
                source_home: Some(home.to_string_lossy().into_owned()),
            },
        )
        .expect("inspect");
        assert_eq!(inspected.plugins.len(), 2);
        assert_eq!(inspected.plugins[0].id, "dsh-ops");
        assert_eq!(inspected.plugins[0].state, "enabled");
        assert_eq!(inspected.plugins[0].installed_version.as_deref(), Some("0.5.7"));
        assert_eq!(inspected.plugins[1].id, "dsh-live-compact");
        assert_eq!(inspected.plugins[1].state, "warning");
        assert!(inspected.plugins[1].detail.contains("路径已不存在"));
    }

    #[test]
    fn decode_command_output_handles_utf16le_windows_messages() {
        let sample = "错误代码: Bash/E_ACCESSDENIED\r\n";
        let bytes: Vec<u8> = sample.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let decoded = decode_command_output(&bytes);
        assert!(decoded.contains("错误代码: Bash/E_ACCESSDENIED"));
        assert!(!decoded.contains('\0'));
        assert!(!decoded.contains('\u{FFFD}'));
    }

    #[test]
    fn resolve_launch_preset_forwards_plugins_for_baselines_and_ops() {
        let host = FakeHost::new("resolve-preset-plugins");
        host.db.bootstrap().expect("bootstrap");
        let presets = host.db.list_test_presets().expect("list presets");

        let (seat, record, plugins) = resolve_launch_preset(&presets, Some("DSH 默认"));
        assert_eq!(seat, None);
        assert_eq!(record.as_deref(), Some("DSH 默认"));
        assert_eq!(plugins, Some(vec![]));

        let (seat, record, plugins) = resolve_launch_preset(&presets, Some("DSH（PTC）"));
        assert_eq!(seat.as_deref(), Some("PTC 模式"));
        assert_eq!(record.as_deref(), Some("DSH（PTC）"));
        assert_eq!(plugins, Some(vec![]));

        let (seat, record, plugins) = resolve_launch_preset(&presets, Some("DSH-OPS 默认"));
        assert_eq!(seat, None);
        assert_eq!(record.as_deref(), Some("DSH-OPS 默认"));
        assert_eq!(plugins, Some(vec!["dsh-ops".to_string()]));

        let (seat, record, plugins) = resolve_launch_preset(&presets, Some("DSH-OPS (PTC)"));
        assert_eq!(seat.as_deref(), Some("OPS (PTC)"));
        assert_eq!(record.as_deref(), Some("DSH-OPS (PTC)"));
        assert_eq!(plugins, Some(vec!["dsh-ops".to_string()]));

        let (seat, record, plugins) = resolve_launch_preset(&presets, None);
        assert_eq!(seat, None);
        assert_eq!(record, None);
        assert_eq!(plugins, Some(vec![]));

        let (seat, record, plugins) = resolve_launch_preset(&presets, Some("custom-cli-preset"));
        assert_eq!(seat.as_deref(), Some("custom-cli-preset"));
        assert_eq!(record.as_deref(), Some("custom-cli-preset"));
        assert_eq!(plugins, None);
    }

    #[test]
    fn benchmark_run_start_and_rerun_pass_preset_plugins() {
        struct CapturingHost {
            inner: FakeHost,
            launched: std::sync::Mutex<Vec<BenchmarkRequest>>,
        }
        impl Host for CapturingHost {
            fn db(&self) -> &QueryManager {
                self.inner.db()
            }
            fn client_id(&self) -> &str {
                self.inner.client_id()
            }
            fn app_version(&self) -> String {
                self.inner.app_version()
            }
            fn config_root(&self) -> &Path {
                self.inner.config_root()
            }
            fn start_benchmark(&self, _run_id: &str, request: &BenchmarkRequest) -> Result<()> {
                self.launched.lock().expect("lock").push(request.clone());
                Ok(())
            }
        }

        let inner = FakeHost::new("capture-plugins");
        inner.db.bootstrap().expect("bootstrap");
        let host = CapturingHost {
            inner,
            launched: std::sync::Mutex::new(Vec::new()),
        };

        let start_res = benchmark_run_start(
            &host,
            BenchmarkRunStartReq {
                tasks: vec!["csv-sum".to_string()],
                suite: None,
                dataset_path: None,
                swebench_dataset: None,
                swebench_python: None,
                no_grade: None,
                preset: Some("DSH 默认".to_string()),
                source_home: None,
                timeout_ms: None,
                minimize: Some(true),
                concurrency: Some(1),
                retries: Some(0),
            },
        )
        .expect("start default baseline run");

        host.db()
            .fail_benchmark_run(&start_res.run_id, "done for test")
            .expect("finish run");

        benchmark_task_rerun(
            &host,
            BenchmarkTaskRerunReq {
                run_id: start_res.run_id,
                task_id: "csv-sum".to_string(),
            },
        )
        .expect("rerun default baseline task");

        let launched = host.launched.lock().expect("lock");
        assert_eq!(launched.len(), 2);
        assert_eq!(launched[0].plugins, Some(vec![]));
        assert_eq!(launched[1].plugins, Some(vec![]));
        assert!(launched[1].rerun);
    }

    #[test]
    fn benchmark_dataset_catalog_parses_jsonl_and_array() {
        let dir = std::env::temp_dir().join(format!("dsh-dataset-catalog-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let jsonl = dir.join("sample.jsonl");
        std::fs::write(
            &jsonl,
            concat!(
                r#"{"instance_id":"astropy__astropy-12907","repo":"astropy/astropy","base_commit":"abcdef123456","problem_statement":"fix bug 1"}"#,
                "\n",
                r#"{"instance_id":"django__django-11099","repo":"django/django","base_commit":"123456abcdef","problem_statement":"fix bug 2"}"#,
                "\n"
            ),
        )
        .expect("write jsonl");

        let parsed = parse_swebench_catalog(
            &std::fs::read_to_string(&jsonl).expect("read jsonl"),
            &jsonl,
        )
        .expect("parse jsonl");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "astropy__astropy-12907");
        assert_eq!(parsed[0].title, "astropy/astropy · astropy__astropy-12907");
        assert_eq!(parsed[1].repo.as_deref(), Some("django/django"));

        let arr = r#"[{"instance_id":"sympy__sympy-1","repo":"sympy/sympy","base_commit":"deadbeef","problem_statement":"desc"}]"#;
        let parsed_arr = parse_swebench_catalog(arr, &jsonl).expect("parse array");
        assert_eq!(parsed_arr.len(), 1);
        assert_eq!(parsed_arr[0].id, "sympy__sympy-1");

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn patch_swebench_crlf_source_is_idempotent() {
        let sample = concat!(
            "            patch_file.write_text(pred[\"model_patch\"] or \"\")\r\n",
            "        eval_file.write_text(_inject_asset_restore(test_spec.eval_script, restore_cmds))\n",
        );
        let (patched, changed) = patch_swebench_crlf_source(sample);
        assert!(changed);
        assert!(patched.contains(
            "patch_file.write_text(pred[\"model_patch\"] or \"\", newline=\"\\n\")\r\n"
        ));
        assert!(patched.contains(
            "eval_file.write_text(_inject_asset_restore(test_spec.eval_script, restore_cmds), newline=\"\\n\")\n"
        ));

        let (second, changed_again) = patch_swebench_crlf_source(&patched);
        assert!(!changed_again);
        assert_eq!(second, patched);
    }

    #[test]
    fn patch_swebench_docker_utils_source_is_idempotent() {
        let sample = concat!(
            "def cleanup_container(client, container, logger):\n",
            "    cmd = [\"docker\", \"stop\", \"--time=15\", container.id]\n",
            "    cmd = [\"docker\", \"kill\", container.id]\n",
            "    cmd = [\"docker\", \"rm\", \"--force\", container.id]\n",
        );
        let (patched, changed) = patch_swebench_docker_utils_source(sample);
        assert!(changed);
        assert!(patched.contains("def _docker_cli():"));
        assert!(patched.contains("cmd = [_docker_cli(), \"stop\""));
        assert!(patched.contains("cmd = [_docker_cli(), \"kill\""));
        assert!(patched.contains("cmd = [_docker_cli(), \"rm\""));
        assert!(!patched.contains("cmd = [\"docker\", "));

        let (second, changed_again) = patch_swebench_docker_utils_source(&patched);
        assert!(!changed_again);
        assert_eq!(second, patched);
    }

    #[test]
    fn patch_swebench_eval_diff_source_is_idempotent() {
        let sample = concat!(
            "        git_diff_output_after = (\n",
            "            container.exec_run(\n",
            "                \"git -c core.fileMode=false diff\", workdir=CONTAINER_WORKDIR\n",
            "            )\n",
            "            .output.decode(\"utf-8\")\n",
            "            .strip()\n",
            "        )\n",
        );
        let (patched, changed) = patch_swebench_eval_diff_source(sample);
        assert!(changed);
        assert!(patched.contains("# dsh-podman-safe-diff"));
        assert!(patched.contains("except Exception as _diff_err:"));

        let (second, changed_again) = patch_swebench_eval_diff_source(&patched);
        assert!(!changed_again);
        assert_eq!(second, patched);
    }

    #[test]
    fn safe_swebench_repo_name_matches_ts_slug() {
        assert_eq!(safe_swebench_repo_name("astropy/astropy"), "astropy__astropy");
        assert_eq!(safe_swebench_repo_name("/django/django/"), "django__django");
        assert_eq!(safe_swebench_repo_name("C:\\repos\\foo"), "repos__foo");
    }
}