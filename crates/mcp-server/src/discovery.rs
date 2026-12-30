//! Discovery file (`mcp-server.json`) so third-party harnesses and the
//! stdio proxy can locate a running `dsh-benchmark` MCP HTTP server.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const DISCOVERY_FILENAME: &str = "mcp-server.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInfo {
    pub url: String,
    pub host: String,
    pub port: u16,
    pub pid: u32,
    pub started_at: String,
    pub mode: String,
}

pub fn discovery_path(config_root: &Path) -> PathBuf {
    config_root.join(DISCOVERY_FILENAME)
}

/// Atomically write `mcp-server.json` via temporary file + rename.
pub fn write_discovery(config_root: &Path, info: &McpServerInfo) -> io::Result<PathBuf> {
    fs::create_dir_all(config_root)?;
    let path = discovery_path(config_root);
    let tmp = config_root.join(format!(
        "{DISCOVERY_FILENAME}.{}.tmp",
        std::process::id()
    ));
    let json = serde_json::to_string_pretty(info)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(path)
}

/// Read `mcp-server.json`; returns `None` if missing or invalid.
pub fn read_discovery(config_root: &Path) -> Option<McpServerInfo> {
    let text = fs::read_to_string(discovery_path(config_root)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Remove `mcp-server.json` only if it belongs to `pid`.
pub fn remove_discovery_if_pid(config_root: &Path, pid: u32) {
    let path = discovery_path(config_root);
    let Ok(text) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(info) = serde_json::from_str::<McpServerInfo>(&text) else {
        return;
    };
    if info.pid == pid {
        let _ = fs::remove_file(&path);
    }
}
