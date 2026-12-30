//! Headless `app_commands::Host` implementation for standalone CLI / stdio MCP usage.

use app_commands::{BenchmarkRequest, Error as CommandError, Host};
use app_core::{ModelPayload, QueryManager};
use app_rpc_schema::BenchmarkMirroredSession;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, mpsc};

#[derive(Clone)]
pub struct HeadlessHost {
    database: QueryManager,
    config_root: PathBuf,
    benchmark_root: PathBuf,
    supervisor: Option<bench_runner::Supervisor>,
    app_version: String,
    // Keep receiver alive in a drain thread so model writes never block.
    _drain: Arc<()>,
}

impl HeadlessHost {
    pub fn from_env() -> Result<Self, CommandError> {
        let config_root = app_core::default_config_root()?;
        std::fs::create_dir_all(&config_root)
            .map_err(|e| CommandError::Runner(format!("create config root: {e}")))?;
        let benchmark_root = default_benchmark_root();
        std::fs::create_dir_all(&benchmark_root)
            .map_err(|e| CommandError::Runner(format!("create benchmark root: {e}")))?;
        let supervisor = bench_runner::Supervisor::from_env().ok();
        Self::new(config_root, benchmark_root, supervisor)
    }

    pub fn new(
        config_root: PathBuf,
        benchmark_root: PathBuf,
        supervisor: Option<bench_runner::Supervisor>,
    ) -> Result<Self, CommandError> {
        let (tx, rx) = mpsc::channel::<ModelPayload>();
        std::thread::Builder::new()
            .name("dsh-mcp-events-drain".to_string())
            .spawn(move || {
                while rx.recv().is_ok() {}
            })
            .ok();
        let database = QueryManager::new(config_root.clone(), tx);
        database.bootstrap()?;
        Ok(Self {
            database,
            config_root,
            benchmark_root,
            supervisor,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            _drain: Arc::new(()),
        })
    }
}

/// Match Tauri's `data_dir()/tranquillitatis-lab/dsh-benchmark/bench/runs`, with
/// `DSH_BENCHMARK_DATA_DIR` override.
fn default_benchmark_root() -> PathBuf {
    if let Some(dir) = std::env::var_os("DSH_BENCHMARK_DATA_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir).join("bench").join("runs");
    }
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir());
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join("Library").join("Application Support"))
        .unwrap_or_else(|| std::env::temp_dir());
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let base = std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share"))
        })
        .unwrap_or_else(|| std::env::temp_dir());
    base.join("tranquillitatis-lab")
        .join("dsh-benchmark")
        .join("bench")
        .join("runs")
}

fn launch_arguments(run_id: &str, request: &BenchmarkRequest, root: &Path) -> Vec<String> {
    let mut args = vec![
        "--root".to_string(),
        root.to_string_lossy().into_owned(),
        "--run-id".to_string(),
        run_id.to_string(),
        "--tasks".to_string(),
        request.task_ids.join(","),
    ];
    if let Some(preset) = &request.preset {
        args.push("--preset".to_string());
        args.push(preset.clone());
    }
    if let Some(plugins) = &request.plugins {
        if plugins.is_empty() {
            args.push("--no-plugins".to_string());
        } else {
            args.push("--plugins".to_string());
            args.push(plugins.join(","));
        }
    }
    if let Some(source_home) = &request.source_home {
        args.push("--source-home".to_string());
        args.push(source_home.clone());
    }
    if let Some(timeout_ms) = request.timeout_ms {
        args.push("--timeout".to_string());
        args.push(timeout_ms.div_ceil(1_000).max(1).to_string());
    }
    if !request.minimize {
        args.push("--no-minimize".to_string());
    }
    if request.concurrency > 1 {
        args.push("--concurrency".to_string());
        args.push(request.concurrency.to_string());
    }
    if request.retries > 0 {
        args.push("--retries".to_string());
        args.push(request.retries.to_string());
    }
    if request.rerun {
        args.push("--rerun".to_string());
    }
    if let Some(exe) = &request.dsh_exe {
        args.push("--exe".to_string());
        args.push(exe.to_string_lossy().into_owned());
    }
    if request.suite.as_deref() == Some("swebench") {
        args.push("--suite".to_string());
        args.push("swebench".to_string());
        if let Some(data_path) = &request.dataset_path {
            args.push("--data".to_string());
            args.push(data_path.to_string_lossy().into_owned());
        }
        if let Some(dataset) = &request.swebench_dataset {
            args.push("--swebench-dataset".to_string());
            args.push(dataset.clone());
        }
        if let Some(python) = &request.swebench_python {
            args.push("--swebench-python".to_string());
            args.push(python.to_string_lossy().into_owned());
        }
        if request.no_grade {
            args.push("--no-grade".to_string());
        }
    }
    args
}

fn prune_finished_runs(database: &QueryManager) {
    let Ok(settings) = database.get_benchmark_settings() else {
        return;
    };
    if settings.retain_runs == 0 {
        return;
    }
    let Ok(victims) = app_commands::benchmark_runs_to_prune(database, settings.retain_runs) else {
        return;
    };
    for run in victims {
        let Some(root) = run.artifact_root.as_deref() else {
            continue;
        };
        let dir = Path::new(&run.artifact_dir);
        if bench_runner::Supervisor::delete_artifacts(Path::new(root), dir).is_ok() {
            let _ = database.delete_benchmark_run(&run.id);
        }
    }
}

impl Host for HeadlessHost {
    fn db(&self) -> &QueryManager {
        &self.database
    }

    fn client_id(&self) -> &str {
        "mcp-headless"
    }

    fn app_version(&self) -> String {
        self.app_version.clone()
    }

    fn config_root(&self) -> &Path {
        &self.config_root
    }

