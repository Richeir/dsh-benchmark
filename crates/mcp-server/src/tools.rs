//! MCP tool catalog and dispatcher backed by `app_commands`.

use app_commands::Host;
use app_rpc_schema::{
    AppMetadataReq, BenchmarkArtifactReadReq, BenchmarkDatasetCatalogReq,
    BenchmarkExportSessionReq, BenchmarkPerformanceReq, BenchmarkProfileInspectReq,
    BenchmarkRunCancelReq, BenchmarkRunDeleteReq, BenchmarkRunEventsReq, BenchmarkRunGetReq,
    BenchmarkRunListReq, BenchmarkRunStartReq, BenchmarkSettingsGetReq, BenchmarkTaskCancelReq,
    BenchmarkTaskCatalogReq, BenchmarkTaskRerunReq, DatabaseInfoReq, PluginBuildInstallReq,
    PluginDiagnosticsReq, SettingsGetReq, SwebenchDiagnosticsReq, SwebenchQuickSetupReq,
    SystemStatusReq, TestPresetDeleteReq, TestPresetListReq, TestPresetUpsertReq,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
}

#[derive(Debug, thiserror::Error)]
pub enum ToolCallError {
    #[error("unknown tool: {0}")]
    UnknownTool(String),
    #[error("invalid params: {0}")]
    InvalidParams(String),
    #[error("{0}")]
    Execution(String),
}

fn empty_object_schema() -> Value {
    json!({
        "type": "object",
        "properties": {},
        "additionalProperties": false
    })
}

