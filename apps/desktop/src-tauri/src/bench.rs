//! Benchmark glue for the Tauri host.
//!
//! `bench-runner` owns the process, the event tail, and cancellation. This
//! module adds what only the host knows: the window label whose close is on
//! hold, the app-data artifact root, and the emit/finish callbacks the plan
//! assigns to the host layer (`docs/BENCHMARK_APP_INTEGRATION.md` §7).

use app_commands::{BenchmarkRequest, Error as CommandError};
use app_core::QueryManager;
use app_rpc_schema::BenchmarkMirroredSession;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager};

#[derive(Clone)]
pub struct BenchmarkRoot(pub PathBuf);

/// Host-side supervisor state; managed once at setup and cloned into request
/// contexts.
#[derive(Clone, Default)]
pub struct Supervised(pub Arc<SupervisedInner>);

#[derive(Default)]
pub struct SupervisedInner {
    supervisor: Option<bench_runner::Supervisor>,
    app_handle: Option<tauri::AppHandle>,
    /// Window whose close is on hold until supervised runs have finished;
    /// `note_close_requested` fills this, exit callbacks drain it.
    closing: Arc<Mutex<Option<String>>>,
    /// Set by `note_exit_requested`: cancel, then exit once the supervisor is
    /// empty. Distinct from `closing` because there is no window to re-close.
    exit_when_done: Arc<AtomicBool>,
}

impl Supervised {
    pub fn new(supervisor: Option<bench_runner::Supervisor>, app_handle: tauri::AppHandle) -> Self {
        Self(Arc::new(SupervisedInner {
            supervisor,
            app_handle: Some(app_handle),
            closing: Arc::new(Mutex::new(None)),
            exit_when_done: Arc::new(AtomicBool::new(false)),
        }))
    }

    pub fn repo_root(&self) -> Option<PathBuf> {
        self.0
            .supervisor
            .as_ref()
            .map(|supervisor| supervisor.repo_root().to_path_buf())
    }

    pub fn running_count(&self) -> usize {
        self.0
            .supervisor
            .as_ref()
            .map(bench_runner::Supervisor::running_count)
            .unwrap_or(0)
    }

