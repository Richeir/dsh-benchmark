pub use app_core::{
    BenchmarkAttempt, BenchmarkCheck, BenchmarkRun, BenchmarkSettings, BenchmarkTask,
    BenchmarkVerify, ModelPayload, Settings, TestPreset, TestPresetInput,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AppMetadataReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AppMetadata {
    pub app_version: String,
    pub schema_version: i32,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SettingsGetReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSetReq {
    pub settings: Settings,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TestPresetListReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TestPresetUpsertReq {
    pub preset: TestPresetInput,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TestPresetDeleteReq {
    pub id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PickDirectoryReq {
    pub title: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfoReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct OpenDatabaseDirectoryReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub path: Option<String>,
    pub directory: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SaveTextFileReq {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub default_name: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Ok,
    Missing,
    Unknown,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SystemCheck {
    pub id: String,
    pub name: String,
    pub state: CheckState,
    pub version: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatus {
    pub platform: String,
    pub arch: String,
    pub os_version: Option<String>,
    pub checks: Vec<SystemCheck>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatusReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunStartReq {
    pub tasks: Vec<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub dataset_path: Option<String>,
    #[serde(default)]
    pub swebench_dataset: Option<String>,
    #[serde(default)]
    pub swebench_python: Option<String>,
    #[serde(default)]
    pub no_grade: Option<bool>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub source_home: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u32>,
    #[serde(default)]
    pub minimize: Option<bool>,
    #[serde(default)]
    pub concurrency: Option<u32>,
    #[serde(default)]
    pub retries: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunStartRes {
    pub run_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunListReq {
    /// `running`, `completed`, `failed`, or `cancelled`; absent means all.
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub offset: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSettingsGetReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSettingsSetReq {
    pub settings: BenchmarkSettings,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkTaskCatalogReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkTaskCatalogItem {
    pub id: String,
    pub title: String,
    pub prompt: String,
    /// Verify check types (`fileEquals`, `fileExists`, …) in task order.
    pub checks: Vec<String>,
    pub repeat: u32,
    pub timeout_ms: u32,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkDatasetCatalogReq {
    pub suite: String,
    #[serde(default)]
    pub data_path: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkDatasetCatalogItem {
    pub id: String,
    pub title: String,
    pub repo: Option<String>,
    pub base_commit: Option<String>,
    pub problem_statement: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkDatasetCatalogRes {
    pub suite: String,
    pub data_path: Option<String>,
    pub items: Vec<BenchmarkDatasetCatalogItem>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkProfileInspectReq {
    /// DSH home to inspect; absent resolves to `$DSH_HOME` or `~/.dsh`.
    #[serde(default)]
    pub source_home: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePluginStatus {
    pub id: String,
    pub dependency: Option<String>,
    pub bundle_enabled: bool,
    pub installed_in_node_modules: bool,
    pub installed_version: Option<String>,
    pub in_cordis: bool,
    /// `enabled`, `installed`, `warning`, or `not_installed`.
    pub state: String,
    pub detail: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkProfileInspect {
    pub source_home: String,
    pub exists: bool,
    pub has_credentials: bool,
    pub profile_dir: String,
    pub has_cordis: bool,
    pub has_patch: bool,
    pub profile_patch_sha256: Option<String>,
    pub profile_cordis_sha256: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub preset: Option<String>,
    pub enabled_plugins: Vec<String>,
    pub plugins: Vec<ProfilePluginStatus>,
    pub desktop_cli_path: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunGetReq {
    pub run_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunCancelReq {
    pub run_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunDeleteReq {
    pub run_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkArtifactReadReq {
    pub run_id: String,
    pub task_id: String,
    /// `transcript`, `result`, or `answer`.
    pub kind: String,
    /// Relative file inside the task workspace; required for `answer`.
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub max_bytes: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkArtifactReadRes {
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunOpenDirectoryReq {
    pub run_id: String,
}

/// Mirror a finished run's sessions into a normal DSH home so they appear in
/// the desktop app's Session list. Absent `targetHome` resolves to the saved
/// benchmark default, then `$DSH_HOME` / `~/.dsh`.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkExportSessionReq {
    pub run_id: String,
    #[serde(default)]
    pub target_home: Option<String>,
}

/// One session the mirror copied into the target home.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkMirroredSession {
    pub task_id: String,
    pub session_id: String,
    pub slug: String,
    pub workspace: String,
    pub workspace_id: String,
    pub title: String,
    pub new_workspace: bool,
    pub session_copied: bool,
    pub cache_copied: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkExportSessionRes {
    pub target_home: String,
    pub mirrored: Vec<BenchmarkMirroredSession>,
}

/// One page of the run's `events.ndjson`; the file stays the archive.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkTaskCancelReq {
    pub run_id: String,
    pub task_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkTaskRerunReq {
    pub run_id: String,
    pub task_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunEventsReq {
    pub run_id: String,
    /// First line to return (0-based, oldest first); absent means 0.
    #[serde(default)]
    pub offset: Option<u32>,
    /// Lines to return; absent means 200, capped at 5000.
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunEventsRes {
    pub total: u32,
    pub lines: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkPerformanceReq {}

/// Aggregated result of one task across every finished run.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkTaskPerformance {
    pub task_id: String,
    pub runs: u32,
    pub passed: u32,
    pub pass_rate: f64,
    pub avg_elapsed_ms: f64,
    pub avg_total_tokens: f64,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkPerformance {
    pub finished_runs: u32,
    pub tasks: Vec<BenchmarkTaskPerformance>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginDiagnosticsReq {}

/// One configured plugin source tree and what was found in it.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginStatus {
    pub id: String,
    pub name: String,
    /// Source directory from settings; absent means not configured.
    pub source_dir: Option<String>,
    pub configured: bool,
    pub directory_exists: bool,
    pub has_package_json: bool,
    pub version: Option<String>,
    pub entry_file: String,
    pub entry_exists: bool,
    pub has_cordis_patch: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginDiagnostics {
    pub plugins: Vec<PluginStatus>,
    pub env_warnings: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginBuildInstallReq {
    pub plugin_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginBuildInstallRes {
    pub plugin_id: String,
    pub version: Option<String>,
    pub tarball_name: String,
    pub cli_path: String,
    pub profile: String,
    pub output: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SwebenchDiagnosticsReq {}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SwebenchDiagnostics {
    pub container_state: CheckState,
    pub container_runtime: Option<String>,
    pub container_detail: String,
    pub venv_python: String,
    pub venv_exists: bool,
    pub packages_ready: bool,
    pub missing_packages: Vec<String>,
    pub crlf_patched: Option<bool>,
    pub sample_dataset_path: String,
    pub sample_dataset_exists: bool,
    pub sample_dataset_count: u32,
    pub repo_cache_dir: String,
    pub required_repos: Vec<String>,
    pub cached_repos: Vec<String>,
    pub missing_repos: Vec<String>,
    pub ready: bool,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SwebenchQuickSetupReq {
    #[serde(default)]
    pub export_sample: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SwebenchQuickSetupRes {
    pub ok: bool,
    pub summary: String,
    pub output: String,
    pub diagnostics: SwebenchDiagnostics,
}

/// One line of the runner's `events.ndjson`, delivered to the UI as
/// `bench://event`. Unknown runner fields are allowed.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchEvent {
    pub seq: Option<i64>,
    pub at: Option<String>,
    pub kind: String,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunDetail {
    pub run: BenchmarkRun,
    pub tasks: Vec<BenchmarkTask>,
    pub events: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpStatusReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpStartReq {
    #[serde(default)]
    pub port: Option<u16>,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpStopReq {}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub running: bool,
    pub url: Option<String>,
    pub health_url: Option<String>,
    pub host: String,
    pub port: Option<u16>,
    pub configured_port: u16,
    pub auto_start: bool,
    pub discovery_path: String,
    pub mode: Option<String>,
    pub started_at: Option<String>,
}

/// Single source of truth for the command surface.
///
/// `ts-rs` generates the TypeScript bindings from this type and its
/// dependencies. Do not hand-edit the generated file.
#[derive(TS)]
#[ts(export)]
pub struct RpcSchema {
    pub app_metadata: (AppMetadataReq, AppMetadata),
    pub settings_get: (SettingsGetReq, Settings),
    pub settings_set: (SettingsSetReq, Settings),
    pub system_status: (SystemStatusReq, SystemStatus),
    pub test_preset_list: (TestPresetListReq, Vec<TestPreset>),
    pub test_preset_upsert: (TestPresetUpsertReq, TestPreset),
    pub test_preset_delete: (TestPresetDeleteReq, ()),
    pub pick_directory: (PickDirectoryReq, Option<String>),
    pub save_text_file: (SaveTextFileReq, Option<String>),
    pub database_info: (DatabaseInfoReq, DatabaseInfo),
    pub open_database_directory: (OpenDatabaseDirectoryReq, ()),
    pub benchmark_run_start: (BenchmarkRunStartReq, BenchmarkRunStartRes),
    pub benchmark_run_list: (BenchmarkRunListReq, Vec<BenchmarkRun>),
    pub benchmark_run_get: (BenchmarkRunGetReq, BenchmarkRunDetail),
    pub benchmark_run_cancel: (BenchmarkRunCancelReq, ()),
    pub benchmark_task_cancel: (BenchmarkTaskCancelReq, ()),
    pub benchmark_task_rerun: (BenchmarkTaskRerunReq, ()),
    pub benchmark_run_delete: (BenchmarkRunDeleteReq, ()),
    pub benchmark_artifact_read: (BenchmarkArtifactReadReq, BenchmarkArtifactReadRes),
    pub benchmark_run_open_directory: (BenchmarkRunOpenDirectoryReq, ()),
    pub benchmark_export_session: (BenchmarkExportSessionReq, BenchmarkExportSessionRes),
    pub benchmark_run_events: (BenchmarkRunEventsReq, BenchmarkRunEventsRes),
    pub benchmark_performance: (BenchmarkPerformanceReq, BenchmarkPerformance),
    pub benchmark_settings_get: (BenchmarkSettingsGetReq, BenchmarkSettings),
    pub benchmark_settings_set: (BenchmarkSettingsSetReq, BenchmarkSettings),
    pub benchmark_task_catalog: (BenchmarkTaskCatalogReq, Vec<BenchmarkTaskCatalogItem>),
    pub benchmark_dataset_catalog: (BenchmarkDatasetCatalogReq, BenchmarkDatasetCatalogRes),
    pub benchmark_profile_inspect: (BenchmarkProfileInspectReq, BenchmarkProfileInspect),
    pub plugin_diagnostics: (PluginDiagnosticsReq, PluginDiagnostics),
    pub plugin_build_install: (PluginBuildInstallReq, PluginBuildInstallRes),
    pub swebench_diagnostics: (SwebenchDiagnosticsReq, SwebenchDiagnostics),
    pub swebench_quick_setup: (SwebenchQuickSetupReq, SwebenchQuickSetupRes),
    pub mcp_status: (McpStatusReq, McpServerStatus),
    pub mcp_start: (McpStartReq, McpServerStatus),
    pub mcp_stop: (McpStopReq, McpServerStatus),
}

#[derive(TS)]
#[ts(export)]
pub struct RpcEventSchema {
    pub model_writes: Vec<ModelPayload>,
    pub bench_event: BenchEvent,
}

pub const COMMANDS: &[&str] = &[
    "app_metadata",
    "settings_get",
    "settings_set",
    "system_status",
    "test_preset_list",
    "test_preset_upsert",
    "test_preset_delete",
    "pick_directory",
    "save_text_file",
    "database_info",
    "open_database_directory",
    "benchmark_run_start",
    "benchmark_run_list",
    "benchmark_run_get",
    "benchmark_run_cancel",
    "benchmark_task_cancel",
    "benchmark_task_rerun",
    "benchmark_run_delete",
    "benchmark_artifact_read",
    "benchmark_run_open_directory",
    "benchmark_export_session",
    "benchmark_run_events",
    "benchmark_performance",
    "benchmark_settings_get",
    "benchmark_settings_set",
    "benchmark_task_catalog",
    "benchmark_dataset_catalog",
    "benchmark_profile_inspect",
    "plugin_diagnostics",
    "plugin_build_install",
    "swebench_diagnostics",
    "swebench_quick_setup",
    "mcp_status",
    "mcp_start",
    "mcp_stop",
];