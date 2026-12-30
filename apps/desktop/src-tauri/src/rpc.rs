use app_commands::{Error as CommandError, Host};
use app_core::{BenchmarkRun, QueryManager};
use app_rpc::{RpcError, RpcRouter, rpc_handler_async};
use app_rpc_schema::{
    AppMetadata, AppMetadataReq, BenchmarkArtifactReadReq, BenchmarkArtifactReadRes,
    BenchmarkDatasetCatalogReq, BenchmarkDatasetCatalogRes,
    BenchmarkExportSessionReq, BenchmarkExportSessionRes, BenchmarkMirroredSession,
    BenchmarkPerformance, BenchmarkPerformanceReq, BenchmarkProfileInspect,
    BenchmarkProfileInspectReq, BenchmarkRunCancelReq, BenchmarkRunDeleteReq, BenchmarkRunDetail,
    BenchmarkRunEventsReq, BenchmarkRunEventsRes, BenchmarkRunGetReq, BenchmarkRunListReq,
    BenchmarkRunOpenDirectoryReq, BenchmarkRunStartReq, BenchmarkRunStartRes, BenchmarkSettings,
    BenchmarkSettingsGetReq, BenchmarkSettingsSetReq, BenchmarkTaskCancelReq,
    BenchmarkTaskCatalogItem, BenchmarkTaskCatalogReq, BenchmarkTaskRerunReq, DatabaseInfo, DatabaseInfoReq,
    McpServerStatus, McpStartReq, McpStatusReq, McpStopReq, OpenDatabaseDirectoryReq,
    PickDirectoryReq, PluginBuildInstallReq, PluginBuildInstallRes, PluginDiagnostics,
    PluginDiagnosticsReq, SaveTextFileReq, Settings, SettingsGetReq,
    SettingsSetReq, SwebenchDiagnostics, SwebenchDiagnosticsReq, SwebenchQuickSetupReq,
    SwebenchQuickSetupRes, SystemStatus, SystemStatusReq, TestPreset, TestPresetDeleteReq,
    TestPresetListReq, TestPresetUpsertReq,
};
use serde_json::Value;
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::bench::{BenchmarkRoot, Supervised};

#[derive(Clone)]
pub struct ConfigRoot(pub std::path::PathBuf);

#[derive(Clone)]
pub struct AppCtx {
    database: QueryManager,
    window_label: String,
    app_version: String,
    config_root: std::path::PathBuf,
    benchmark_root: std::path::PathBuf,
    supervised: Supervised,
    app_handle: tauri::AppHandle,
}

impl AppCtx {
    /// Build a command context for the embedded MCP HTTP server.
    pub fn for_mcp(app_handle: tauri::AppHandle) -> Self {
        Self {
            database: app_handle.state::<QueryManager>().inner().clone(),
            window_label: "mcp".to_string(),
            app_version: app_handle.package_info().version.to_string(),
            config_root: app_handle.state::<ConfigRoot>().inner().0.clone(),
            benchmark_root: app_handle.state::<BenchmarkRoot>().inner().0.clone(),
            supervised: app_handle.state::<Supervised>().inner().clone(),
            app_handle,
        }
    }
}

impl Host for AppCtx {
    fn db(&self) -> &QueryManager {
        &self.database
    }

    fn client_id(&self) -> &str {
        &self.window_label
    }

    fn app_version(&self) -> String {
        self.app_version.clone()
    }

    fn config_root(&self) -> &std::path::Path {
        &self.config_root
    }

    fn benchmark_root(&self) -> std::path::PathBuf {
        self.benchmark_root.clone()
    }

    fn benchmark_repo_root(&self) -> Option<std::path::PathBuf> {
        self.supervised.repo_root()
    }

    fn check_benchmark(
        &self,
        request: &app_commands::BenchmarkRequest,
        source_home: &std::path::Path,
    ) -> Result<(), CommandError> {
        crate::bench::preflight(&self.supervised, request, source_home)
    }

    fn start_benchmark(
        &self,
        run_id: &str,
        request: &app_commands::BenchmarkRequest,
    ) -> Result<(), CommandError> {
        crate::bench::start_benchmark(&self.supervised, &self.database, run_id, request)
    }

    fn cancel_benchmark(&self, run_id: &str) -> Result<(), CommandError> {
        crate::bench::cancel_benchmark(&self.supervised, run_id)
    }

    fn delete_benchmark_artifacts(
        &self,
        root: &std::path::Path,
        dir: &std::path::Path,
    ) -> Result<(), CommandError> {
        bench_runner::Supervisor::delete_artifacts(root, dir)
            .map_err(|error| CommandError::Runner(error.to_string()))
    }

