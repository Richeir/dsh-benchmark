//! Benchmark run persistence and summary import.
//!
//! The heavy artifacts (session files, transcripts, event logs) stay on disk;
//! one JSON document per run under the configuration root holds the run/task
//! metadata the app lists and opens. Process supervision lives in the Tauri
//! host; this module only stores and reads.

use crate::db::{
    Error, QueryManager, Result, bench_settings_path, read_document, utc_now, write_document,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use ts_rs::TS;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkCheck {
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub check_type: String,
    pub path: Option<String>,
    pub passed: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkVerify {
    pub passed: bool,
    pub checks: Vec<BenchmarkCheck>,
}

impl Default for BenchmarkVerify {
    fn default() -> Self {
        Self {
            passed: false,
            checks: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRun {
    pub id: String,
    pub status: String,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub dataset_path: Option<String>,
    #[serde(default)]
    pub swebench_dataset: Option<String>,
    #[serde(default)]
    pub swebench_python: Option<String>,
    #[serde(default)]
    pub no_grade: bool,
    pub task_ids: Vec<String>,
    pub preset: Option<String>,
    pub source_home: Option<String>,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub app_version: Option<String>,
    pub dsh_build: Option<String>,
    pub profile_patch_sha: Option<String>,
    pub profile_cordis_sha: Option<String>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub elapsed_ms: Option<i32>,
    pub total_tasks: i32,
    pub passed: i32,
    pub failed: i32,
    pub cancelled: bool,
    pub artifact_dir: String,
    pub artifact_root: Option<String>,
    pub error: Option<String>,
}

/// App-level benchmark defaults. Secrets never live here: `source_home` points
/// at the DSH home whose `.credentials.yaml` the runner copies into the
/// throwaway run home and removes afterwards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSettings {
    pub source_home: Option<String>,
    pub dsh_exe: Option<String>,
    pub runner_path: Option<String>,
    pub artifact_root: Option<String>,
    pub default_preset: Option<String>,
    pub default_timeout_ms: Option<u32>,
    /// Finished runs kept after a sweep. `0` disables pruning.
    pub retain_runs: u32,
}

impl Default for BenchmarkSettings {
    fn default() -> Self {
        Self {
            source_home: None,
            dsh_exe: None,
            runner_path: None,
            artifact_root: None,
            default_preset: None,
            default_timeout_ms: None,
            retain_runs: 10,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkTask {
    pub run_id: String,
    pub task_id: String,
    pub title: String,
    pub prompt: String,
    pub workspace: String,
    pub workspace_title: String,
    pub fixture_sha256: String,
    pub transcript_path: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub elapsed_ms: i32,
    pub completed: bool,
    pub timed_out: bool,
    pub cancelled: bool,
    pub workspace_cwd_matches: bool,
    pub ok: bool,
    pub turns: i32,
    pub steps: i32,
    pub tool_calls: i32,
    #[serde(default)]
    pub tool_calls_by_name: std::collections::BTreeMap<String, i32>,
    pub input_tokens: i32,
    pub output_tokens: i32,
    pub cache_read_tokens: i32,
    pub total_tokens: i32,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub preset: Option<String>,
    pub session_path: Option<String>,
    pub session_cwd: Option<String>,
    pub verify: BenchmarkVerify,
    pub error: Option<String>,
    /// How many of the planned attempts passed.
    pub passed_count: i32,
    /// Per-attempt verdicts; empty for legacy runs imported before attempts.
    #[serde(default)]
    pub attempts: Vec<BenchmarkAttempt>,
}

/// One attempt of a repeated task run; the aggregate fields above describe
/// the last attempt, while `ok` requires every attempt to pass.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkAttempt {
    pub attempt: i32,
    pub ok: bool,
    pub completed: bool,
    pub timed_out: bool,
    pub cancelled: bool,
    pub elapsed_ms: i32,
    pub total_tokens: i32,
    pub transcript_path: String,
    pub session_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummaryDoc {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    passed: i32,
    #[serde(default)]
    failed: i32,
    #[serde(default)]
    cancelled: bool,
    finished_at: Option<String>,
    error: Option<String>,
    #[serde(default)]
    tasks: Vec<SummaryTask>,
    app: Option<SummaryApp>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummaryApp {
    app_version: Option<String>,
    dsh_build_commit: Option<String>,
    profile_patch_sha256: Option<String>,
    profile_cordis_sha256: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummaryTask {
    task_id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    workspace: String,
    #[serde(default)]
    workspace_title: String,
    #[serde(default)]
    fixture_sha256: String,
    #[serde(default)]
    transcript_path: String,
    started_at: Option<String>,
    finished_at: Option<String>,
    #[serde(default)]
    elapsed_ms: i32,
    #[serde(default)]
    completed: bool,
    #[serde(default)]
    timed_out: bool,
    #[serde(default)]
    cancelled: bool,
    #[serde(default)]
    workspace_cwd_matches: bool,
    #[serde(default)]
    ok: bool,
    session: Option<SummarySession>,
    #[serde(default)]
    verify: BenchmarkVerify,
    error: Option<String>,
    #[serde(default)]
    attempts: Vec<SummaryAttempt>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummaryAttempt {
    #[serde(default)]
    attempt: i32,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    completed: bool,
    #[serde(default)]
    timed_out: bool,
    #[serde(default)]
    cancelled: bool,
    #[serde(default)]
    elapsed_ms: i32,
    session: Option<SummarySession>,
    #[serde(default)]
    transcript_path: String,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummarySession {
    path: Option<String>,
    cwd: Option<String>,
    agent_preset: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    #[serde(default)]
    turns: i32,
    #[serde(default)]
    steps: i32,
    #[serde(default)]
    tool_calls: i32,
    #[serde(default)]
    tool_calls_by_name: std::collections::BTreeMap<String, i32>,
    #[serde(default)]
    input_tokens: i32,
    #[serde(default)]
    output_tokens: i32,
    #[serde(default)]
    cache_read_tokens: i32,
    #[serde(default)]
    total_tokens: i32,
}

/// One run and its task rows, stored as a single JSON document.
#[derive(Serialize, Deserialize)]
struct RunDoc {
    #[serde(flatten)]
    run: BenchmarkRun,
    #[serde(default)]
    runner_pid: Option<i64>,
    #[serde(default)]
    summary_json: Option<String>,
    #[serde(default)]
    tasks: Vec<BenchmarkTask>,
}

fn run_file(root: &Path, run_id: &str) -> PathBuf {
    root.join("bench-runs").join(format!("{run_id}.json"))
}

/// Visit every stored run document; a missing directory or non-JSON leftover
/// is skipped.
fn each_run_doc<F>(root: &Path, mut function: F) -> Result<()>
where
    F: FnMut(&Path, &mut RunDoc) -> Result<()>,
{
    let entries = match std::fs::read_dir(root.join("bench-runs")) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(Error::Io(error)),
    };
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Some(mut doc) = read_document::<RunDoc>(&path)? else {
            continue;
        };
        function(&path, &mut doc)?;
    }
    Ok(())
}

fn log_tail(artifact_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(artifact_dir.join("runner.log")).ok()?;
    let tail: String = text
        .chars()
        .rev()
        .take(2_000)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    Some(tail.trim().to_string()).filter(|value| !value.is_empty())
}

/// Mark a run failed. `preserve_finished_at` keeps an earlier finish time
/// (stale-run recovery) instead of stamping now.
fn fail_run(doc: &mut RunDoc, message: &str, preserve_finished_at: bool) {
    doc.run.status = "failed".to_string();
    doc.run.error = Some(message.to_string());
    if !preserve_finished_at || doc.run.finished_at.is_none() {
        doc.run.finished_at = Some(utc_now());
    }
}

/// Optional dataset metadata persisted alongside a benchmark run.
#[derive(Debug, Clone, Default)]
pub struct BenchmarkRunMeta {
    pub suite: Option<String>,
    pub dataset_path: Option<String>,
    pub swebench_dataset: Option<String>,
    pub swebench_python: Option<String>,
    pub no_grade: bool,
}

impl QueryManager {
    fn load_run(&self, run_id: &str) -> Result<Option<RunDoc>> {
        read_document(&run_file(self.root(), run_id))
    }

    fn save_run(&self, run_id: &str, doc: &RunDoc) -> Result<()> {
        write_document(&run_file(self.root(), run_id), doc)
    }

    pub fn create_benchmark_run(
        &self,
        run_id: &str,
        artifact_root: &Path,
        artifact_dir: &Path,
        source_home: Option<&str>,
        preset: Option<&str>,
        task_ids: &[String],
    ) -> Result<BenchmarkRun> {
        self.create_benchmark_run_with_meta(
            run_id,
            artifact_root,
            artifact_dir,
            source_home,
            preset,
            task_ids,
            BenchmarkRunMeta::default(),
        )
    }

    pub fn create_benchmark_run_with_meta(
        &self,
        run_id: &str,
        artifact_root: &Path,
        artifact_dir: &Path,
        source_home: Option<&str>,
        preset: Option<&str>,
        task_ids: &[String],
        meta: BenchmarkRunMeta,
    ) -> Result<BenchmarkRun> {
        let _lock = self.lock();
        let run = BenchmarkRun {
            id: run_id.to_string(),
            status: "running".to_string(),
            suite: meta.suite,
            dataset_path: meta.dataset_path,
            swebench_dataset: meta.swebench_dataset,
            swebench_python: meta.swebench_python,
            no_grade: meta.no_grade,
            task_ids: task_ids.to_vec(),
            preset: preset.map(str::to_string),
            source_home: source_home.map(str::to_string),
            model: None,
            provider: None,
            app_version: None,
            dsh_build: None,
            profile_patch_sha: None,
            profile_cordis_sha: None,
            started_at: Some(utc_now()),
            finished_at: None,
            elapsed_ms: None,
            total_tasks: task_ids.len() as i32,
            passed: 0,
            failed: 0,
            cancelled: false,
            artifact_dir: artifact_dir.to_string_lossy().into_owned(),
            artifact_root: Some(artifact_root.to_string_lossy().into_owned()),
            error: None,
        };
        self.save_run(
            run_id,
            &RunDoc {
                run: run.clone(),
                runner_pid: None,
                summary_json: None,
                tasks: Vec::new(),
            },
        )?;
        Ok(run)
    }

    pub fn get_benchmark_settings(&self) -> Result<BenchmarkSettings> {
        let _lock = self.lock();
        Ok(read_document(&bench_settings_path(self.root()))?.unwrap_or_default())
    }

    pub fn set_benchmark_settings(&self, settings: BenchmarkSettings) -> Result<BenchmarkSettings> {
        let _lock = self.lock();
        write_document(&bench_settings_path(self.root()), &settings)?;
        Ok(settings)
    }

    pub fn set_benchmark_pid(&self, run_id: &str, pid: u32) -> Result<()> {
        let _lock = self.lock();
        let Some(mut doc) = self.load_run(run_id)? else {
            return Ok(());
        };
        doc.runner_pid = Some(pid as i64);
        self.save_run(run_id, &doc)
    }

    pub fn list_benchmark_runs(&self) -> Result<Vec<BenchmarkRun>> {
        let _lock = self.lock();
        let mut runs = Vec::new();
        each_run_doc(self.root(), |_path, doc| {
            runs.push(doc.run.clone());
            Ok(())
        })?;
        runs.sort_by(|left, right| {
            right
                .started_at
                .cmp(&left.started_at)
                .then_with(|| right.id.cmp(&left.id))
        });
        Ok(runs)
    }

    pub fn get_benchmark_run(&self, run_id: &str) -> Result<Option<BenchmarkRun>> {
        let _lock = self.lock();
        Ok(self.load_run(run_id)?.map(|doc| doc.run))
    }

    pub fn list_benchmark_tasks(&self, run_id: &str) -> Result<Vec<BenchmarkTask>> {
        let _lock = self.lock();
        let mut tasks = self.load_run(run_id)?.map(|doc| doc.tasks).unwrap_or_default();
        for task in &mut tasks {
            if task.tool_calls_by_name.is_empty() && !task.transcript_path.is_empty() {
                let extracted = extract_tool_calls_from_transcript(Path::new(&task.transcript_path));
                if !extracted.is_empty() {
                    task.tool_calls_by_name = extracted;
                }
            }
        }
        tasks.sort_by(|left, right| left.task_id.cmp(&right.task_id));
        Ok(tasks)
    }

    pub fn finish_benchmark_run(&self, run_id: &str, artifact_dir: &Path) -> Result<BenchmarkRun> {
        let _lock = self.lock();
        let summary_text = std::fs::read_to_string(artifact_dir.join("summary.json")).ok();
        let Some(summary_text) = summary_text else {
            let mut doc = self
                .load_run(run_id)?
                .ok_or_else(|| Error::NotFound(run_id.to_string()))?;
            let disk_tasks = load_task_results_from_disk(artifact_dir, run_id);
            if !disk_tasks.is_empty() {
                let merged = merge_tasks(doc.tasks, disk_tasks, &mut doc.run.task_ids);
                doc.run.total_tasks = doc.run.task_ids.len().max(merged.len()) as i32;
                doc.run.passed = merged.iter().filter(|task| task.ok).count() as i32;
                doc.run.failed = merged.iter().filter(|task| !task.ok).count() as i32;
                doc.run.elapsed_ms = Some(merged.iter().map(|task| task.elapsed_ms).sum());
                doc.tasks = merged;
            }
            if doc.run.status == "cancelled" {
                self.save_run(run_id, &doc)?;
                return Ok(doc.run);
            }
            let message = log_tail(artifact_dir)
                .unwrap_or_else(|| "runner produced no summary.json".to_string());
            fail_run(&mut doc, &message, false);
            self.save_run(run_id, &doc)?;
            return Ok(doc.run);
        };

        let doc: SummaryDoc = match serde_json::from_str(&summary_text) {
            Ok(doc) => doc,
            Err(error) => {
                let message = format!("summary.json is invalid: {error}");
                let mut run_doc = self
                    .load_run(run_id)?
                    .ok_or_else(|| Error::NotFound(run_id.to_string()))?;
                fail_run(&mut run_doc, &message, false);
                self.save_run(run_id, &run_doc)?;
                return Ok(run_doc.run);
            }
        };

        let mut run_doc = self
            .load_run(run_id)?
            .ok_or_else(|| Error::NotFound(run_id.to_string()))?;
        let current = run_doc.run.status.clone();
        let finished_at = doc.finished_at.clone().unwrap_or_else(utc_now);
        let first_session = doc.tasks.iter().find_map(|task| task.session.as_ref());

        let new_tasks: Vec<BenchmarkTask> = doc
            .tasks
            .iter()
            .map(|task| summary_task_to_benchmark_task(run_id, task))
            .collect();

        // Merge newly imported tasks into existing tasks so in-place single-task reruns
        // preserve all untouched sibling task results.
        let merged = merge_tasks(run_doc.tasks, new_tasks, &mut run_doc.run.task_ids);

        let passed = merged.iter().filter(|task| task.ok).count() as i32;
        let failed = merged.iter().filter(|task| !task.ok).count() as i32;
        let total_tasks = run_doc.run.task_ids.len().max(merged.len()) as i32;
        let cancelled = doc.cancelled || current == "cancelled";
        let status = if cancelled {
            "cancelled"
        } else if merged.len() as i32 >= total_tasks && failed == 0 && doc.error.is_none() {
            "completed"
        } else {
            "failed"
        };

        run_doc.run.status = status.to_string();
        run_doc.run.finished_at = Some(finished_at);
        run_doc.run.elapsed_ms = Some(merged.iter().map(|task| task.elapsed_ms).sum());
        run_doc.run.total_tasks = total_tasks;
        run_doc.run.passed = passed;
        run_doc.run.failed = failed;
        run_doc.run.cancelled = cancelled;
        if let Some(model) = first_session.and_then(|session| session.model.clone()) {
            run_doc.run.model = Some(model);
        }
        if let Some(provider) = first_session.and_then(|session| session.provider.clone()) {
            run_doc.run.provider = Some(provider);
        }
        if let Some(app_version) = doc.app.as_ref().and_then(|app| app.app_version.clone()) {
            run_doc.run.app_version = Some(app_version);
        }
        if let Some(dsh_build) = doc.app.as_ref().and_then(|app| app.dsh_build_commit.clone()) {
            run_doc.run.dsh_build = Some(dsh_build);
        }
        if let Some(patch_sha) = doc
            .app
            .as_ref()
            .and_then(|app| app.profile_patch_sha256.clone())
        {
            run_doc.run.profile_patch_sha = Some(patch_sha);
        }
        if let Some(cordis_sha) = doc
            .app
            .as_ref()
            .and_then(|app| app.profile_cordis_sha256.clone())
        {
            run_doc.run.profile_cordis_sha = Some(cordis_sha);
        }
        run_doc.summary_json = Some(summary_text);
        run_doc.run.error = doc.error.clone();
        run_doc.tasks = merged;
        self.save_run(run_id, &run_doc)?;

        Ok(run_doc.run)
    }

    /// Re-open an existing run session so a single task can be rerun in-place
    /// without discarding sibling task results or creating a new run entry.
    pub fn reopen_benchmark_run_for_task(
        &self,
        run_id: &str,
        task_id: &str,
    ) -> Result<BenchmarkRun> {
        let _lock = self.lock();
        let mut doc = self
            .load_run(run_id)?
            .ok_or_else(|| Error::NotFound(run_id.to_string()))?;
        if doc.run.status == "running" {
            return Err(Error::Validation("该运行正在进行中".to_string()));
        }
        let artifact_dir = Path::new(&doc.run.artifact_dir).to_path_buf();
        let disk_tasks: Vec<BenchmarkTask> = load_task_results_from_disk(&artifact_dir, run_id)
            .into_iter()
            .filter(|task| task.task_id != task_id)
            .collect();
        if !disk_tasks.is_empty() {
            doc.tasks = merge_tasks(doc.tasks, disk_tasks, &mut doc.run.task_ids);
        }
        doc.tasks.retain(|task| task.task_id != task_id);
        if !doc.run.task_ids.iter().any(|id| id == task_id) {
            doc.run.task_ids.push(task_id.to_string());
        }
        doc.run.status = "running".to_string();
        doc.run.finished_at = None;
        doc.run.cancelled = false;
        doc.run.error = None;
        doc.run.total_tasks = doc.run.task_ids.len() as i32;
        doc.run.passed = doc.tasks.iter().filter(|task| task.ok).count() as i32;
        doc.run.failed = doc.tasks.iter().filter(|task| !task.ok).count() as i32;
        self.save_run(run_id, &doc)?;
        Ok(doc.run)
    }

    pub fn mark_benchmark_cancelled(&self, run_id: &str, message: &str) -> Result<()> {
        let _lock = self.lock();
        let Some(mut doc) = self.load_run(run_id)? else {
            return Ok(());
        };
        if doc.run.status != "running" {
            return Ok(());
        }
        doc.run.status = "cancelled".to_string();
        doc.run.cancelled = true;
        doc.run.error = Some(message.to_string());
        if doc.run.finished_at.is_none() {
            doc.run.finished_at = Some(utc_now());
        }
        self.save_run(run_id, &doc)
    }

    pub fn fail_benchmark_run(&self, run_id: &str, message: &str) -> Result<()> {
        let _lock = self.lock();
        let Some(mut doc) = self.load_run(run_id)? else {
            return Ok(());
        };
        fail_run(&mut doc, message, false);
        self.save_run(run_id, &doc)
    }

    /// Runs left in `running` by a previous app process have no supervisor anymore.
    pub fn fail_stale_benchmark_runs(&self, message: &str) -> Result<usize> {
        let _lock = self.lock();
        let mut count = 0;
        each_run_doc(self.root(), |path, doc| {
            if doc.run.status != "running" {
                return Ok(());
            }
            fail_run(doc, message, true);
            write_document(path, doc)?;
            count += 1;
            Ok(())
        })?;
        Ok(count)
    }

    pub fn delete_benchmark_run(&self, run_id: &str) -> Result<Option<String>> {
        let _lock = self.lock();
        let Some(doc) = self.load_run(run_id)? else {
            return Ok(None);
        };
        let artifact = doc.run.artifact_dir.clone();
        std::fs::remove_file(run_file(self.root(), run_id))?;
        Ok(Some(artifact))
    }
}

fn summary_task_to_benchmark_task(run_id: &str, task: &SummaryTask) -> BenchmarkTask {
    let session = task.session.as_ref();
    let attempts: Vec<BenchmarkAttempt> = task
        .attempts
        .iter()
        .map(|attempt| BenchmarkAttempt {
            attempt: attempt.attempt,
            ok: attempt.ok,
            completed: attempt.completed,
            timed_out: attempt.timed_out,
            cancelled: attempt.cancelled,
            elapsed_ms: attempt.elapsed_ms,
            total_tokens: attempt
                .session
                .as_ref()
                .map(|summary| summary.total_tokens)
                .unwrap_or(0),
            transcript_path: attempt.transcript_path.clone(),
            session_path: attempt
                .session
                .as_ref()
                .and_then(|summary| summary.path.clone()),
            error: attempt.error.clone(),
        })
        .collect();
    let passed_count = if attempts.is_empty() {
        i32::from(task.ok)
    } else {
        attempts.iter().filter(|attempt| attempt.ok).count() as i32
    };
    BenchmarkTask {
        run_id: run_id.to_string(),
        task_id: task.task_id.clone(),
        title: task.title.clone(),
        prompt: task.prompt.clone(),
        workspace: task.workspace.clone(),
        workspace_title: task.workspace_title.clone(),
        fixture_sha256: task.fixture_sha256.clone(),
        transcript_path: task.transcript_path.clone(),
        started_at: task.started_at.clone(),
        finished_at: task.finished_at.clone(),
        elapsed_ms: task.elapsed_ms,
        completed: task.completed,
        timed_out: task.timed_out,
        cancelled: task.cancelled,
        workspace_cwd_matches: task.workspace_cwd_matches,
        ok: task.ok,
        turns: session.map(|session| session.turns).unwrap_or(0),
        steps: session.map(|session| session.steps).unwrap_or(0),
        tool_calls: session.map(|session| session.tool_calls).unwrap_or(0),
        tool_calls_by_name: session
            .map(|session| session.tool_calls_by_name.clone())
            .filter(|map| !map.is_empty())
            .unwrap_or_else(|| {
                extract_tool_calls_from_transcript(Path::new(&task.transcript_path))
            }),
        input_tokens: session.map(|session| session.input_tokens).unwrap_or(0),
        output_tokens: session.map(|session| session.output_tokens).unwrap_or(0),
        cache_read_tokens: session
            .map(|session| session.cache_read_tokens)
            .unwrap_or(0),
        total_tokens: session.map(|session| session.total_tokens).unwrap_or(0),
        model: session.and_then(|session| session.model.clone()),
        provider: session.and_then(|session| session.provider.clone()),
        preset: session.and_then(|session| session.agent_preset.clone()),
        session_path: session.and_then(|session| session.path.clone()),
        session_cwd: session.and_then(|session| session.cwd.clone()),
        verify: task.verify.clone(),
        error: task.error.clone(),
        passed_count,
        attempts,
    }
}

fn load_task_results_from_disk(artifact_dir: &Path, run_id: &str) -> Vec<BenchmarkTask> {
    let tasks_dir = artifact_dir.join("tasks");
    let Ok(entries) = std::fs::read_dir(tasks_dir) else {
        return Vec::new();
    };
    let mut loaded = Vec::new();
    for entry in entries.flatten() {
        let result_path = entry.path().join("result.json");
        let Ok(text) = std::fs::read_to_string(&result_path) else {
            continue;
        };
        let Ok(summary_task) = serde_json::from_str::<SummaryTask>(&text) else {
            continue;
        };
        loaded.push(summary_task_to_benchmark_task(run_id, &summary_task));
    }
    loaded
}

fn merge_tasks(
    existing: Vec<BenchmarkTask>,
    incoming: Vec<BenchmarkTask>,
    task_ids: &mut Vec<String>,
) -> Vec<BenchmarkTask> {
    let new_ids: std::collections::HashSet<String> =
        incoming.iter().map(|t| t.task_id.clone()).collect();
    let mut merged: Vec<BenchmarkTask> = existing
        .into_iter()
        .filter(|t| !new_ids.contains(&t.task_id))
        .collect();
    merged.extend(incoming);
    for task in &merged {
        if !task_ids.iter().any(|id| id == &task.task_id) {
            task_ids.push(task.task_id.clone());
        }
    }
    let order: std::collections::HashMap<String, usize> = task_ids
        .iter()
        .enumerate()
        .map(|(idx, id)| (id.clone(), idx))
        .collect();
    merged.sort_by_key(|task| {
        (
            order.get(&task.task_id).copied().unwrap_or(usize::MAX),
            task.task_id.clone(),
        )
    });
    merged
}

/// Generate the run id the app uses for the run document and artifact directory.
/// Parse `transcript.json` and count `tool_call` entries by tool name.
/// Used both at import time and as a lazy backfill for historical runs.
fn extract_tool_calls_from_transcript(path: &Path) -> std::collections::BTreeMap<String, i32> {
    let mut counts = std::collections::BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return counts;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return counts;
    };
    let Some(entries) = value.get("entries").and_then(|v| v.as_array()) else {
        return counts;
    };
    for entry in entries {
        if entry.get("type").and_then(|v| v.as_str()) != Some("tool_call") {
            continue;
        }
        if let Some(name) = entry.get("name").and_then(|v| v.as_str())
            && !name.is_empty()
        {
            *counts.entry(name.to_string()).or_insert(0) += 1;
        }
    }
    counts
}

pub fn new_benchmark_run_id() -> String {
    Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ModelPayload;
    use std::sync::mpsc;

    fn test_db() -> QueryManager {
        let root = std::env::temp_dir().join(format!("dsh-bench-test-{}", Uuid::new_v4()));
        let (events_tx, _events_rx) = mpsc::channel::<ModelPayload>();
        let database = QueryManager::new(root, events_tx);
        database.bootstrap().expect("bootstrap");
        database
    }

    fn artifact_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("dsh-benchmark-test-{name}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("artifact dir");
        dir
    }

    const SUMMARY: &str = r#"{
      "name": "test-run",
      "startedAt": "2026-11-21T10:00:00.000Z",
      "finishedAt": "2026-11-21T10:00:19.210Z",
      "sourceHome": "C:/Users/test/.dsh",
      "runHome": "C:/runs/test-run/home",
      "artifacts": "C:/runs/test-run",
      "ok": true,
      "passed": 1,
      "failed": 0,
      "cancelled": false,
      "app": {
        "appVersion": "0.2.2-rc.5",
        "dshBuildCommit": "abc123",
        "updateChannel": "nightly",
        "electronBrowser": "Chrome/152",
        "userAgent": "test",
        "profilePatchSha256": "patch-hash",
        "profileCordisSha256": "cordis-hash"
      },
      "tasks": [
        {
          "taskId": "config-hunt",
          "title": "Resolve a setting's effective value",
          "prompt": "Find MAX_UPLOAD_MB",
          "workspace": "C:/runs/test-run/workspaces/config-hunt",
          "workspaceTitle": "bench-config-hunt",
          "fixtureSha256": "fixture-hash",
          "transcriptPath": "C:/runs/test-run/tasks/config-hunt/transcript.json",
          "startedAt": "2026-11-21T10:00:00.000Z",
          "finishedAt": "2026-11-21T10:00:19.210Z",
          "elapsedMs": 19210,
          "completed": true,
          "timedOut": false,
          "cancelled": false,
          "workspaceCwdMatches": true,
          "session": {
            "slug": "slug",
            "path": "C:/runs/test-run/home/sessions/slug/session-id/session.v4.jsonl.zstd",
            "cwd": "C:/runs/test-run/workspaces/config-hunt",
            "agentPreset": "ops-ptc",
            "provider": "douyin",
            "model": "deepseek-v4-1-flash-261017",
            "turns": 1,
            "steps": 4,
            "toolCalls": 3,
            "inputTokens": 2204,
            "outputTokens": 428,
            "cacheReadTokens": 69888,
            "totalTokens": 72520
          },
          "verify": {
            "passed": true,
            "checks": [
              {"type": "fileEquals", "path": "answer.txt", "passed": true, "detail": "matches expected content"}
            ]
          },
          "ok": true
        }
      ]
    }"#;

    /// A repeated task: two attempts, one passed. The aggregate is strict.
    const REPEATED_SUMMARY: &str = r#"{
      "name": "test-repeat",
      "startedAt": "2026-12-13T10:00:00.000Z",
      "finishedAt": "2026-12-13T10:00:40.000Z",
      "sourceHome": "C:/Users/test/.dsh",
      "runHome": "C:/runs/test-repeat/home",
      "artifacts": "C:/runs/test-repeat",
      "ok": false,
      "passed": 0,
      "failed": 1,
      "cancelled": false,
      "tasks": [
        {
          "taskId": "csv-sum",
          "title": "CSV sum",
          "prompt": "sum it",
          "workspace": "C:/runs/test-repeat/workspaces/csv-sum",
          "workspaceTitle": "bench-csv-sum",
          "fixtureSha256": "fixture-hash",
          "transcriptPath": "C:/runs/test-repeat/tasks/csv-sum/transcript.json",
          "startedAt": "2026-12-13T10:00:00.000Z",
          "finishedAt": "2026-12-13T10:00:40.000Z",
          "elapsedMs": 40000,
          "completed": true,
          "timedOut": false,
          "cancelled": false,
          "workspaceCwdMatches": true,
          "ok": false,
          "session": {
            "slug": "slug",
            "path": "C:/runs/test-repeat/home/sessions/slug/session-b/session.v4.jsonl.zstd",
            "cwd": "C:/runs/test-repeat/workspaces/csv-sum",
            "agentPreset": "ops-ptc",
            "provider": "douyin",
            "model": "deepseek-v4-1-flash",
            "turns": 1,
            "steps": 2,
            "toolCalls": 1,
            "inputTokens": 100,
            "outputTokens": 50,
            "cacheReadTokens": 0,
            "totalTokens": 150
          },
          "verify": {
            "passed": false,
            "checks": [
              {"type": "fileEquals", "path": "answer.txt", "passed": false, "detail": "mismatch"}
            ]
          },
          "attempts": [
            {
              "attempt": 1,
              "ok": true,
              "completed": true,
              "timedOut": false,
              "cancelled": false,
              "elapsedMs": 20000,
              "session": {
                "path": "C:/runs/test-repeat/home/sessions/slug/session-a/session.v4.jsonl.zstd",
                "totalTokens": 300
              },
              "transcriptPath": "C:/runs/test-repeat/tasks/csv-sum/attempts/1/transcript.json",
              "error": null
            },
            {
              "attempt": 2,
              "ok": false,
              "completed": true,
              "timedOut": false,
              "cancelled": false,
              "elapsedMs": 20000,
              "session": {
                "path": "C:/runs/test-repeat/home/sessions/slug/session-b/session.v4.jsonl.zstd",
                "totalTokens": 150
              },
              "transcriptPath": "C:/runs/test-repeat/tasks/csv-sum/attempts/2/transcript.json",
              "error": "verify failed"
            }
          ]
        }
      ]
    }"#;

    #[test]
    fn benchmark_summary_round_trip() {
        let database = test_db();
        let dir = artifact_dir("round-trip");
        let run_id = "run-round-trip";
        let run = database
            .create_benchmark_run(
                run_id,
                &dir,
                &dir,
                Some("C:/Users/test/.dsh"),
                Some("OPS (PTC)"),
                &["config-hunt".to_string()],
            )
            .expect("create run");
        assert_eq!(run.status, "running");
        assert_eq!(run.task_ids, vec!["config-hunt".to_string()]);
        assert_eq!(
            run.artifact_root.as_deref(),
            Some(dir.to_string_lossy().as_ref())
        );

        std::fs::write(dir.join("summary.json"), SUMMARY).expect("summary");
        let finished = database.finish_benchmark_run(run_id, &dir).expect("finish");
        assert_eq!(finished.status, "completed");
        assert_eq!(finished.passed, 1);
        assert_eq!(finished.failed, 0);
        assert_eq!(finished.total_tasks, 1);
        assert_eq!(finished.elapsed_ms, Some(19_210));
        assert_eq!(
            finished.model.as_deref(),
            Some("deepseek-v4-1-flash-261017")
        );

        let tasks = database.list_benchmark_tasks(run_id).expect("tasks");
        assert_eq!(tasks.len(), 1);
        let task = &tasks[0];
        assert_eq!(task.task_id, "config-hunt");
        assert!(task.ok);
        assert_eq!(task.passed_count, 1);
        assert!(task.workspace_cwd_matches);
        assert_eq!(task.total_tokens, 72_520);
        assert_eq!(task.input_tokens, 2_204);
        assert_eq!(task.output_tokens, 428);
        assert_eq!(task.cache_read_tokens, 69_888);
        assert_eq!(task.verify.checks.len(), 1);
        assert_eq!(task.verify.checks[0].check_type, "fileEquals");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn repeated_task_summary_imports_attempts() {
        let database = test_db();
        let dir = artifact_dir("attempts");
        let run_id = "run-attempts";
        database
            .create_benchmark_run(run_id, &dir, &dir, None, None, &["csv-sum".to_string()])
            .expect("create");

        std::fs::write(dir.join("summary.json"), REPEATED_SUMMARY).expect("summary");
        let finished = database.finish_benchmark_run(run_id, &dir).expect("finish");
        assert_eq!(finished.status, "failed");

        let tasks = database.list_benchmark_tasks(run_id).expect("tasks");
        assert_eq!(tasks.len(), 1);
        let task = &tasks[0];
        assert!(!task.ok);
        assert_eq!(task.passed_count, 1);
        assert_eq!(task.attempts.len(), 2);
        assert!(task.attempts[0].ok);
        assert!(!task.attempts[1].ok);
        assert_eq!(task.attempts[1].error.as_deref(), Some("verify failed"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn cancelled_run_without_summary_stays_cancelled() {
        let database = test_db();
        let dir = artifact_dir("cancel");
        let run_id = "run-cancel";
        database
            .create_benchmark_run(run_id, &dir, &dir, None, None, &["csv-sum".to_string()])
            .expect("create");
        database
            .mark_benchmark_cancelled(run_id, "cancelled by test")
            .expect("cancel");
        let finished = database.finish_benchmark_run(run_id, &dir).expect("finish");
        assert_eq!(finished.status, "cancelled");
        assert!(finished.cancelled);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn stale_running_rows_are_marked_failed() {
        let database = test_db();
        let dir = artifact_dir("stale");
        let run_id = "run-stale";
        database
            .create_benchmark_run(run_id, &dir, &dir, None, None, &["csv-sum".to_string()])
            .expect("create");
        let count = database
            .fail_stale_benchmark_runs("application restarted")
            .expect("stale");
        assert_eq!(count, 1);
        let run = database
            .get_benchmark_run(run_id)
            .expect("get")
            .expect("run");
        assert_eq!(run.status, "failed");
        assert_eq!(run.error.as_deref(), Some("application restarted"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn benchmark_settings_round_trip_and_defaults() {
        let database = test_db();
        assert_eq!(
            database
                .get_benchmark_settings()
                .expect("defaults")
                .retain_runs,
            10
        );
        let settings = BenchmarkSettings {
            source_home: Some("C:/Users/test/.dsh".to_string()),
            dsh_exe: Some("C:/Apps/DeepSeek/DeepSeek.exe".to_string()),
            runner_path: Some("C:/repo/tools/bench/run.ts".to_string()),
            artifact_root: Some("C:/runs".to_string()),
            default_preset: Some("OPS (PTC)".to_string()),
            default_timeout_ms: Some(300_000),
            retain_runs: 3,
        };
        database
            .set_benchmark_settings(settings.clone())
            .expect("set settings");
        assert_eq!(
            database.get_benchmark_settings().expect("get settings"),
            settings
        );
    }

    #[test]
    fn delete_removes_rows_and_returns_artifact_dir() {
        let database = test_db();
        let dir = artifact_dir("delete");
        let run_id = "run-delete";
        database
            .create_benchmark_run(run_id, &dir, &dir, None, None, &["csv-sum".to_string()])
            .expect("create");
        let artifact = database.delete_benchmark_run(run_id).expect("delete");
        assert_eq!(artifact.as_deref(), Some(dir.to_string_lossy().as_ref()));
        assert!(database.get_benchmark_run(run_id).expect("get").is_none());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn in_place_rerun_merges_single_task_and_preserves_siblings() {
        let database = test_db();
        let dir = artifact_dir("rerun-merge");
        std::fs::create_dir_all(&dir).expect("dir");
        let run_id = "run-rerun";
        database
            .create_benchmark_run(
                run_id,
                &dir,
                &dir,
                None,
                Some("DSH 默认"),
                &["api-rename".to_string(), "csv-sum".to_string()],
            )
            .expect("create");

        std::fs::write(
            dir.join("summary.json"),
            r#"{
              "ok": false,
              "passed": 1,
              "failed": 1,
              "cancelled": false,
              "tasks": [
                { "taskId": "api-rename", "ok": false, "elapsedMs": 5000, "completed": false, "verify": { "passed": false, "checks": [] } },
                { "taskId": "csv-sum", "ok": true, "elapsedMs": 3000, "completed": true, "verify": { "passed": true, "checks": [] } }
              ]
            }"#,
        )
        .expect("initial summary");
        let first = database.finish_benchmark_run(run_id, &dir).expect("first finish");
        assert_eq!(first.status, "failed");
        assert_eq!(first.passed, 1);
        assert_eq!(first.failed, 1);

        let reopened = database
            .reopen_benchmark_run_for_task(run_id, "api-rename")
            .expect("reopen");
        assert_eq!(reopened.status, "running");
        assert_eq!(reopened.passed, 1);
        assert_eq!(reopened.failed, 0);

        std::fs::write(
            dir.join("summary.json"),
            r#"{
              "ok": true,
              "passed": 1,
              "failed": 0,
              "cancelled": false,
              "tasks": [
                { "taskId": "api-rename", "ok": true, "elapsedMs": 4000, "completed": true, "verify": { "passed": true, "checks": [] } }
              ]
            }"#,
        )
        .expect("rerun summary");
        let final_run = database.finish_benchmark_run(run_id, &dir).expect("final finish");
        assert_eq!(final_run.status, "completed");
        assert_eq!(final_run.total_tasks, 2);
        assert_eq!(final_run.passed, 2);
        assert_eq!(final_run.failed, 0);
        assert_eq!(final_run.elapsed_ms, Some(7000));
        let tasks = database.list_benchmark_tasks(run_id).expect("tasks");
        assert_eq!(tasks.len(), 2);
        assert!(tasks.iter().all(|t| t.ok));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn reopen_backfills_completed_sibling_results_without_summary() {
        let database = test_db();
        let dir = artifact_dir("rerun-backfill");
        let csv_dir = dir.join("tasks").join("csv-sum");
        let api_dir = dir.join("tasks").join("api-rename");
        std::fs::create_dir_all(&csv_dir).expect("csv dir");
        std::fs::create_dir_all(&api_dir).expect("api dir");
        let run_id = "run-backfill";
        database
            .create_benchmark_run(
                run_id,
                &dir,
                &dir,
                None,
                Some("DSH 默认"),
                &["api-rename".to_string(), "csv-sum".to_string()],
            )
            .expect("create");

        std::fs::write(
            csv_dir.join("result.json"),
            r#"{ "taskId": "csv-sum", "ok": true, "elapsedMs": 2500, "completed": true, "verify": { "passed": true, "checks": [] } }"#,
        )
        .expect("csv result");
        std::fs::write(
            api_dir.join("result.json"),
            r#"{ "taskId": "api-rename", "ok": false, "cancelled": true, "elapsedMs": 4000, "completed": false, "verify": { "passed": false, "checks": [] } }"#,
        )
        .expect("api result");

        // Run was cancelled before summary.json was written.
        database
            .mark_benchmark_cancelled(run_id, "cancelled by user")
            .expect("cancel");

        let reopened = database
            .reopen_benchmark_run_for_task(run_id, "api-rename")
            .expect("reopen");
        assert_eq!(reopened.status, "running");
        assert_eq!(reopened.passed, 1);
        assert_eq!(reopened.failed, 0);
        let tasks = database.list_benchmark_tasks(run_id).expect("tasks");
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].task_id, "csv-sum");
        assert!(tasks[0].ok);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn benchmark_run_defaults_suite_fields_for_legacy_json() {
        let legacy = r#"{
          "id": "legacy-run",
          "status": "completed",
          "taskIds": ["csv-sum"],
          "preset": null,
          "sourceHome": null,
          "model": null,
          "provider": null,
          "appVersion": null,
          "dshBuild": null,
          "profilePatchSha": null,
          "profileCordisSha": null,
          "startedAt": null,
          "finishedAt": null,
          "elapsedMs": null,
          "totalTasks": 1,
          "passed": 1,
          "failed": 0,
          "cancelled": false,
          "artifactDir": "tmp/legacy",
          "artifactRoot": null,
          "error": null
        }"#;
        let run: BenchmarkRun = serde_json::from_str(legacy).expect("deserialize legacy run");
        assert_eq!(run.suite, None);
        assert_eq!(run.dataset_path, None);
        assert_eq!(run.swebench_dataset, None);
        assert_eq!(run.swebench_python, None);
        assert!(!run.no_grade);

        let dir = artifact_dir("suite-meta");
        let db = test_db();
        let created = db
            .create_benchmark_run_with_meta(
                "swe-1",
                &dir,
                &dir.join("swe-1"),
                None,
                Some("DSH (PTC)"),
                &["astropy__astropy-12907".to_string()],
                BenchmarkRunMeta {
                    suite: Some("swebench".to_string()),
                    dataset_path: Some("target/experiments/data/first4.jsonl".to_string()),
                    swebench_dataset: Some("SWE-bench/SWE-bench_Lite".to_string()),
                    swebench_python: None,
                    no_grade: true,
                },
            )
            .expect("create swe run");
        assert_eq!(created.suite.as_deref(), Some("swebench"));
        assert!(created.no_grade);
        let reloaded = db
            .get_benchmark_run("swe-1")
            .expect("get swe run")
            .expect("exists");
        assert_eq!(reloaded.suite.as_deref(), Some("swebench"));
        assert_eq!(
            reloaded.dataset_path.as_deref(),
            Some("target/experiments/data/first4.jsonl")
        );
        assert!(reloaded.no_grade);
        std::fs::remove_dir_all(dir).ok();
    }
}
