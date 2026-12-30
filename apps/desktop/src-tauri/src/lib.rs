use app_core::{ModelPayload, QueryManager};
use std::sync::mpsc;
use std::time::Duration;
use tauri::{Emitter, Manager};

mod bench;
mod embedded_runtime;
mod logging;
mod rpc;

pub struct ManagedMcpServer(std::sync::Mutex<Option<dsh_mcp_server::http::HttpServerHandle>>);

impl ManagedMcpServer {
    fn new(initial: Option<dsh_mcp_server::http::HttpServerHandle>) -> Self {
        Self(std::sync::Mutex::new(initial))
    }

    fn build_status(
        guard: &Option<dsh_mcp_server::http::HttpServerHandle>,
        settings: &app_core::Settings,
        config_root: &std::path::Path,
    ) -> app_rpc_schema::McpServerStatus {
        let discovery_path = dsh_mcp_server::discovery::discovery_path(config_root)
            .to_string_lossy()
            .into_owned();
        match guard {
            Some(server) => {
                let info = server.info();
                app_rpc_schema::McpServerStatus {
                    running: true,
                    url: Some(info.url.clone()),
                    health_url: Some(format!("http://{}:{}/health", info.host, info.port)),
                    host: info.host.clone(),
                    port: Some(info.port),
                    configured_port: settings.mcp_port,
                    auto_start: settings.mcp_enabled,
                    discovery_path,
                    mode: Some(info.mode.clone()),
                    started_at: Some(info.started_at.clone()),
                }
            }
            None => app_rpc_schema::McpServerStatus {
                running: false,
                url: None,
                health_url: None,
                host: "127.0.0.1".to_string(),
                port: None,
                configured_port: settings.mcp_port,
                auto_start: settings.mcp_enabled,
                discovery_path,
                mode: None,
                started_at: None,
            },
        }
    }

    pub fn status(
        &self,
        settings: &app_core::Settings,
        config_root: &std::path::Path,
    ) -> app_rpc_schema::McpServerStatus {
        let guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        Self::build_status(&guard, settings, config_root)
    }