    fn export_benchmark_sessions(
        &self,
        artifact_dir: &std::path::Path,
        target_home: &std::path::Path,
    ) -> Result<Vec<BenchmarkMirroredSession>, CommandError> {
        crate::bench::export_sessions(&self.supervised, artifact_dir, target_home)
    }
}

pub fn build_router() -> RpcRouter<AppCtx> {
    let mut router = RpcRouter::new();

    router.register("app_metadata", rpc_handler_async!(app_metadata));
    router.register("settings_get", rpc_handler_async!(settings_get));
    router.register("settings_set", rpc_handler_async!(settings_set));
    router.register("system_status", rpc_handler_async!(system_status));
    router.register("test_preset_list", rpc_handler_async!(test_preset_list));
    router.register("test_preset_upsert", rpc_handler_async!(test_preset_upsert));
    router.register("test_preset_delete", rpc_handler_async!(test_preset_delete));
    router.register("pick_directory", rpc_handler_async!(pick_directory));
    router.register("save_text_file", rpc_handler_async!(save_text_file));
    router.register("database_info", rpc_handler_async!(database_info));
    router.register(
        "open_database_directory",
        rpc_handler_async!(open_database_directory),
    );
    router.register(
        "benchmark_run_start",
        rpc_handler_async!(benchmark_run_start),
    );
    router.register("benchmark_run_list", rpc_handler_async!(benchmark_run_list));
    router.register("benchmark_run_get", rpc_handler_async!(benchmark_run_get));
    router.register(
        "benchmark_run_cancel",
        rpc_handler_async!(benchmark_run_cancel),
    );
    router.register(
        "benchmark_task_cancel",
        rpc_handler_async!(benchmark_task_cancel),
    );
    router.register(
        "benchmark_task_rerun",
        rpc_handler_async!(benchmark_task_rerun),
    );
    router.register(
        "benchmark_run_delete",
        rpc_handler_async!(benchmark_run_delete),
    );
    router.register(
        "benchmark_artifact_read",
        rpc_handler_async!(benchmark_artifact_read),
    );
    router.register(
        "benchmark_run_open_directory",
        rpc_handler_async!(benchmark_run_open_directory),
    );
    router.register(
        "benchmark_export_session",
        rpc_handler_async!(benchmark_export_session),
    );
    router.register(
        "benchmark_run_events",
        rpc_handler_async!(benchmark_run_events),
    );
    router.register(
        "benchmark_performance",
        rpc_handler_async!(benchmark_performance),
    );
    router.register(
        "benchmark_settings_get",
        rpc_handler_async!(benchmark_settings_get),
    );
    router.register(
        "benchmark_settings_set",
        rpc_handler_async!(benchmark_settings_set),
    );
    router.register(
        "benchmark_task_catalog",
        rpc_handler_async!(benchmark_task_catalog),
    );
    router.register(
        "benchmark_dataset_catalog",
        rpc_handler_async!(benchmark_dataset_catalog),
    );
    router.register(
        "benchmark_profile_inspect",
        rpc_handler_async!(benchmark_profile_inspect),
    );
    router.register(
        "plugin_diagnostics",
        rpc_handler_async!(plugin_diagnostics),
    );
    router.register(
        "plugin_build_install",
        rpc_handler_async!(plugin_build_install),
    );
    router.register(
        "swebench_diagnostics",
        rpc_handler_async!(swebench_diagnostics),
    );
    router.register(
        "swebench_quick_setup",
        rpc_handler_async!(swebench_quick_setup),
    );
    router.register("mcp_status", rpc_handler_async!(mcp_status));
    router.register("mcp_start", rpc_handler_async!(mcp_start));
    router.register("mcp_stop", rpc_handler_async!(mcp_stop));

    router
}

#[tauri::command]
pub async fn rpc(
    window: WebviewWindow,
    cmd: String,
    payload: Option<Value>,
    router: State<'_, RpcRouter<AppCtx>>,
) -> Result<Value, RpcError> {
    let ctx = AppCtx {
        database: window.state::<QueryManager>().inner().clone(),
        window_label: window.label().to_string(),
        app_version: window.app_handle().package_info().version.to_string(),
        config_root: window.state::<ConfigRoot>().inner().0.clone(),
        benchmark_root: window.state::<BenchmarkRoot>().inner().0.clone(),
        supervised: window.state::<Supervised>().inner().clone(),
        app_handle: window.app_handle().clone(),
    };

    router.dispatch(&cmd, payload.unwrap_or_default(), &ctx).await
}

async fn app_metadata(ctx: AppCtx, request: AppMetadataReq) -> Result<AppMetadata, CommandError> {
    Ok(app_commands::app_metadata(&ctx, request)?)
}

async fn settings_get(ctx: AppCtx, request: SettingsGetReq) -> Result<Settings, CommandError> {
    Ok(app_commands::settings_get(&ctx, request)?)
}