    fn benchmark_root(&self) -> PathBuf {
        self.benchmark_root.clone()
    }

    fn benchmark_repo_root(&self) -> Option<PathBuf> {
        self.supervisor
            .as_ref()
            .map(|s| s.repo_root().to_path_buf())
    }

    fn check_benchmark(
        &self,
        request: &BenchmarkRequest,
        source_home: &Path,
    ) -> Result<(), CommandError> {
        let Some(supervisor) = self.supervisor.as_ref() else {
            return Err(CommandError::Runner(
                "preflight: no supervisor is available (node and tools/bench/run.ts must be reachable)".to_string(),
            ));
        };
        let runner = request
            .runner_path
            .as_deref()
            .unwrap_or_else(|| supervisor.runner_script());
        bench_runner::preflight::check(
            supervisor.node_path(),
            runner,
            supervisor.stop_script(),
            source_home,
            request.dsh_exe.as_deref(),
        )
        .map(|_| ())
        .map_err(|e| CommandError::Runner(format!("preflight: {e}")))
    }

    fn start_benchmark(
        &self,
        run_id: &str,
        request: &BenchmarkRequest,
    ) -> Result<(), CommandError> {
        let Some(supervisor) = self.supervisor.as_ref() else {
            return Err(CommandError::Runner(
                "start runner: no supervisor is available (node and tools/bench/run.ts must be reachable)".to_string(),
            ));
        };
        let root = request
            .artifact_dir
            .parent()
            .unwrap_or(&request.artifact_dir);
        let args = launch_arguments(run_id, request, root);
        let on_event: bench_runner::EventCallback = Arc::new(|_run_id, _payload| {});
        let finish_db = self.database.clone();
        let artifact_dir = request.artifact_dir.clone();
        let on_exit: bench_runner::ExitCallback = Arc::new(move |info: &bench_runner::ExitInfo| {
            if let Err(error) = finish_db.finish_benchmark_run(&info.run_id, &artifact_dir) {
                log::warn!("finish benchmark run {}: {error}", info.run_id);
            }
            prune_finished_runs(&finish_db);
        });
        let spec = bench_runner::RunSpec {
            run_id: run_id.to_string(),
            runner_script: request
                .runner_path
                .clone()
                .unwrap_or_else(|| supervisor.runner_script().to_path_buf()),
            working_dir: supervisor.working_dir().to_path_buf(),
            args,
            artifact_dir: request.artifact_dir.clone(),
            home: request.artifact_dir.join("home"),
        };
        let pid = supervisor
            .start(&spec, on_event, on_exit)
            .map_err(|e| CommandError::Runner(format!("start runner: {e}")))?;
        self.database
            .set_benchmark_pid(run_id, pid)
            .map_err(|e| CommandError::Runner(format!("record runner pid: {e}")))?;
        Ok(())
    }

    fn cancel_benchmark(&self, run_id: &str) -> Result<(), CommandError> {
        let Some(supervisor) = self.supervisor.as_ref() else {
            return Ok(());
        };
        supervisor
            .cancel(run_id)
            .map_err(|e| CommandError::Runner(format!("cancel runner: {e}")))
    }

    fn delete_benchmark_artifacts(
        &self,
        root: &Path,
        dir: &Path,
    ) -> Result<(), CommandError> {
        bench_runner::Supervisor::delete_artifacts(root, dir)
            .map_err(|e| CommandError::Runner(e.to_string()))
    }

    fn export_benchmark_sessions(
        &self,
        artifact_dir: &Path,
        target_home: &Path,
    ) -> Result<Vec<BenchmarkMirroredSession>, CommandError> {
        let supervisor = self.supervisor.as_ref().ok_or_else(|| {
            CommandError::Runner(
                "export session: no supervisor is available (node and tools/bench/mirror.ts must be reachable)".to_string(),
            )
        })?;
        let script = supervisor
            .repo_root()
            .join("tools")
            .join("bench")
            .join("mirror.ts");
        if !script.is_file() {
            return Err(CommandError::Runner(format!(
                "export session: mirror script is missing: {}",
                script.display()
            )));
        }
        let output = Command::new(supervisor.node_path())
            .arg(&script)
            .arg("--sweep")
            .arg(artifact_dir)
            .arg("--home")
            .arg(target_home)
            .arg("--json")
            .current_dir(supervisor.working_dir())
            .stdin(Stdio::null())
            .output()
            .map_err(|e| CommandError::Runner(format!("export session: {e}")))?;
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if !output.status.success() {
            let msg = if stderr.is_empty() {
                "mirror reported no sessions".to_string()
            } else {
                stderr
            };
            return Err(CommandError::Runner(format!("export session: {msg}")));
        }
        let document: Value = serde_json::from_str(&stdout)
            .map_err(|e| CommandError::Runner(format!("export session: {e}")))?;
        let mirrored = document
            .get("mirrored")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(mirrored
            .into_iter()
            .filter_map(|item| {
                Some(BenchmarkMirroredSession {
                    task_id: item.get("taskId")?.as_str()?.to_string(),
                    session_id: item.get("sessionId")?.as_str()?.to_string(),
                    slug: item.get("slug")?.as_str()?.to_string(),
                    workspace: item.get("workspace")?.as_str()?.to_string(),
                    workspace_id: item.get("workspaceId")?.as_str()?.to_string(),
                    title: item.get("title")?.as_str()?.to_string(),
                    new_workspace: item.get("newWorkspace")?.as_bool().unwrap_or(false),
                    session_copied: item.get("sessionCopied")?.as_bool().unwrap_or(false),
                    cache_copied: item.get("cacheCopied")?.as_bool().unwrap_or(false),
                })
            })
            .collect())
    }
}