    pub fn start(
        &self,
        ctx: rpc::AppCtx,
        config_root: std::path::PathBuf,
        port_override: Option<u16>,
        settings: &app_core::Settings,
    ) -> Result<app_rpc_schema::McpServerStatus, app_commands::Error> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut existing) = guard.take() {
            existing.shutdown();
        }
        let requested_port = port_override.unwrap_or(settings.mcp_port);
        if requested_port != 0 && requested_port < 1024 {
            return Err(app_commands::Error::Validation(
                "MCP 端口必须为 0（随机端口）或 1024–65535".to_string(),
            ));
        }
        let server =
            dsh_mcp_server::http::start(ctx, config_root.clone(), Some(requested_port), "desktop")
                .map_err(|error| {
                    app_commands::Error::Runner(format!("启动 MCP 服务失败：{error}"))
                })?;
        log::info!("MCP HTTP server listening at {}", server.url());
        *guard = Some(server);
        Ok(Self::build_status(&guard, settings, &config_root))
    }

    pub fn stop(
        &self,
        settings: &app_core::Settings,
        config_root: &std::path::Path,
    ) -> app_rpc_schema::McpServerStatus {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut server) = guard.take() {
            log::info!("stopping MCP HTTP server at {}", server.url());
            server.shutdown();
        }
        Self::build_status(&guard, settings, config_root)
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.0.lock()
            && let Some(mut server) = guard.take()
        {
            server.shutdown();
        }
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app_dir = match app.path().data_dir() {
                Ok(base) => base.join("tranquillitatis-lab").join("dsh-benchmark"),
                Err(_) => app
                    .path()
                    .app_data_dir()
                    .map_err(|error| std::io::Error::other(error.to_string()))?,
            };
            std::fs::create_dir_all(&app_dir)?;

            // The file-backed logger replaces the default stderr logging once
            // the app data directory is known.
            logging::init(&app_dir);

            if let Some(legacy) = app_core::migrate_legacy_config_root()
                .map_err(|error| std::io::Error::other(error.to_string()))?
            {
                log::info!("migrated legacy configuration from {}", legacy.display());
            }
            let config_root = app_core::default_config_root()
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            std::fs::create_dir_all(&config_root)?;

            let (events_tx, events_rx) = mpsc::channel::<ModelPayload>();
            let database = QueryManager::new(config_root.clone(), events_tx);
            database.bootstrap()?;
            database
                .fail_stale_benchmark_runs("application restarted while a benchmark was running")?;
            log::info!("config root at {}", config_root.display());

            app.manage(database.clone());
            app.manage(rpc::ConfigRoot(config_root.clone()));

            app.manage(rpc::build_router());

            let benchmark_root = app_dir.join("bench").join("runs");
            std::fs::create_dir_all(&benchmark_root)?;
            app.manage(bench::BenchmarkRoot(benchmark_root));
            let mut extra_roots = Vec::new();
            match embedded_runtime::ensure_extracted(&app_dir) {
                Ok(extracted_root) => {
                    log::info!(
                        "embedded benchmark runtime ready at {}",
                        extracted_root.display()
                    );
                    extra_roots.push(extracted_root);
                }
                Err(error) => {
                    log::warn!("failed to extract embedded benchmark runtime: {error}");
                }
            }
            if let Ok(resource_dir) = app.path().resource_dir() {
                extra_roots.push(resource_dir);
            }
            let supervisor = bench_runner::Supervisor::from_env_with_extra_roots(&extra_roots)
                .map(|supervisor| {
                    log::info!(
                        "benchmark runtime active at {}",
                        supervisor.repo_root().display()
                    );
                    Some(supervisor)
                })
                .unwrap_or_else(|error| {
                    log::warn!("benchmark supervisor unavailable: {error}");
                    None
                });
            app.manage(bench::Supervised::new(supervisor, app.handle().clone()));

            let app_settings = database.get_settings().unwrap_or_default();
            let mcp_disabled = std::env::var("DSH_BENCHMARK_MCP_DISABLE")
                .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true"))
                .unwrap_or(false);
            let mcp_handle = if mcp_disabled {
                log::info!("embedded MCP HTTP server disabled via DSH_BENCHMARK_MCP_DISABLE");
                None
            } else if !app_settings.mcp_enabled {
                log::info!("embedded MCP HTTP server auto-start disabled in settings");
                None
            } else {
                let env_port = std::env::var("DSH_BENCHMARK_MCP_PORT")
                    .ok()
                    .and_then(|v| v.trim().parse::<u16>().ok());
                let port_override = match env_port {
                    Some(port) => Some(port),
                    None if app_settings.mcp_port == dsh_mcp_server::http::DEFAULT_MCP_PORT => None,
                    None => Some(app_settings.mcp_port),
                };
                match dsh_mcp_server::http::start(
                    rpc::AppCtx::for_mcp(app.handle().clone()),
                    config_root,
                    port_override,
                    "desktop",
                ) {
                    Ok(server) => {
                        log::info!("embedded MCP HTTP server listening at {}", server.url());
                        Some(server)
                    }
                    Err(error) => {
                        log::warn!("failed to start embedded MCP HTTP server: {error}");
                        None
                    }
                }
            };
            app.manage(ManagedMcpServer::new(mcp_handle));

            // Local model writes are forwarded immediately, in batches, so the
            // window that made the write gets a fast echo and other windows stay
            // in sync.
            let emitter_handle = app.handle().clone();
            std::thread::spawn(move || {
                while let Ok(first) = events_rx.recv() {
                    let mut batch = vec![first];
                    while let Ok(next) = events_rx.try_recv() {
                        batch.push(next);
                        if batch.len() >= 200 {
                            break;
                        }
                    }

                    if let Err(error) = emitter_handle.emit("model_writes", &batch) {
                        log::error!("failed to emit model_writes: {error}");
                    }
                }
            });

            // Changes made by another process are discovered through the
            // outbox. Window-originated rows are skipped because the fast path
            // above already delivered them.
            let poller_database = database.clone();
            let poller_handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut cursor = match poller_database.latest_change_id() {
                    Ok(cursor) => cursor,
                    Err(error) => {
                        log::error!("failed to read model change cursor: {error}");
                        return;
                    }
                };

                loop {
                    match poller_database.poll_changes(cursor, 200) {
                        Ok((batch, next_cursor)) => {
                            cursor = next_cursor;
                            if !batch.is_empty() {
                                if let Err(error) = poller_handle.emit("model_writes", &batch) {
                                    log::error!("failed to emit polled model_writes: {error}");
                                }
                            }
                        }
                        Err(error) => log::warn!("model change poll failed: {error}"),
                    }

                    std::thread::sleep(Duration::from_secs(1));
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && bench::note_close_requested(
                    window.app_handle().state::<bench::Supervised>().inner(),
                    window,
                )
            {
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![rpc::rpc])
        .build(tauri::generate_context!())
        .expect("error while building the application");

    app.run(|app_handle, event| {
        // Closing the last window emits ExitRequested after CloseRequested is
        // allowed; menu/OS quits reach it directly. Cancel first, then let the
        // supervisor's exit callback call `app.exit(0)`.
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if bench::note_exit_requested(app_handle.state::<bench::Supervised>().inner()) {
                api.prevent_exit();
            }
        } else if matches!(event, tauri::RunEvent::Exit)
            && let Some(state) = app_handle.try_state::<ManagedMcpServer>()
        {
            state.shutdown();
        }
    });
}