async fn settings_set(ctx: AppCtx, request: SettingsSetReq) -> Result<Settings, CommandError> {
    Ok(app_commands::settings_set(&ctx, request)?)
}

async fn system_status(
    ctx: AppCtx,
    request: SystemStatusReq,
) -> Result<SystemStatus, CommandError> {
    Ok(app_commands::system_status(&ctx, request)?)
}

async fn test_preset_list(
    ctx: AppCtx,
    request: TestPresetListReq,
) -> Result<Vec<TestPreset>, CommandError> {
    Ok(app_commands::test_preset_list(&ctx, request)?)
}

async fn test_preset_upsert(
    ctx: AppCtx,
    request: TestPresetUpsertReq,
) -> Result<TestPreset, CommandError> {
    Ok(app_commands::test_preset_upsert(&ctx, request)?)
}

async fn test_preset_delete(ctx: AppCtx, request: TestPresetDeleteReq) -> Result<(), CommandError> {
    Ok(app_commands::test_preset_delete(&ctx, request)?)
}

async fn database_info(
    ctx: AppCtx,
    request: DatabaseInfoReq,
) -> Result<DatabaseInfo, CommandError> {
    Ok(app_commands::database_info(&ctx, request)?)
}

/// Show the platform's native folder picker; `None` means the user cancelled.
///
/// Commands run off the main thread, so the blocking picker variant is the
/// supported one here.
async fn pick_directory(
    ctx: AppCtx,
    request: PickDirectoryReq,
) -> Result<Option<String>, CommandError> {
    let title = request.title.unwrap_or_else(|| "选择文件夹".to_string());
    let picked = ctx
        .app_handle
        .dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder();

    let Some(path) = picked else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|error| CommandError::Validation(format!("无法解析所选路径：{error}")))?;

    Ok(Some(path.to_string_lossy().into_owned()))
}

async fn save_text_file(
    ctx: AppCtx,
    request: SaveTextFileReq,
) -> Result<Option<String>, CommandError> {
    let title = request.title.unwrap_or_else(|| "保存文件".to_string());
    let mut dialog = ctx
        .app_handle
        .dialog()
        .file()
        .set_title(title)
        .add_filter("Markdown", &["md"]);
    if let Some(default_name) = request.default_name.as_deref() {
        dialog = dialog.set_file_name(default_name);
    }
    let Some(path) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|error| CommandError::Validation(format!("无法解析保存路径：{error}")))?;
    std::fs::write(&path, request.content.as_bytes())
        .map_err(|error| CommandError::Runner(format!("写入文件失败：{error}")))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

async fn open_database_directory(
    ctx: AppCtx,
    request: OpenDatabaseDirectoryReq,
) -> Result<(), CommandError> {
    Ok(app_commands::open_database_directory(&ctx, request)?)
}

async fn benchmark_run_start(
    ctx: AppCtx,
    request: BenchmarkRunStartReq,
) -> Result<BenchmarkRunStartRes, CommandError> {
    Ok(app_commands::benchmark_run_start(&ctx, request)?)
}

async fn benchmark_run_list(
    ctx: AppCtx,
    request: BenchmarkRunListReq,
) -> Result<Vec<BenchmarkRun>, CommandError> {
    Ok(app_commands::benchmark_run_list(&ctx, request)?)
}

async fn benchmark_run_get(
    ctx: AppCtx,
    request: BenchmarkRunGetReq,
) -> Result<BenchmarkRunDetail, CommandError> {
    Ok(app_commands::benchmark_run_get(&ctx, request)?)
}

async fn benchmark_run_cancel(
    ctx: AppCtx,
    request: BenchmarkRunCancelReq,
) -> Result<(), CommandError> {
    Ok(app_commands::benchmark_run_cancel(&ctx, request)?)
}

async fn benchmark_task_cancel(
    ctx: AppCtx,
    request: BenchmarkTaskCancelReq,
) -> Result<(), CommandError> {
    Ok(app_commands::benchmark_task_cancel(&ctx, request)?)
}

async fn benchmark_task_rerun(
    ctx: AppCtx,
    request: BenchmarkTaskRerunReq,
) -> Result<(), CommandError> {
    Ok(app_commands::benchmark_task_rerun(&ctx, request)?)
}

async fn benchmark_run_delete(
    ctx: AppCtx,
    request: BenchmarkRunDeleteReq,
) -> Result<(), CommandError> {
    Ok(app_commands::benchmark_run_delete(&ctx, request)?)
}

async fn benchmark_artifact_read(
    ctx: AppCtx,
    request: BenchmarkArtifactReadReq,
) -> Result<BenchmarkArtifactReadRes, CommandError> {
    Ok(app_commands::benchmark_artifact_read(&ctx, request)?)
}