pub fn list_tools() -> Vec<ToolDef> {
    vec![
        // --- Diagnostics & Profile (8) ---
        ToolDef {
            name: "app_metadata",
            description: "Return dsh-benchmark app version, schema version, and capability flags.",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "system_status",
            description: "Check local toolchain readiness (Node, npm, pnpm, Git, DSH, Cargo, PowerShell, Bash, container runtime).",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "database_info",
            description: "Return the local JSON config store directory and path.",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "benchmark_profile_inspect",
            description: "Inspect a DSH home directory (credentials, profile, model, provider, enabled plugins, Desktop CLI path).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "sourceHome": { "type": "string", "description": "Optional DSH home path; defaults to $DSH_HOME or ~/.dsh." }
                }
            }),
        },
        ToolDef {
            name: "plugin_diagnostics",
            description: "Inspect configured local plugin source trees (dsh-ops, dsh-live-compact).",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "plugin_build_install",
            description: "Build and install a configured local plugin into the DSH profile.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "pluginId": { "type": "string", "description": "Plugin ID (e.g. dsh-ops or dsh-live-compact)." }
                },
                "required": ["pluginId"]
            }),
        },
        ToolDef {
            name: "swebench_diagnostics",
            description: "Check container runtime, Python venv, packages, sample dataset, and cached repos for SWE-bench.",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "swebench_quick_setup",
            description: "Set up SWE-bench Python environment and optionally export the sample dataset.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "exportSample": { "type": "boolean" }
                }
            }),
        },
        // --- Settings & Presets (7) ---
        ToolDef {
            name: "settings_get",
            description: "Read current application settings.",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "settings_set",
            description: "Partially update application settings (provided fields are merged onto existing settings).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "theme": { "type": "string", "enum": ["light", "dark", "system"] },
                    "dshInstallDir": { "type": ["string", "null"] },
                    "dshOpsSourceDir": { "type": ["string", "null"] },
                    "dshLiveCompactSourceDir": { "type": ["string", "null"] },
                    "mcpEnabled": { "type": "boolean" },
                    "mcpPort": { "type": "integer", "minimum": 0, "maximum": 65535 }
                }
            }),
        },
        ToolDef {
            name: "benchmark_settings_get",
            description: "Read current default benchmark settings.",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "benchmark_settings_set",
            description: "Partially update default benchmark settings (provided fields are merged onto existing settings).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "sourceHome": { "type": ["string", "null"] },
                    "dshExe": { "type": ["string", "null"] },
                    "runnerPath": { "type": ["string", "null"] },
                    "artifactRoot": { "type": ["string", "null"] },
                    "defaultPreset": { "type": ["string", "null"] },
                    "defaultTimeoutMs": { "type": ["integer", "null"], "minimum": 1 },
                    "retainRuns": { "type": "integer", "minimum": 0 }
                }
            }),
        },
        ToolDef {
            name: "test_preset_list",
            description: "List all baseline and custom test presets.",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "test_preset_upsert",
            description: "Create or update a custom test preset.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "preset": {
                        "type": "object",
                        "properties": {
                            "id": { "type": ["string", "null"] },
                            "name": { "type": "string" },
                            "agentMode": { "type": "string" },
                            "permission": { "type": "string" },
                            "terminalVersion": { "type": "string" },
                            "plugins": { "type": "array", "items": { "type": "string" } },
                            "runMode": { "type": "string", "enum": ["headless", "web", "desktop"] }
                        },
                        "required": ["name", "agentMode", "permission", "terminalVersion"]
                    }
                },
                "required": ["preset"]
            }),
        },
        ToolDef {
            name: "test_preset_delete",
            description: "Delete a custom test preset by ID (baseline presets cannot be deleted).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" }
                },
                "required": ["id"]
            }),
        },
        // --- Catalogs (2) ---
        ToolDef {
            name: "benchmark_task_catalog",
            description: "List built-in benchmark tasks with IDs, titles, prompts, verification checks, repeat counts, and timeouts.",
            input_schema: empty_object_schema(),
        },
        ToolDef {
            name: "benchmark_dataset_catalog",
            description: "List items from a benchmark dataset suite (e.g. swebench).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "suite": { "type": "string" },
                    "dataPath": { "type": ["string", "null"] }
                },
                "required": ["suite"]
            }),
        },
        // --- Runs (8) ---
        ToolDef {
            name: "benchmark_run_start",
            description: "Start a benchmark run (only one run may be active at a time). Returns { runId }.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tasks": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
                    "suite": { "type": ["string", "null"], "enum": ["builtin", "swebench", null] },
                    "datasetPath": { "type": ["string", "null"] },
                    "swebenchDataset": { "type": ["string", "null"] },
                    "swebenchPython": { "type": ["string", "null"] },
                    "noGrade": { "type": ["boolean", "null"] },
                    "preset": { "type": ["string", "null"] },
                    "sourceHome": { "type": ["string", "null"] },
                    "timeoutMs": { "type": ["integer", "null"], "minimum": 1 },
                    "minimize": { "type": ["boolean", "null"] },
                    "concurrency": { "type": ["integer", "null"], "minimum": 1, "maximum": 3, "default": 1 },
                    "retries": { "type": ["integer", "null"], "minimum": 0, "maximum": 3, "default": 3 }
                },
                "required": ["tasks"]
            }),
        },
        ToolDef {
            name: "benchmark_run_list",
            description: "List benchmark runs, optionally filtered by status and paginated.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "status": { "type": ["string", "null"], "enum": ["running", "completed", "failed", "cancelled", null] },
                    "limit": { "type": ["integer", "null"], "minimum": 1 },
                    "offset": { "type": ["integer", "null"], "minimum": 0 }
                }
            }),
        },
        ToolDef {
            name: "benchmark_run_get",
            description: "Get full run metadata, task statuses/results, and recent events for a runId.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" }
                },
                "required": ["runId"]
            }),
        },
        ToolDef {
            name: "benchmark_run_wait",
            description: "Poll benchmark_run_get until run.status != \"running\" or timeoutSec expires.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 3600, "default": 600 },
                    "pollIntervalMs": { "type": "integer", "minimum": 500, "default": 2000 }
                },
                "required": ["runId"]
            }),
        },
        ToolDef {
            name: "benchmark_run_cancel",
            description: "Cancel a running benchmark by runId.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" }
                },
                "required": ["runId"]
            }),
        },
        ToolDef {
            name: "benchmark_task_cancel",
            description: "Cancel a single task inside a running benchmark.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" },
                    "taskId": { "type": "string" }
                },
                "required": ["runId", "taskId"]
            }),
        },
        ToolDef {
            name: "benchmark_task_rerun",
            description: "Rerun a failed or cancelled task inside an existing run.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" },
                    "taskId": { "type": "string" }
                },
                "required": ["runId", "taskId"]
            }),
        },
        ToolDef {
            name: "benchmark_run_delete",
            description: "Delete a finished benchmark run and its artifact directory.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" }
                },
                "required": ["runId"]
            }),
        },
        // --- Artifacts & Reports (4) ---
        ToolDef {
            name: "benchmark_run_events",
            description: "Read paginated lines from a run's events.ndjson log.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" },
                    "offset": { "type": ["integer", "null"], "minimum": 0 },
                    "limit": { "type": ["integer", "null"], "minimum": 1, "maximum": 5000 }
                },
                "required": ["runId"]
            }),
        },
        ToolDef {
            name: "benchmark_artifact_read",
            description: "Read a task artifact (transcript, result, or answer file inside the task workspace).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" },
                    "taskId": { "type": "string" },
                    "kind": { "type": "string", "enum": ["transcript", "result", "answer"] },
                    "path": { "type": ["string", "null"], "description": "Relative file path inside task workspace (required when kind is answer)." },
                    "maxBytes": { "type": ["integer", "null"], "minimum": 1 }
                },
                "required": ["runId", "taskId", "kind"]
            }),
        },
        ToolDef {
            name: "benchmark_export_session",
            description: "Mirror a finished run's sessions into a normal DSH home directory.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "runId": { "type": "string" },
                    "targetHome": { "type": ["string", "null"] }
                },
                "required": ["runId"]
            }),
        },
        ToolDef {
            name: "benchmark_performance",
            description: "Aggregate pass rates, average elapsed time, and average tokens per task across finished runs.",
            input_schema: empty_object_schema(),
        },
    ]
}

