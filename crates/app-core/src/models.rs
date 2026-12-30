use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TestPreset {
    pub id: String,
    pub name: String,
    pub agent_mode: String,
    pub permission: String,
    pub terminal_version: String,
    /// Seeded default preset; it is neither deletable nor renamable.
    pub is_default: bool,
    /// Enabled plugins, from `dsh-ops` and `dsh-live-compact`.
    pub plugins: Vec<String>,
    /// DeepSeek Harness run mode: `headless`, `web` or `desktop`.
    pub run_mode: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TestPresetInput {
    pub id: Option<String>,
    pub name: String,
    pub agent_mode: String,
    pub permission: String,
    pub terminal_version: String,
    #[serde(default)]
    pub plugins: Vec<String>,
    #[serde(default = "default_run_mode")]
    pub run_mode: String,
}

fn default_run_mode() -> String {
    "desktop".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub theme: String,
    /// Custom installation directory of DeepSeek Harness Desktop.
    #[serde(default)]
    pub dsh_install_dir: Option<String>,
    /// Local checkout of the dsh-ops source tree, chosen through a native folder picker.
    #[serde(default)]
    pub dsh_ops_source_dir: Option<String>,
    /// Local checkout of the dsh-live-compact source tree, chosen through a native folder picker.
    #[serde(default)]
    pub dsh_live_compact_source_dir: Option<String>,
    /// Whether to auto-start the embedded MCP HTTP server when the desktop app launches.
    #[serde(default = "default_mcp_enabled")]
    pub mcp_enabled: bool,
    /// Preferred TCP port for the embedded MCP HTTP server (`0` picks a random port).
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
}

fn default_mcp_enabled() -> bool {
    true
}

fn default_mcp_port() -> u16 {
    9421
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            dsh_install_dir: None,
            dsh_ops_source_dir: None,
            dsh_live_compact_source_dir: None,
            mcp_enabled: default_mcp_enabled(),
            mcp_port: default_mcp_port(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "modelType", content = "data", rename_all = "snake_case")]
pub enum AnyModel {
    Settings(Settings),
    TestPreset(TestPreset),
}

impl AnyModel {
    pub fn id(&self) -> &str {
        match self {
            Self::TestPreset(model) => &model.id,
            Self::Settings(_) => "app",
        }
    }

    pub fn model_type(&self) -> &'static str {
        match self {
            Self::TestPreset(_) => "test_preset",
            Self::Settings(_) => "settings",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ModelChange {
    Upsert { created: bool },
    Delete,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UpdateSource {
    Window { label: String },
    Background,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ModelPayload {
    pub model: AnyModel,
    pub change: ModelChange,
    pub update_source: UpdateSource,
}