async fn benchmark_run_open_directory(
    ctx: AppCtx,
    request: BenchmarkRunOpenDirectoryReq,
) -> Result<(), CommandError> {
    Ok(app_commands::benchmark_run_open_directory(&ctx, request)?)
}

async fn benchmark_export_session(
    ctx: AppCtx,
    request: BenchmarkExportSessionReq,
) -> Result<BenchmarkExportSessionRes, CommandError> {
    Ok(app_commands::benchmark_export_session(&ctx, request)?)
}

async fn benchmark_run_events(
    ctx: AppCtx,
    request: BenchmarkRunEventsReq,
) -> Result<BenchmarkRunEventsRes, CommandError> {
    Ok(app_commands::benchmark_run_events(&ctx, request)?)
}

async fn benchmark_performance(
    ctx: AppCtx,
    request: BenchmarkPerformanceReq,
) -> Result<BenchmarkPerformance, CommandError> {
    Ok(app_commands::benchmark_performance(&ctx, request)?)
}

async fn benchmark_settings_get(
    ctx: AppCtx,
    request: BenchmarkSettingsGetReq,
) -> Result<BenchmarkSettings, CommandError> {
    Ok(app_commands::benchmark_settings_get(&ctx, request)?)
}

async fn benchmark_settings_set(
    ctx: AppCtx,
    request: BenchmarkSettingsSetReq,
) -> Result<BenchmarkSettings, CommandError> {
    Ok(app_commands::benchmark_settings_set(&ctx, request)?)
}

async fn benchmark_task_catalog(
    ctx: AppCtx,
    request: BenchmarkTaskCatalogReq,
) -> Result<Vec<BenchmarkTaskCatalogItem>, CommandError> {
    Ok(app_commands::benchmark_task_catalog(&ctx, request)?)
}

async fn benchmark_dataset_catalog(
    ctx: AppCtx,
    request: BenchmarkDatasetCatalogReq,
) -> Result<BenchmarkDatasetCatalogRes, CommandError> {
    Ok(app_commands::benchmark_dataset_catalog(&ctx, request)?)
}

async fn benchmark_profile_inspect(
    ctx: AppCtx,
    request: BenchmarkProfileInspectReq,
) -> Result<BenchmarkProfileInspect, CommandError> {
    Ok(app_commands::benchmark_profile_inspect(&ctx, request)?)
}

async fn plugin_diagnostics(
    ctx: AppCtx,
    request: PluginDiagnosticsReq,
) -> Result<PluginDiagnostics, CommandError> {
    Ok(app_commands::plugin_diagnostics(&ctx, request)?)
}

async fn plugin_build_install(
    ctx: AppCtx,
    request: PluginBuildInstallReq,
) -> Result<PluginBuildInstallRes, CommandError> {
    tauri::async_runtime::spawn_blocking(move || app_commands::plugin_build_install(&ctx, request))
        .await
        .map_err(|error| CommandError::Runner(format!("编译安装任务中断：{error}")))?
}

async fn swebench_diagnostics(
    ctx: AppCtx,
    request: SwebenchDiagnosticsReq,
) -> Result<SwebenchDiagnostics, CommandError> {
    tauri::async_runtime::spawn_blocking(move || app_commands::swebench_diagnostics(&ctx, request))
        .await
        .map_err(|error| CommandError::Runner(format!("SWE-Bench 环境检测中断：{error}")))?
}

async fn swebench_quick_setup(
    ctx: AppCtx,
    request: SwebenchQuickSetupReq,
) -> Result<SwebenchQuickSetupRes, CommandError> {
    tauri::async_runtime::spawn_blocking(move || app_commands::swebench_quick_setup(&ctx, request))
        .await
        .map_err(|error| CommandError::Runner(format!("SWE-Bench 快速准备中断：{error}")))?
}

async fn mcp_status(ctx: AppCtx, _request: McpStatusReq) -> Result<McpServerStatus, CommandError> {
    let settings = ctx.database.get_settings()?;
    Ok(ctx
        .app_handle
        .state::<crate::ManagedMcpServer>()
        .status(&settings, &ctx.config_root))
}

async fn mcp_start(ctx: AppCtx, request: McpStartReq) -> Result<McpServerStatus, CommandError> {
    let settings = ctx.database.get_settings()?;
    let config_root = ctx.config_root.clone();
    let app_handle = ctx.app_handle.clone();
    let mcp_ctx = AppCtx::for_mcp(app_handle.clone());
    app_handle
        .state::<crate::ManagedMcpServer>()
        .start(mcp_ctx, config_root, request.port, &settings)
}

async fn mcp_stop(ctx: AppCtx, _request: McpStopReq) -> Result<McpServerStatus, CommandError> {
    let settings = ctx.database.get_settings()?;
    Ok(ctx
        .app_handle
        .state::<crate::ManagedMcpServer>()
        .stop(&settings, &ctx.config_root))
}