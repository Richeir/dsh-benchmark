//! Transport-agnostic JSON-RPC 2.0 MCP protocol dispatcher.

use crate::SKILL_MARKDOWN;
use crate::tools::{ToolCallError, call_tool, list_tools};
use app_commands::Host;
use app_rpc_schema::{
    BenchmarkPerformanceReq, BenchmarkRunListReq, BenchmarkTaskCatalogReq, SystemStatusReq,
    TestPresetListReq,
};
use serde_json::{Value, json};

pub const DEFAULT_PROTOCOL_VERSION: &str = "2025-03-26";
pub const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-03-26", "2024-11-05"];

const SERVER_INSTRUCTIONS: &str = "Control dsh-benchmark to inspect the environment and DSH profiles, manage test presets, start/wait/cancel benchmark runs, read artifacts/events, and inspect aggregated performance. Read resource dsh-benchmark://skill for the full workflow guide.";

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_err(id: Value, code: i32, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn list_resources() -> Value {
    json!({
        "resources": [
            {
                "uri": "dsh-benchmark://status",
                "name": "System Status",
                "description": "Current toolchain and environment readiness.",
                "mimeType": "application/json"
            },
            {
                "uri": "dsh-benchmark://presets",
                "name": "Test Presets",
                "description": "Baseline and custom benchmark test presets.",
                "mimeType": "application/json"
            },
            {
                "uri": "dsh-benchmark://tasks",
                "name": "Task Catalog",
                "description": "Built-in benchmark task catalog.",
                "mimeType": "application/json"
            },
            {
                "uri": "dsh-benchmark://runs",
                "name": "Recent Runs",
                "description": "List of recent benchmark runs.",
                "mimeType": "application/json"
            },
            {
                "uri": "dsh-benchmark://performance",
                "name": "Performance Summary",
                "description": "Aggregated pass rates, elapsed time, and tokens per task.",
                "mimeType": "application/json"
            },
            {
                "uri": "dsh-benchmark://skill",
                "name": "dsh-benchmark Agent Skill",
                "description": "Workflow guide and tool reference for third-party harnesses (SKILL.md).",
                "mimeType": "text/markdown"
            }
        ]
    })
}

fn read_resource<H: Host>(host: &H, uri: &str) -> Result<Value, (i32, String)> {
    let (mime_type, text) = match uri {
        "dsh-benchmark://skill" => ("text/markdown", SKILL_MARKDOWN.to_string()),
        "dsh-benchmark://status" => {
            let value = app_commands::system_status(host, SystemStatusReq {})
                .map_err(|e| (-32603, e.to_string()))?;
            (
                "application/json",
                serde_json::to_string_pretty(&value).map_err(|e| (-32603, e.to_string()))?,
            )
        }
        "dsh-benchmark://presets" => {
            let value = app_commands::test_preset_list(host, TestPresetListReq {})
                .map_err(|e| (-32603, e.to_string()))?;
            (
                "application/json",
                serde_json::to_string_pretty(&value).map_err(|e| (-32603, e.to_string()))?,
            )
        }
        "dsh-benchmark://tasks" => {
            let value = app_commands::benchmark_task_catalog(host, BenchmarkTaskCatalogReq {})
                .map_err(|e| (-32603, e.to_string()))?;
            (
                "application/json",
                serde_json::to_string_pretty(&value).map_err(|e| (-32603, e.to_string()))?,
            )
        }
        "dsh-benchmark://runs" => {
            let value = app_commands::benchmark_run_list(
                host,
                BenchmarkRunListReq {
                    status: None,
                    limit: Some(50),
                    offset: Some(0),
                },
            )
            .map_err(|e| (-32603, e.to_string()))?;
            (
                "application/json",
                serde_json::to_string_pretty(&value).map_err(|e| (-32603, e.to_string()))?,
            )
        }
        "dsh-benchmark://performance" => {
            let value = app_commands::benchmark_performance(host, BenchmarkPerformanceReq {})
                .map_err(|e| (-32603, e.to_string()))?;
            (
                "application/json",
                serde_json::to_string_pretty(&value).map_err(|e| (-32603, e.to_string()))?,
            )
        }
        _ => return Err((-32002, format!("resource not found: {uri}"))),
    };

    Ok(json!({
        "contents": [
            {
                "uri": uri,
                "mimeType": mime_type,
                "text": text
            }
        ]
    }))
}

fn handle_single<H: Host>(host: &H, msg: Value) -> Option<Value> {
    let Some(obj) = msg.as_object() else {
        return Some(jsonrpc_err(Value::Null, -32600, "invalid request"));
    };

    let id = obj.get("id").cloned();
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return id.map(|id| jsonrpc_err(id, -32600, "missing method"));
    };

    // Notifications (no id, or notifications/*) never receive a JSON-RPC response.
    if method.starts_with("notifications/") || id.is_none() {
        return None;
    }
    let id = id.unwrap();
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    let response = match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            let negotiated = if SUPPORTED_PROTOCOL_VERSIONS.contains(&requested) {
                requested
            } else {
                DEFAULT_PROTOCOL_VERSION
            };
            jsonrpc_ok(
                id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "dsh-benchmark",
                        "version": host.app_version()
                    },
                    "instructions": SERVER_INSTRUCTIONS
                }),
            )
        }
        "ping" => jsonrpc_ok(id, json!({})),
        "tools/list" => jsonrpc_ok(id, json!({ "tools": list_tools() })),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return Some(jsonrpc_err(id, -32602, "missing tool name"));
            };
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match call_tool(host, name, args) {
                Ok(value) => {
                    let text = serde_json::to_string_pretty(&value)
                        .unwrap_or_else(|_| value.to_string());
                    jsonrpc_ok(
                        id,
                        json!({
                            "content": [{ "type": "text", "text": text }],
                            "structuredContent": value,
                            "isError": false
                        }),
                    )
                }
                Err(ToolCallError::Execution(message)) => jsonrpc_ok(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": message }],
                        "isError": true
                    }),
                ),
                Err(ToolCallError::UnknownTool(message))
                | Err(ToolCallError::InvalidParams(message)) => jsonrpc_err(id, -32602, message),
            }
        }
        "resources/list" => jsonrpc_ok(id, list_resources()),
        "resources/read" => {
            let Some(uri) = params.get("uri").and_then(Value::as_str) else {
                return Some(jsonrpc_err(id, -32602, "missing resource uri"));
            };
            match read_resource(host, uri) {
                Ok(value) => jsonrpc_ok(id, value),
                Err((code, message)) => jsonrpc_err(id, code, message),
            }
        }
        other => jsonrpc_err(id, -32601, format!("method not found: {other}")),
    };

    Some(response)
}

pub fn handle_value<H: Host>(host: &H, msg: Value) -> Option<Value> {
    if let Value::Array(items) = msg {
        let mut responses = Vec::new();
        for item in items {
            if let Some(resp) = handle_single(host, item) {
                responses.push(resp);
            }
        }
        if responses.is_empty() {
            None
        } else {
            Some(Value::Array(responses))
        }
    } else {
        handle_single(host, msg)
    }
}

pub fn handle_json_str<H: Host>(host: &H, input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let response = match serde_json::from_str::<Value>(trimmed) {
        Ok(value) => handle_value(host, value)?,
        Err(error) => jsonrpc_err(Value::Null, -32700, format!("parse error: {error}")),
    };
    serde_json::to_string(&response).ok()
}
