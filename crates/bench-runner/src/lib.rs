//! Process supervisor for the TypeScript benchmark runner.
//!
//! The supervisor owns the runner child process, the `events.ndjson` tail,
//! cancellation, and the post-run cleanup the plan assigns to this layer
//! (`docs/BENCHMARK_APP_INTEGRATION.md` §7). It has no Tauri dependency: the
//! host passes callbacks for events and exit and does its own database work.
//!
//! Cancellation model: on Windows a GUI-spawned Node child cannot receive a
//! real SIGTERM, so the whole tree is attached to a Job Object and terminated
//! as a unit; other platforms put the child in its own process group and
//! signal the group (SIGTERM, then SIGKILL after a grace period). The
//! runner's own SIGINT/SIGTERM cleanup still covers direct CLI use. Cleanup
//! after a supervisor kill: tree termination → runner exit → `stop.ts`
//! fallback → isolated-home credential files removed.

mod job;
pub mod preflight;

use serde_json::Value;
use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// How often the watch loop polls the child and the event file.
const POLL: Duration = Duration::from_millis(200);
/// Grace period after a cancel signal before forcing the tree down.
const CANCEL_ESCALATE_AFTER: Duration = Duration::from_secs(10);
/// Files the runner keeps in the isolated home only for the run; removed after.
pub const SECRET_FILES: [&str; 2] = [".credentials.yaml", ".anonymous-user-id"];

pub type EventCallback = Arc<dyn Fn(&str, &Value) + Send + Sync + 'static>;
pub type ExitCallback = Arc<dyn Fn(&ExitInfo) + Send + Sync + 'static>;

#[derive(Debug, Clone)]
pub struct ExitInfo {
    pub run_id: String,
    pub code: Option<i32>,
    pub cancelled: bool,
}

/// One runner launch. `args` are the already-decided CLI arguments for the
/// runner script (the supervisor never goes through a shell).
#[derive(Debug, Clone)]
pub struct RunSpec {
    pub run_id: String,
    pub runner_script: PathBuf,
    pub working_dir: PathBuf,
    pub args: Vec<String>,
    /// Artifact directory for this run; `runner.log` and `events.ndjson`
    /// are written inside it.
    pub artifact_dir: PathBuf,
    /// Isolated DSH home; credential files here are removed after the run.
    pub home: PathBuf,
}

