use app_core::{ModelPayload, QueryManager};
use std::sync::mpsc;
use std::time::Duration;
use tauri::{Emitter, Manager};

mod bench;
mod embedded_runtime;
mod logging;
mod rpc;

struct ManagedMcpServer(std::sync::Mutex<Option<dsh_mcp_server::http::HttpServerHandle>>);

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

            let mcp_disabled = std::env::var("DSH_BENCHMARK_MCP_DISABLE")
                .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true"))
                .unwrap_or(false);
            let mcp_handle = if mcp_disabled {
                log::info!("embedded MCP HTTP server disabled via DSH_BENCHMARK_MCP_DISABLE");
                None
            } else {
                let port_override = std::env::var("DSH_BENCHMARK_MCP_PORT")
                    .ok()
                    .and_then(|v| v.trim().parse::<u16>().ok());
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
            app.manage(ManagedMcpServer(std::sync::Mutex::new(mcp_handle)));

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
            && let Ok(mut guard) = state.0.lock()
            && let Some(mut server) = guard.take()
        {
            server.shutdown();
        }
    });
}
