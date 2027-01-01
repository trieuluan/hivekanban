use anyhow::{self, Error as AnyhowError};
use axum::Router;
use deployment::{Deployment, DeploymentError};
use server::{DeploymentImpl, middleware::origin::validate_origin, routes};
use services::services::container::ContainerService;
use sqlx::Error as SqlxError;
use strip_ansi_escapes::strip;
use thiserror::Error;
use tokio_util::sync::CancellationToken;
use tower_http::validate_request::ValidateRequestHeaderLayer;
use tracing_subscriber::{EnvFilter, prelude::*};
use utils::{assets::asset_dir, port_file::write_port_file_with_proxy};

#[derive(Debug, Error)]
pub enum HiveKanbanError {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Sqlx(#[from] SqlxError),
    #[error(transparent)]
    Deployment(#[from] DeploymentError),
    #[error(transparent)]
    Other(#[from] AnyhowError),
}

// Electron and isolated dev builds may have different Cargo settings from
// the shell that launched them. Restore only the explicit dev build keys.
// Never accept arbitrary environment names from a marker.
#[cfg(debug_assertions)]
fn restore_dev_build_env() {
    for key in [
        "RUSTC_WRAPPER",
        "RUSTC_WORKSPACE_WRAPPER",
        "CARGO_BUILD_RUSTC_WRAPPER",
        "CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER",
        "CARGO_TARGET_DIR",
        "CARGO_BUILD_TARGET_DIR",
        "CARGO_INCREMENTAL",
        "CARGO_BUILD_INCREMENTAL",
        "CARGO_CACHE_RUSTC_INFO",
        "RUSTFLAGS",
        "CARGO_ENCODED_RUSTFLAGS",
        "CARGO_BUILD_RUSTFLAGS",
        "SCCACHE_DIR",
        "SCCACHE_CACHE_SIZE",
    ] {
        let marker = format!("HIVEKANBAN_DEV_RESTORE_{key}");
        let Some(saved) = std::env::var_os(&marker) else {
            continue;
        };
        // SAFETY: called only at the top of main, before Tokio, logging or
        // any threads are started. No other thread can read the environment.
        unsafe {
            std::env::remove_var(&marker);
            if saved.is_empty() {
                std::env::remove_var(key);
            } else if let Some(value) = saved.as_encoded_bytes().strip_prefix(b"x") {
                // The shell saved an ASCII prefix followed by the original OsStr.
                std::env::set_var(key, std::ffi::OsStr::from_encoded_bytes_unchecked(value));
            }
        }
    }
}

fn main() -> Result<(), HiveKanbanError> {
    #[cfg(debug_assertions)]
    restore_dev_build_env();
    #[cfg(unix)]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new(utils::mcp_lifetime::FLAG))
    {
        std::process::exit(utils::mcp_lifetime::supervise()?);
    }
    serve()
}

#[tokio::main]
async fn serve() -> Result<(), HiveKanbanError> {
    // Install rustls crypto provider before any TLS operations
    rustls::crypto::aws_lc_rs::default_provider()
        .install_default()
        .expect("Failed to install rustls crypto provider");

    let log_level = std::env::var("RUST_LOG").unwrap_or_else(|_| "info".to_string());
    let filter_string = format!(
        "warn,server={level},services={level},db={level},executors={level},deployment={level},local_deployment={level},utils={level},codex_core=off",
        level = log_level
    );
    let env_filter = EnvFilter::try_new(filter_string).expect("Failed to create tracing filter");
    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer().with_filter(env_filter))
        .init();

    // Create asset directory if it doesn't exist
    if !asset_dir().exists() {
        std::fs::create_dir_all(asset_dir())?;
    }
    executors::plugins::migrate_mcp_registry(&asset_dir())
        .map_err(|error| anyhow::anyhow!("MCP migration failed: {error}"))?;

    // Copy old database to new location for safe downgrades
    let old_db = asset_dir().join("db.sqlite");
    let new_db = asset_dir().join("db.v2.sqlite");
    if !new_db.exists() && old_db.exists() {
        tracing::info!(
            "Copying database to new location: {:?} -> {:?}",
            old_db,
            new_db
        );
        std::fs::copy(&old_db, &new_db).expect("Failed to copy database file");
        tracing::info!("Database copy complete");
    }

    let shutdown_token = CancellationToken::new();

    let deployment = DeploymentImpl::new(shutdown_token.clone()).await?;
    deployment
        .container()
        .cleanup_orphan_executions()
        .await
        .map_err(DeploymentError::from)?;
    deployment
        .container()
        .backfill_before_head_commits()
        .await
        .map_err(DeploymentError::from)?;
    deployment
        .container()
        .backfill_repo_names()
        .await
        .map_err(DeploymentError::from)?;
    // Projects with no board columns at all get the standard set (once).
    match services::services::project_config::backfill_default_statuses(&deployment.db().pool).await
    {
        Ok(0) => {}
        Ok(n) => tracing::info!("seeded default board columns for {n} project(s)"),
        Err(e) => tracing::warn!("could not seed default board columns: {e}"),
    }
    // Projects with no tags at all get the standard tags (once).
    match services::services::project_config::backfill_default_tags(&deployment.db().pool).await {
        Ok(0) => {}
        Ok(n) => tracing::info!("seeded default tags for {n} project(s)"),
        Err(e) => tracing::warn!("could not seed default tags: {e}"),
    }
    // Every project gets a "Cancelled" column for dropped cards (once).
    match services::services::project_config::backfill_cancelled_statuses(&deployment.db().pool)
        .await
    {
        Ok(0) => {}
        Ok(n) => tracing::info!("added a Cancelled column to {n} project(s)"),
        Err(e) => tracing::warn!("could not add Cancelled columns: {e}"),
    }

    // CLI subcommands for the static config: `export [path]` / `import [path]`.
    // These run against the DB and exit without starting the HTTP server. An
    // unknown first arg falls through to normal server startup.
    {
        use services::services::project_config;
        let mut cli = std::env::args().skip(1);
        match cli.next().as_deref() {
            Some("export") => {
                let path = cli
                    .next()
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(project_config::config_path);
                project_config::export_to_path(&deployment.db().pool, &path).await?;
                println!("Exported static config to {}", path.display());
                return Ok(());
            }
            Some("import") => {
                let path = cli
                    .next()
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(project_config::config_path);
                let summary =
                    project_config::import_from_path(&deployment.db().pool, &path).await?;
                println!(
                    "Imported {} project(s), {} repo(s), {} link(s){} from {}",
                    summary.projects,
                    summary.repos,
                    summary.links,
                    if summary.profiles_applied {
                        ", executor profiles applied"
                    } else {
                        ""
                    },
                    path.display()
                );
                return Ok(());
            }
            _ => {}
        }
    }

    executors::browser_driver::prepare();

    // Preload global executor options cache for all executors with DEFAULT presets
    tokio::spawn(async move {
        executors::executors::utils::preload_global_executor_options_cache().await;
    });
    let port = std::env::var("BACKEND_PORT")
        .or_else(|_| std::env::var("PORT"))
        .ok()
        .and_then(|s| {
            // Remove any ANSI codes, then turn into String
            let cleaned =
                String::from_utf8(strip(s.as_bytes())).expect("UTF-8 after stripping ANSI");
            cleaned.trim().parse::<u16>().ok()
        })
        .unwrap_or_else(|| {
            tracing::info!("No PORT environment variable set, using port 0 for auto-assignment");
            0
        }); // Use 0 to find free port if no specific port provided

    let proxy_port = std::env::var("PREVIEW_PROXY_PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .unwrap_or(0);

    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());

    let main_listener = tokio::net::TcpListener::bind(format!("{host}:{port}")).await?;
    let actual_main_port = main_listener.local_addr()?.port();

    let proxy_listener = tokio::net::TcpListener::bind(format!("{host}:{proxy_port}")).await?;
    let actual_proxy_port = proxy_listener.local_addr()?.port();

    let _discovery_lock = write_port_file_with_proxy(actual_main_port, Some(actual_proxy_port))
        .await
        .map_err(|e| tracing::warn!("Port discovery unavailable for this instance: {e}"))
        .ok();

    tracing::info!(
        "Main server on :{}, Preview proxy on :{}",
        actual_main_port,
        actual_proxy_port
    );

    deployment
        .listeners_ready(main_listener.local_addr()?, actual_proxy_port)
        .await;

    let app_router = routes::router(deployment.clone());

    // Seed the origin-check middleware with the saved config's allowed origins
    // (env var VK_ALLOWED_ORIGINS is the fallback when the config list is empty).
    server::middleware::origin::set_allowed_origins(
        &deployment.config().read().await.allowed_origins,
    );

    // ADR-026: start the embedded 9router in the background if enabled.
    services::services::nine_router::spawn_autostart(
        deployment.config().read().await.nine_router.clone(),
    );

    // ADR-055: recover any persistent git confirmations interrupted while executing.
    match db::models::pending_git_confirmation::PendingGitConfirmation::recover_interrupted_executing(
        &deployment.db().pool,
    )
    .await
    {
        Ok(0) => {}
        Ok(n) => tracing::warn!("Recovered {n} interrupted executing git confirmation(s)"),
        Err(e) => tracing::warn!("Failed to recover interrupted git confirmations: {e}"),
    }

    if let Err(e) = server::routes::workspaces::create::restore_captains(&deployment).await {
        tracing::warn!("Captain watchers could not resume: {e}");
    }
    // ADR-050: start the backend session wake-up scheduler.
    let usage_pool = deployment.db().pool.clone();
    tokio::spawn(async move {
        if let Err(err) = services::services::remediation::meter::replay(&usage_pool).await {
            tracing::warn!(%err,"Usage replay interrupted, resuming next startup");
        }
        use services::services::remediation::meter;
        if let Err(err) = meter::recalculate(&usage_pool, false).await {
            tracing::warn!(%err,"Could not fill missing usage prices");
        }
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(300)).await;
            if usage_pool.is_closed() {
                break;
            }
            if let Ok(Err(err)) = tokio::task::spawn_blocking(meter::pricing::refresh).await {
                tracing::warn!(%err,"Could not refresh local prices");
            }
        }
    });
    server::routes::resources::spawn(deployment.clone(), shutdown_token.clone());
    routes::config::versions::spawn(shutdown_token.clone());
    server::notifications::spawn(deployment.clone(), shutdown_token.clone());
    server::wakeup_scheduler::spawn(deployment.clone(), shutdown_token.clone());