    fn schedule_exit(&self) {
        let state = self.clone();
        std::thread::spawn(move || {
            // The watch loop removes the job after `on_exit` returns, so poll
            // briefly instead of exiting from inside the callback.
            for _ in 0..100 {
                if state.running_count() == 0 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if let Some(handle) = &state.0.app_handle {
                handle.exit(0);
            }
        });
    }
}

fn command_error(context: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError::Runner(format!("{context}: {error}"))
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

pub fn preflight(
    state: &Supervised,
    request: &BenchmarkRequest,
    source_home: &Path,
) -> Result<(), CommandError> {
    let Some(supervisor) = state.0.supervisor.as_ref() else {
        return Err(command_error(
            "preflight",
            "no supervisor is available (node and tools/bench/run.ts must be reachable)",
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
    .map_err(|error| command_error("preflight", error))
}

pub fn start_benchmark(
    state: &Supervised,
    database: &QueryManager,
    run_id: &str,
    request: &BenchmarkRequest,
) -> Result<(), CommandError> {
    let inner = &state.0;
    let Some(supervisor) = inner.supervisor.as_ref() else {
        return Err(command_error(
            "start runner",
            "no supervisor is available (node and tools/bench/run.ts must be reachable)",
        ));
    };
    let root = request
        .artifact_dir
        .parent()
        .unwrap_or(&request.artifact_dir);
    let args = launch_arguments(run_id, request, root);

    let emit_handle = inner.app_handle.clone();
    let on_event: bench_runner::EventCallback =
        Arc::new(move |_run_id: &str, payload: &serde_json::Value| {
            if let Some(handle) = &emit_handle {
                if let Err(error) = handle.emit("bench://event", payload) {
                    log::warn!("emit bench://event: {error}");
                }
            }
        });

    let closing = Arc::clone(&inner.closing);
    let close_handle = inner.app_handle.clone();
    let exit_state = state.clone();
    let finish_database = database.clone();
    let artifact_dir = request.artifact_dir.clone();
    let on_exit: bench_runner::ExitCallback = Arc::new(move |info: &bench_runner::ExitInfo| {
        if let Err(error) = finish_database.finish_benchmark_run(&info.run_id, &artifact_dir) {
            log::warn!("finish benchmark run {}: {error}", info.run_id);
        }
        prune_finished_runs(&finish_database);
        if let Some(handle) = &close_handle {
            let payload = serde_json::json!({
                "kind": "run_finished",
                "runId": info.run_id,
            });
            if let Err(error) = handle.emit("bench://event", payload) {
                log::warn!("emit bench://event run_finished: {error}");
            }
        }
        if let Some(label) = closing.lock().expect("closing lock").take() {
            // The job is still in the supervisor map while `on_exit` runs; a
            // synchronous `window.close()` here would hit the window guard and
            // prevent the close it just requested. Wait until it is removed.
            let close_state = exit_state.clone();
            let handle = close_handle.clone();
            std::thread::spawn(move || {
                for _ in 0..100 {
                    if close_state.running_count() == 0 {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                if let Some(handle) = handle
                    && let Some(window) = handle.webview_windows().get(&label)
                {
                    let _ = window.close();
                }
            });
        }
        if exit_state.0.exit_when_done.load(Ordering::SeqCst) {
            exit_state.schedule_exit();
        }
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
        .map_err(|error| command_error("start runner", error))?;
    database
        .set_benchmark_pid(run_id, pid)
        .map_err(|error| command_error("record runner pid", error))?;
    Ok(())
}

/// Keep at most `bench_settings.retain_runs` finished runs. Artifacts are
/// removed before the row so a failed file deletion leaves the row for the
/// next sweep to retry.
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
            log::warn!("retain run {}: no artifact root recorded", run.id);
            continue;
        };
        let dir = Path::new(&run.artifact_dir);
        match bench_runner::Supervisor::delete_artifacts(Path::new(root), dir) {
            Ok(()) => {
                if let Err(error) = database.delete_benchmark_run(&run.id) {
                    log::warn!("retain run {}: {error}", run.id);
                }
            }
            Err(error) => log::warn!("retain run {}: {error}", run.id),
        }
    }
}

pub fn cancel_benchmark(state: &Supervised, run_id: &str) -> Result<(), CommandError> {
    let Some(supervisor) = state.0.supervisor.as_ref() else {
        return Ok(());
    };
    supervisor
        .cancel(run_id)
        .map_err(|error| command_error("cancel runner", error))
}

/// Run `tools/bench/mirror.ts` against a finished run's artifact directory and
/// report the sessions it copied into the target DSH home. The mirror needs
/// the desktop app closed so its workspace store does not overwrite the merge.
pub fn export_sessions(
    state: &Supervised,
    artifact_dir: &Path,
    target_home: &Path,
) -> Result<Vec<BenchmarkMirroredSession>, CommandError> {
    let supervisor = state
        .0
        .supervisor
        .as_ref()
        .ok_or_else(|| {
            command_error(
                "export session",
                "no supervisor is available (node and tools/bench/mirror.ts must be reachable)",
            )
        })?;
    let script = supervisor
        .repo_root()
        .join("tools")
        .join("bench")
        .join("mirror.ts");
    if !script.is_file() {
        return Err(command_error(
            "export session",
            format!("mirror script is missing: {}", script.display()),
        ));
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
        .map_err(|error| command_error("export session", error))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() {
        // mirror.ts exits 1 when nothing was mirrored; that is a runner-shaped
        // failure, not a crash, so report it as-is.
        let message = if stderr.is_empty() {
            "mirror reported no sessions".to_string()
        } else {
            stderr
        };
        return Err(command_error("export session", message));
    }

    let document: Value =
        serde_json::from_str(&stdout).map_err(|error| command_error("export session", error))?;
    let mirrored = document
        .get("mirrored")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(
        mirrored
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
            .collect::<Vec<_>>(),
    )
}

/// True means "prevent this close": a supervised run is still alive, so the
/// window waits until cancellation (and its cleanup) has finished.
pub fn note_close_requested(state: &Supervised, window: &tauri::Window) -> bool {
    let Some(supervisor) = state.0.supervisor.as_ref() else {
        return false;
    };
    if supervisor.running_count() == 0 {
        return false;
    }
    *state.0.closing.lock().expect("closing lock") = Some(window.label().to_string());
    supervisor.cancel_all();
    true
}

/// True means "prevent this exit": cancel the run(s) and exit again from the
/// supervisor's exit callback once cleanup has finished.
pub fn note_exit_requested(state: &Supervised) -> bool {
    let Some(supervisor) = state.0.supervisor.as_ref() else {
        return false;
    };
    if supervisor.running_count() == 0 {
        return false;
    }
    state.0.exit_when_done.store(true, Ordering::SeqCst);
    supervisor.cancel_all();
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_request(plugins: Option<Vec<String>>) -> BenchmarkRequest {
        BenchmarkRequest {
            task_ids: vec!["csv-sum".to_string()],
            preset: None,
            plugins,
            source_home: None,
            timeout_ms: None,
            minimize: true,
            concurrency: 1,
            retries: 0,
            rerun: false,
            artifact_dir: PathBuf::from("target/bench-desktop/run-1"),
            runner_path: None,
            dsh_exe: None,
            suite: None,
            dataset_path: None,
            swebench_dataset: None,
            swebench_python: None,
            no_grade: false,
        }
    }

    #[test]
    fn launch_arguments_emits_swebench_flags() {
        let mut request = sample_request(Some(vec!["dsh-ops".to_string()]));
        request.suite = Some("swebench".to_string());
        request.dataset_path = Some(PathBuf::from("target/experiments/data/sample.jsonl"));
        request.swebench_dataset = Some("SWE-bench/SWE-bench_Lite".to_string());
        request.swebench_python = Some(PathBuf::from("target/swebench-venv/Scripts/python.exe"));
        request.no_grade = true;
        let args = launch_arguments("run-swe", &request, Path::new("root"));
        assert!(args.windows(2).any(|w| w == ["--suite", "swebench"]));
        assert!(
            args.windows(2)
                .any(|w| w == ["--data", "target/experiments/data/sample.jsonl"])
        );
        assert!(
            args.windows(2)
                .any(|w| w == ["--swebench-dataset", "SWE-bench/SWE-bench_Lite"])
        );
        assert!(
            args.windows(2)
                .any(|w| w == ["--swebench-python", "target/swebench-venv/Scripts/python.exe"])
        );
        assert!(args.contains(&"--no-grade".to_string()));
    }

    #[test]
    fn launch_arguments_passes_no_plugins_for_empty_list() {
        let args = launch_arguments("run-1", &sample_request(Some(vec![])), Path::new("root"));
        assert!(args.contains(&"--no-plugins".to_string()));
        assert!(!args.contains(&"--plugins".to_string()));
    }

    #[test]
    fn launch_arguments_passes_plugins_list() {
        let args = launch_arguments(
            "run-1",
            &sample_request(Some(vec!["dsh-ops".to_string(), "dsh-live-compact".to_string()])),
            Path::new("root"),
        );
        let idx = args.iter().position(|a| a == "--plugins").expect("--plugins flag");
        assert_eq!(args.get(idx + 1).map(String::as_str), Some("dsh-ops,dsh-live-compact"));
        assert!(!args.contains(&"--no-plugins".to_string()));
    }

    #[test]
    fn launch_arguments_omits_plugin_flags_when_none() {
        let args = launch_arguments("run-1", &sample_request(None), Path::new("root"));
        assert!(!args.contains(&"--no-plugins".to_string()));
        assert!(!args.contains(&"--plugins".to_string()));
    }
}
