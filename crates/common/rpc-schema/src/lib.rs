pub use app_core::{
    BenchmarkCheck, BenchmarkRun, BenchmarkSettings, BenchmarkTask, BenchmarkVerify, Entry,
    EntryInput, ModelPayload, Settings, TestPreset, TestPresetInput, Workspace,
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
pub struct WorkspaceListReq {}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EntryListReq {
    pub workspace_id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EntryGetReq {
    pub id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EntryUpsertReq {
    pub entry: EntryInput,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EntryDeleteReq {
    pub id: String,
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
    pub preset: Option<String>,
    #[serde(default)]
    pub source_home: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u32>,
    #[serde(default)]
    pub minimize: Option<bool>,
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
pub struct BenchmarkProfileInspectReq {
    /// DSH home to inspect; absent resolves to `$DSH_HOME` or `~/.dsh`.
    #[serde(default)]
    pub source_home: Option<String>,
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

/// Single source of truth for the command surface.
///
/// `ts-rs` generates the TypeScript bindings from this type and its
/// dependencies. Do not hand-edit the generated file.
#[derive(TS)]
#[ts(export)]
pub struct RpcSchema {
    pub app_metadata: (AppMetadataReq, AppMetadata),
    pub workspace_list: (WorkspaceListReq, Vec<Workspace>),
    pub entry_list: (EntryListReq, Vec<Entry>),
    pub entry_get: (EntryGetReq, Entry),
    pub entry_upsert: (EntryUpsertReq, Entry),
    pub entry_delete: (EntryDeleteReq, ()),
    pub settings_get: (SettingsGetReq, Settings),
    pub settings_set: (SettingsSetReq, Settings),
    pub system_status: (SystemStatusReq, SystemStatus),
    pub test_preset_list: (TestPresetListReq, Vec<TestPreset>),
    pub test_preset_upsert: (TestPresetUpsertReq, TestPreset),
    pub test_preset_delete: (TestPresetDeleteReq, ()),
    pub pick_directory: (PickDirectoryReq, Option<String>),
    pub database_info: (DatabaseInfoReq, DatabaseInfo),
    pub open_database_directory: (OpenDatabaseDirectoryReq, ()),
    pub benchmark_run_start: (BenchmarkRunStartReq, BenchmarkRunStartRes),
    pub benchmark_run_list: (BenchmarkRunListReq, Vec<BenchmarkRun>),
    pub benchmark_run_get: (BenchmarkRunGetReq, BenchmarkRunDetail),
    pub benchmark_run_cancel: (BenchmarkRunCancelReq, ()),
    pub benchmark_run_delete: (BenchmarkRunDeleteReq, ()),
    pub benchmark_artifact_read: (BenchmarkArtifactReadReq, BenchmarkArtifactReadRes),
    pub benchmark_run_open_directory: (BenchmarkRunOpenDirectoryReq, ()),
    pub benchmark_settings_get: (BenchmarkSettingsGetReq, BenchmarkSettings),
    pub benchmark_settings_set: (BenchmarkSettingsSetReq, BenchmarkSettings),
    pub benchmark_task_catalog: (BenchmarkTaskCatalogReq, Vec<BenchmarkTaskCatalogItem>),
    pub benchmark_profile_inspect: (BenchmarkProfileInspectReq, BenchmarkProfileInspect),
}

#[derive(TS)]
#[ts(export)]
pub struct RpcEventSchema {
    pub model_writes: Vec<ModelPayload>,
    pub bench_event: BenchEvent,
}

pub const COMMANDS: &[&str] = &[
    "app_metadata",
    "workspace_list",
    "entry_list",
    "entry_get",
    "entry_upsert",
    "entry_delete",
    "settings_get",
    "settings_set",
    "system_status",
    "test_preset_list",
    "test_preset_upsert",
    "test_preset_delete",
    "pick_directory",
    "database_info",
    "open_database_directory",
    "benchmark_run_start",
    "benchmark_run_list",
    "benchmark_run_get",
    "benchmark_run_cancel",
    "benchmark_run_delete",
    "benchmark_artifact_read",
    "benchmark_run_open_directory",
    "benchmark_settings_get",
    "benchmark_settings_set",
    "benchmark_task_catalog",
    "benchmark_profile_inspect",
];