    // Production only: open browser, unless suppressed (e.g. when embedded by a
    // native host like the macOS app, which provides its own UI).
    if !cfg!(debug_assertions) && std::env::var("VK_DISABLE_BROWSER_OPEN").is_err() {
        tracing::info!("Opening browser...");
        let browser_port = actual_main_port;
        tokio::spawn(async move {
            if let Err(e) =
                utils::browser::open_browser(&format!("http://127.0.0.1:{browser_port}")).await
            {
                tracing::warn!(
                    "Failed to open browser automatically: {}. Please open http://127.0.0.1:{} manually.",
                    e,
                    browser_port
                );
            }
        });
    }

    let proxy_router: Router = routes::preview::subdomain_router(deployment.clone())
        .layer(ValidateRequestHeaderLayer::custom(validate_origin));

    let main_shutdown = shutdown_token.clone();
    let proxy_shutdown = shutdown_token.clone();

    let main_server = axum::serve(main_listener, app_router)
        .with_graceful_shutdown(async move { main_shutdown.cancelled().await });
    let proxy_server = axum::serve(proxy_listener, proxy_router)
        .with_graceful_shutdown(async move { proxy_shutdown.cancelled().await });

    let main_handle = tokio::spawn(async move {
        if let Err(e) = main_server.await {
            tracing::error!("Main server error: {}", e);
        }
    });
    let proxy_handle = tokio::spawn(async move {
        if let Err(e) = proxy_server.await {
            tracing::error!("Preview proxy error: {}", e);
        }
    });