#[derive(Debug)]
pub enum Error {
    Unsupported(&'static str),
    Bad(String),
    Launch(String),
    OutsideRoot(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unsupported(what) => write!(f, "unsupported: {what}"),
            Self::Bad(what) => write!(f, "{what}"),
            Self::Launch(what) => write!(f, "launch failed: {what}"),
            Self::OutsideRoot(what) => {
                write!(f, "refusing to touch a path outside the run root: {what}")
            }
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T, E = Error> = std::result::Result<T, E>;

struct Job {
    pid: u32,
    handle: job::Handle,
    cancel: AtomicBool,
    terminated: AtomicBool,
    /// Set once escalation (SIGKILL on unix) has been sent.
    killed: AtomicBool,
    home: PathBuf,
    /// Directory `stop.ts` reads for `meta.json` (the runner writes it).
    spike_dir: PathBuf,
}

#[derive(Clone)]
pub struct Supervisor {
    node: PathBuf,
    stop_script: PathBuf,
    default_runner: PathBuf,
    repo_root: PathBuf,
    jobs: Arc<Mutex<HashMap<String, Arc<Job>>>>,
}

fn env_path(key: &str, default: &str) -> PathBuf {
    std::env::var_os(key)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(default))
}

fn has_runner(root: &Path) -> bool {
    root.join("tools").join("bench").join("run.ts").is_file()
}

fn probe_candidate_root(base: &Path) -> Option<PathBuf> {
    let candidates = [
        base.join("bench-runtime"),
        base.join("resources").join("bench-runtime"),
        base.to_path_buf(),
    ];
    candidates.into_iter().find(|path| has_runner(path))
}

fn walk_ancestors_for_runner(starts: &[PathBuf]) -> Option<PathBuf> {
    for start in starts {
        for ancestor in start.ancestors() {
            if has_runner(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }
    None
}

/// Locate the runtime root that carries `tools/bench/run.ts`.
///
/// Explicit `DSH_BENCH_REPO_ROOT` always wins. In debug builds we prefer
/// walking up from cwd/exe so `tauri dev` uses the live checkout; in release
/// builds we prefer bundled `bench-runtime/` locations from Tauri's resource
/// directory or beside the executable before falling back to ancestor walks.
fn find_repo_root_with_extra(extra_roots: &[PathBuf]) -> Option<PathBuf> {
    if let Ok(value) = std::env::var("DSH_BENCH_REPO_ROOT") {
        if let Some(root) = probe_candidate_root(Path::new(&value)) {
            return Some(root);
        }
    }
    let cwd = std::env::current_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));

    let mut ancestor_starts = Vec::new();
    if let Some(ref dir) = cwd {
        ancestor_starts.push(dir.clone());
    }
    if let Some(ref dir) = exe_dir {
        ancestor_starts.push(dir.clone());
    }

    if cfg!(debug_assertions) {
        if let Some(found) = walk_ancestors_for_runner(&ancestor_starts) {
            return Some(found);
        }
        for root in extra_roots {
            if let Some(found) = probe_candidate_root(root) {
                return Some(found);
            }
        }
        if let Some(ref dir) = exe_dir {
            if let Some(found) = probe_candidate_root(dir) {
                return Some(found);
            }
        }
        None
    } else {
        for root in extra_roots {
            if let Some(found) = probe_candidate_root(root) {
                return Some(found);
            }
        }
        if let Some(ref dir) = exe_dir {
            if let Some(found) = probe_candidate_root(dir) {
                return Some(found);
            }
        }
        walk_ancestors_for_runner(&ancestor_starts)
    }
}

impl Supervisor {
    /// Resolve node/runner/stop-script paths the way the desktop app runs them.
    pub fn from_env() -> Result<Self> {
        Self::from_env_with_extra_roots(&[])
    }

    /// Resolve node/runner/stop-script paths, also probing host-provided
    /// resource directories for a bundled `bench-runtime/`.
    pub fn from_env_with_extra_roots(extra_roots: &[PathBuf]) -> Result<Self> {
        let repo_root = find_repo_root_with_extra(extra_roots).ok_or_else(|| {
            Error::Bad(
                "cannot find tools/bench/run.ts or bench-runtime/tools/bench/run.ts; keep bench-runtime beside the executable or set DSH_BENCH_REPO_ROOT"
                    .to_string(),
            )
        })?;
        Ok(Self {
            node: env_path("DSH_BENCH_NODE", "node"),
            stop_script: repo_root.join("tools/spikes/stop.ts"),
            default_runner: std::env::var_os("DSH_BENCH_RUNNER")
                .map(PathBuf::from)
                .unwrap_or_else(|| repo_root.join("tools/bench/run.ts")),
            repo_root,
            jobs: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    /// Test seam: explicit paths, no environment probing.
    pub fn with_paths(
        node: PathBuf,
        stop_script: PathBuf,
        default_runner: PathBuf,
        repo_root: PathBuf,
    ) -> Self {
        Self {
            node,
            stop_script,
            default_runner,
            repo_root,
            jobs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn runner_script(&self) -> &Path {
        &self.default_runner
    }

    pub fn node_path(&self) -> &Path {
        &self.node
    }

    pub fn stop_script(&self) -> &Path {
        &self.stop_script
    }

    pub fn working_dir(&self) -> &Path {
        &self.repo_root
    }

    pub fn repo_root(&self) -> &Path {
        &self.repo_root
    }

    /// Whether this host can supervise runs. Windows uses Job Objects; other
    /// platforms use a dedicated process group for tree cancellation.
    pub fn available() -> bool {
        true
    }

    pub fn running_count(&self) -> usize {
        self.locked().len()
    }

    fn locked(&self) -> MutexGuard<'_, HashMap<String, Arc<Job>>> {
        self.jobs.lock().expect("supervisor jobs lock")
    }

    /// Spawn the runner and start watching its event file. `on_event` fires
    /// for each complete JSON line in `events.ndjson`; `on_exit` fires once
    /// the child is gone and cleanup is done.
    pub fn start(
        &self,
        spec: &RunSpec,
        on_event: EventCallback,
        on_exit: ExitCallback,
    ) -> Result<u32> {
        std::fs::create_dir_all(&spec.artifact_dir).map_err(|error| {
            Error::Launch(format!("create {}: {error}", spec.artifact_dir.display()))
        })?;
        let log_path = spec.artifact_dir.join("runner.log");
        let stdout = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| Error::Launch(format!("open {}: {error}", log_path.display())))?;
        let stderr = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| Error::Launch(format!("open {}: {error}", log_path.display())))?;

        let mut command = Command::new(&self.node);
        command
            .arg(&spec.runner_script)
            .args(&spec.args)
            .current_dir(&spec.working_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr));
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // The child leads its own process group so cancellation can signal
            // the whole tree; Job Objects are the Windows equivalent.
            command.process_group(0);
        }
        let child = command.spawn().map_err(|error| {
            Error::Launch(format!("spawn {}: {error}", spec.runner_script.display()))
        })?;
        let pid = child.id();
        let handle = job::attach(pid).map_err(Error::Launch)?;

        let job = Arc::new(Job {
            pid,
            handle,
            cancel: AtomicBool::new(false),
            terminated: AtomicBool::new(false),
            killed: AtomicBool::new(false),
            home: spec.home.clone(),
            spike_dir: spec.artifact_dir.join("spike"),
        });
        self.locked().insert(spec.run_id.clone(), Arc::clone(&job));

        let inner = self.clone();
        let run_id = spec.run_id.clone();
        let events_path = spec.artifact_dir.join("events.ndjson");
        let stop_script = self.stop_script.clone();
        let node = self.node.clone();
        std::thread::Builder::new()
            .name(format!("bench-watch-{run_id}"))
            .spawn(move || {
                watch(
                    inner,
                    child,
                    job,
                    &run_id,
                    &events_path,
                    &stop_script,
                    &node,
                    on_event,
                    on_exit,
                )
            })
            .map_err(|error| Error::Launch(format!("watch thread: {error}")))?;
        Ok(pid)
    }

    /// Ask one run to stop. The watch loop terminates the process tree on its
    /// next poll; cleanup and the exit callback follow on that same thread.
    pub fn cancel(&self, run_id: &str) -> Result<()> {
        if let Some(job) = self.locked().get(run_id).cloned() {
            job.cancel.store(true, Ordering::SeqCst);
        }
        Ok(())
    }

    /// Ask every supervised run to stop (app shutdown path).
    pub fn cancel_all(&self) {
        for job in self.locked().values().cloned().collect::<Vec<_>>() {
            job.cancel.store(true, Ordering::SeqCst);
        }
    }

    /// Remove a finished run's artifact directory. Refuses paths outside
    /// `root` so a bad database row cannot make the app delete arbitrary
    /// directories; a missing directory is not an error.
    pub fn delete_artifacts(root: &Path, run_dir: &Path) -> Result<()> {
        let root = root
            .canonicalize()
            .map_err(|error| Error::Bad(format!("{}: {error}", root.display())))?;
        match run_dir.canonicalize() {
            Ok(found) => {
                if !found.starts_with(&root) || found == root {
                    return Err(Error::OutsideRoot(found.display().to_string()));
                }
                std::fs::remove_dir_all(&found)
                    .map_err(|error| Error::Bad(format!("{}: {error}", found.display())))
            }
            Err(_) => Ok(()),
        }
    }
}

/// Tail `events.ndjson`, deliver complete lines, terminate the tree when the
/// cancel flag is set, then run the post-exit cleanup and callbacks.
fn watch(
    supervisor: Supervisor,
    mut child: std::process::Child,
    job: Arc<Job>,
    run_id: &str,
    events_path: &Path,
    stop_script: &Path,
    node: &Path,
    on_event: EventCallback,
    on_exit: ExitCallback,
) {
    let mut offset = 0_u64;
    let mut cancel_started_at: Option<Instant> = None;
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) => {
                drain(events_path, &mut offset, &on_event, run_id);
                if job.cancel.load(Ordering::SeqCst) && !job.terminated.load(Ordering::SeqCst) {
                    job.terminated.store(true, Ordering::SeqCst);
                    cancel_started_at = Some(Instant::now());
                    if let Err(error) = job::terminate(job.handle) {
                        log::warn!("terminate job for {run_id} pid {}: {error}", job.pid);
                    }
                } else if let Some(started_at) = cancel_started_at
                    && started_at.elapsed() > CANCEL_ESCALATE_AFTER
                    && !job.killed.load(Ordering::SeqCst)
                {
                    // The tree ignored the graceful signal; force it down.
                    job.killed.store(true, Ordering::SeqCst);
                    if let Err(error) = job::escalate(job.handle) {
                        log::warn!("escalate job for {run_id} pid {}: {error}", job.pid);
                    }
                }
                std::thread::sleep(POLL);
            }
            Err(error) => {
                log::warn!("watch {}: try_wait failed: {error}", run_id);
                std::thread::sleep(POLL);
            }
        }
    };
    drain(events_path, &mut offset, &on_event, run_id);

    let cancelled = job.cancel.load(Ordering::SeqCst);
    on_exit(&ExitInfo {
        run_id: run_id.to_string(),
        code,
        cancelled,
    });

    cleanup(&job, stop_script, node);
    supervisor.locked().remove(run_id);
    job::close(job.handle);
}

