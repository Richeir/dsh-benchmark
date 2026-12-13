use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub body: String,
    pub sort_priority: f64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EntryInput {
    /// Omit or pass `None` to create a new entry.
    pub id: Option<String>,
    pub workspace_id: String,
    pub title: String,
    pub body: String,
    pub sort_priority: Option<f64>,
}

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
    pub last_workspace_id: Option<String>,
    /// Local checkout of the dsh-ops source tree, chosen through a native folder picker.
    #[serde(default)]
    pub dsh_ops_source_dir: Option<String>,
    /// Local checkout of the dsh-live-compact source tree, chosen through a native folder picker.
    #[serde(default)]
    pub dsh_live_compact_source_dir: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            last_workspace_id: None,
            dsh_ops_source_dir: None,
            dsh_live_compact_source_dir: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "modelType", content = "data", rename_all = "snake_case")]
pub enum AnyModel {
    Workspace(Workspace),
    Entry(Entry),
    Settings(Settings),
    TestPreset(TestPreset),
}

impl AnyModel {
    pub fn id(&self) -> &str {
        match self {
            Self::Workspace(model) => &model.id,
            Self::Entry(model) => &model.id,
            Self::TestPreset(model) => &model.id,
            Self::Settings(_) => "app",
        }
    }

    pub fn model_type(&self) -> &'static str {
        match self {
            Self::Workspace(_) => "workspace",
            Self::Entry(_) => "entry",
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