    tokio::select! {
        _ = shutdown_signal() => {
            tracing::info!("Shutdown signal received");
        }
        _ = main_handle => {}
        _ = proxy_handle => {}
    }

    shutdown_token.cancel();

    perform_cleanup_actions(&deployment).await;

    Ok(())
}

pub async fn shutdown_signal() {
    // Always wait for Ctrl+C
    let ctrl_c = async {
        if let Err(e) = tokio::signal::ctrl_c().await {
            tracing::error!("Failed to install Ctrl+C handler: {e}");
        }
    };

    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};

        // Try to install SIGTERM handler, but don't panic if it fails
        let terminate = async {
            if let Ok(mut sigterm) = signal(SignalKind::terminate()) {
                sigterm.recv().await;
            } else {
                tracing::error!("Failed to install SIGTERM handler");
                // Fallback: never resolves
                std::future::pending::<()>().await;
            }
        };

        tokio::select! {
            _ = ctrl_c => {},
            _ = terminate => {},
        }
    }

    #[cfg(not(unix))]
    {
        // Only ctrl_c is available, so just await it
        ctrl_c.await;
    }
}

pub async fn perform_cleanup_actions(deployment: &DeploymentImpl) {
    deployment
        .container()
        .kill_all_running_processes()
        .await
        .expect("Failed to cleanly kill running execution processes");
}