fn parse_args<T: DeserializeOwned>(args: Value) -> Result<T, ToolCallError> {
    let normalized = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(normalized).map_err(|e| ToolCallError::InvalidParams(e.to_string()))
}

fn to_value<T: Serialize>(value: T) -> Result<Value, ToolCallError> {
    serde_json::to_value(value).map_err(|e| ToolCallError::Execution(e.to_string()))
}

fn exec_err(error: impl std::fmt::Display) -> ToolCallError {
    ToolCallError::Execution(error.to_string())
}

fn merge_object(base: &mut Value, patch: &Value) -> Result<(), ToolCallError> {
    let Some(patch_obj) = patch.as_object() else {
        return Err(ToolCallError::InvalidParams(
            "expected an object".to_string(),
        ));
    };
    let Some(base_obj) = base.as_object_mut() else {
        return Err(ToolCallError::Execution(
            "failed to serialize existing settings".to_string(),
        ));
    };
    for (k, v) in patch_obj {
        base_obj.insert(k.clone(), v.clone());
    }
    Ok(())
}

pub fn call_tool<H: Host>(host: &H, name: &str, args: Value) -> Result<Value, ToolCallError> {
    let args = if args.is_null() { json!({}) } else { args };
    match name {
        "app_metadata" => {
            let req: AppMetadataReq = parse_args(args)?;
            to_value(app_commands::app_metadata(host, req).map_err(exec_err)?)
        }
        "system_status" => {
            let req: SystemStatusReq = parse_args(args)?;
            to_value(app_commands::system_status(host, req).map_err(exec_err)?)
        }
        "database_info" => {
            let req: DatabaseInfoReq = parse_args(args)?;
            to_value(app_commands::database_info(host, req).map_err(exec_err)?)
        }
        "benchmark_profile_inspect" => {
            let req: BenchmarkProfileInspectReq = parse_args(args)?;
            to_value(app_commands::benchmark_profile_inspect(host, req).map_err(exec_err)?)
        }
        "plugin_diagnostics" => {
            let req: PluginDiagnosticsReq = parse_args(args)?;
            to_value(app_commands::plugin_diagnostics(host, req).map_err(exec_err)?)
        }
        "plugin_build_install" => {
            let req: PluginBuildInstallReq = parse_args(args)?;
            to_value(app_commands::plugin_build_install(host, req).map_err(exec_err)?)
        }
        "swebench_diagnostics" => {
            let req: SwebenchDiagnosticsReq = parse_args(args)?;
            to_value(app_commands::swebench_diagnostics(host, req).map_err(exec_err)?)
        }
        "swebench_quick_setup" => {
            let req: SwebenchQuickSetupReq = parse_args(args)?;
            to_value(app_commands::swebench_quick_setup(host, req).map_err(exec_err)?)
        }
        "settings_get" => {
            let req: SettingsGetReq = parse_args(args)?;
            to_value(app_commands::settings_get(host, req).map_err(exec_err)?)
        }
        "settings_set" => {
            let current = app_commands::settings_get(host, SettingsGetReq {}).map_err(exec_err)?;
            let mut merged = to_value(current)?;
            let patch = args.get("settings").unwrap_or(&args);
            merge_object(&mut merged, patch)?;
            let settings: app_core::Settings =
                serde_json::from_value(merged).map_err(|e| ToolCallError::InvalidParams(e.to_string()))?;
            to_value(
                app_commands::settings_set(host, app_rpc_schema::SettingsSetReq { settings })
                    .map_err(exec_err)?,
            )
        }
        "benchmark_settings_get" => {
            let req: BenchmarkSettingsGetReq = parse_args(args)?;
            to_value(app_commands::benchmark_settings_get(host, req).map_err(exec_err)?)
        }
        "benchmark_settings_set" => {
            let current = app_commands::benchmark_settings_get(host, BenchmarkSettingsGetReq {})
                .map_err(exec_err)?;
            let mut merged = to_value(current)?;
            let patch = args.get("settings").unwrap_or(&args);
            merge_object(&mut merged, patch)?;
            let settings: app_core::BenchmarkSettings =
                serde_json::from_value(merged).map_err(|e| ToolCallError::InvalidParams(e.to_string()))?;
            to_value(
                app_commands::benchmark_settings_set(
                    host,
                    app_rpc_schema::BenchmarkSettingsSetReq { settings },
                )
                .map_err(exec_err)?,
            )
        }
        "test_preset_list" => {
            let req: TestPresetListReq = parse_args(args)?;
            to_value(app_commands::test_preset_list(host, req).map_err(exec_err)?)
        }
        "test_preset_upsert" => {
            let req: TestPresetUpsertReq = parse_args(args)?;
            to_value(app_commands::test_preset_upsert(host, req).map_err(exec_err)?)
        }
        "test_preset_delete" => {
            let req: TestPresetDeleteReq = parse_args(args)?;
            app_commands::test_preset_delete(host, req).map_err(exec_err)?;
            Ok(json!({ "ok": true }))
        }
        "benchmark_task_catalog" => {
            let req: BenchmarkTaskCatalogReq = parse_args(args)?;
            to_value(app_commands::benchmark_task_catalog(host, req).map_err(exec_err)?)
        }
        "benchmark_dataset_catalog" => {
            let req: BenchmarkDatasetCatalogReq = parse_args(args)?;
            to_value(app_commands::benchmark_dataset_catalog(host, req).map_err(exec_err)?)
        }
        "benchmark_run_start" => {
            let req: BenchmarkRunStartReq = parse_args(args)?;
            to_value(app_commands::benchmark_run_start(host, req).map_err(exec_err)?)
        }
        "benchmark_run_list" => {
            let req: BenchmarkRunListReq = parse_args(args)?;
            to_value(app_commands::benchmark_run_list(host, req).map_err(exec_err)?)
        }
        "benchmark_run_get" => {
            let req: BenchmarkRunGetReq = parse_args(args)?;
            to_value(app_commands::benchmark_run_get(host, req).map_err(exec_err)?)
        }
        "benchmark_run_wait" => {
            let run_id = args
                .get("runId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ToolCallError::InvalidParams("missing required string: runId".to_string()))?
                .to_string();
            let timeout_sec = args
                .get("timeoutSec")
                .and_then(Value::as_u64)
                .unwrap_or(600)
                .clamp(1, 3600);
            let poll_interval_ms = args
                .get("pollIntervalMs")
                .and_then(Value::as_u64)
                .unwrap_or(2000)
                .max(500);
            let deadline = Instant::now() + Duration::from_secs(timeout_sec);
            let interval = Duration::from_millis(poll_interval_ms);
            loop {
                let detail = app_commands::benchmark_run_get(
                    host,
                    BenchmarkRunGetReq {
                        run_id: run_id.clone(),
                    },
                )
                .map_err(exec_err)?;
                if detail.run.status != "running" {
                    return Ok(json!({
                        "completed": true,
                        "timedOut": false,
                        "detail": detail
                    }));
                }
                if Instant::now() >= deadline {
                    return Ok(json!({
                        "completed": false,
                        "timedOut": true,
                        "detail": detail
                    }));
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                std::thread::sleep(interval.min(remaining));
            }
        }
        "benchmark_run_cancel" => {
            let req: BenchmarkRunCancelReq = parse_args(args)?;
            app_commands::benchmark_run_cancel(host, req).map_err(exec_err)?;
            Ok(json!({ "ok": true }))
        }
        "benchmark_task_cancel" => {
            let req: BenchmarkTaskCancelReq = parse_args(args)?;
            app_commands::benchmark_task_cancel(host, req).map_err(exec_err)?;
            Ok(json!({ "ok": true }))
        }
        "benchmark_task_rerun" => {
            let req: BenchmarkTaskRerunReq = parse_args(args)?;
            app_commands::benchmark_task_rerun(host, req).map_err(exec_err)?;
            Ok(json!({ "ok": true }))
        }
        "benchmark_run_delete" => {
            let req: BenchmarkRunDeleteReq = parse_args(args)?;
            app_commands::benchmark_run_delete(host, req).map_err(exec_err)?;
            Ok(json!({ "ok": true }))
        }
        "benchmark_run_events" => {
            let req: BenchmarkRunEventsReq = parse_args(args)?;
            to_value(app_commands::benchmark_run_events(host, req).map_err(exec_err)?)
        }
        "benchmark_artifact_read" => {
            let req: BenchmarkArtifactReadReq = parse_args(args)?;
            to_value(app_commands::benchmark_artifact_read(host, req).map_err(exec_err)?)
        }
        "benchmark_export_session" => {
            let req: BenchmarkExportSessionReq = parse_args(args)?;
            to_value(app_commands::benchmark_export_session(host, req).map_err(exec_err)?)
        }
        "benchmark_performance" => {
            let req: BenchmarkPerformanceReq = parse_args(args)?;
            to_value(app_commands::benchmark_performance(host, req).map_err(exec_err)?)
        }
        other => Err(ToolCallError::UnknownTool(other.to_string())),
    }
}