/// Deliver every complete line appended since the last call; a partial line
/// stays unread until its newline lands.
fn drain(events_path: &Path, offset: &mut u64, on_event: &EventCallback, run_id: &str) {
    let Ok(text) = std::fs::read_to_string(events_path) else {
        return;
    };
    let bytes = text.as_bytes();
    if (bytes.len() as u64) < *offset {
        *offset = 0;
    }
    let mut cursor = *offset as usize;
    while let Some(newline) = bytes[cursor..].iter().position(|byte| *byte == b'\n') {
        let line = &text[cursor..cursor + newline];
        cursor += newline + 1;
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(line) {
            Ok(value) => on_event(run_id, &value),
            Err(error) => log::warn!("bench event unreadable: {error}"),
        }
    }
    *offset = cursor as u64;
}

/// Post-exit cleanup: `stop.ts` fallback when the runner did not stop the
/// desktop itself, then the isolated-home credential files.
fn cleanup(job: &Job, stop_script: &Path, node: &Path) {
    if !stop_script.is_file() {
        return;
    }
    let meta = job.spike_dir.join("desktop").join("meta.json");
    if !meta.is_file() {
        return;
    }
    let _ = Command::new(node)
        .arg(stop_script)
        .arg("--name")
        .arg("desktop")
        .env("DSH_RUNS_DIR", &job.spike_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    for name in SECRET_FILES {
        let _ = std::fs::remove_file(job.home.join(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dsh-bench-runner-test-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn probe_candidate_root_finds_bundled_bench_runtime() {
        let base = temp_dir("bundled");
        let run_ts = base.join("bench-runtime/tools/bench/run.ts");
        std::fs::create_dir_all(run_ts.parent().expect("parent")).expect("mkdir");
        std::fs::write(&run_ts, "// stub").expect("write");

        let found = probe_candidate_root(&base);
        assert_eq!(found.as_deref(), Some(base.join("bench-runtime").as_path()));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn probe_candidate_root_finds_direct_repo_layout() {
        let base = temp_dir("direct");
        let run_ts = base.join("tools/bench/run.ts");
        std::fs::create_dir_all(run_ts.parent().expect("parent")).expect("mkdir");
        std::fs::write(&run_ts, "// stub").expect("write");

        let found = probe_candidate_root(&base);
        assert_eq!(found.as_deref(), Some(base.as_path()));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn probe_candidate_root_finds_resources_subdir() {
        let base = temp_dir("resources");
        let run_ts = base.join("resources/bench-runtime/tools/bench/run.ts");
        std::fs::create_dir_all(run_ts.parent().expect("parent")).expect("mkdir");
        std::fs::write(&run_ts, "// stub").expect("write");

        let found = probe_candidate_root(&base);
        assert_eq!(
            found.as_deref(),
            Some(base.join("resources/bench-runtime").as_path())
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
