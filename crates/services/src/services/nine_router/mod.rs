//! Managed 9router sidecar (see `docs/ADR/ADR-026-embedded-9router.md`).
//!
//! HiveKanban detects, installs, starts and stops a local
//! [9router](https://github.com/decolua/9router) instance. The router runs
//! detached in its own process group and outlives HiveKanban, because other
//! tools on the machine route through it too. Its PID and output live under
//! `<hivekanban home>/runtime/9router/`.
//!
//! A router that HiveKanban did not start (e.g. the user's own `9router --tray`)
//! is treated as *external*: HiveKanban reads its status but never starts a
//! second instance or stops it.
//!
//! Managed installs are versioned (see [`versions`]). Updates install the new
//! version side by side, boot it once on a scratch port with a scratch HOME
//! (smoke test), and only then switch to it; the old version is kept for
//! rollback.

mod advisor;
mod aliases;
pub mod api;
pub mod idle;
pub mod rotation;
pub mod routing;
mod versions;

pub use advisor::{
    ChainSlot, ComboRole, ComboSuggestions, ExcludedModel, ModelCheck, ProviderBilling,
    ProviderHealth, ProviderHealthStatus, ProviderSpend, QuotaWindow, RoleSuggestion,
    SuggestedModel,
};

use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::Duration,
};

use command_group::AsyncGroupChild;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use ts_rs::TS;
use utils::{command_ext::GroupSpawnNoWindowExt, shell::resolve_executable_path};

/// HiveRouter version HiveKanban installs by default (tested against).
pub const PINNED_VERSION: &str = "0.5.125";
pub const DEFAULT_PORT: u16 = 20128;
const PACKAGE_NAME: &str = "@trieuluan/hiverouter";
const BIN_NAME: &str = "hiverouter";
const LAUNCHER_SOURCE: &str = include_str!("launch-9router.cjs");
const LOG_FILE: &str = "9router.log";
const PID_FILE: &str = "9router.pid";
const MAX_LOG_LINES: usize = 1000;
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
const START_TIMEOUT: Duration = Duration::from_secs(45);

fn default_port() -> u16 {
    DEFAULT_PORT
}

/// User settings for the embedded router, stored in `Config.nine_router`.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct NineRouterSettings {
    /// Start 9router when HiveKanban boots (unless it is already running).
    #[serde(default)]
    pub auto_start: bool,
    /// Loopback port 9router listens on.
    #[serde(default = "default_port")]
    pub port: u16,
    /// User opted in to HiveKanban reading quotas and managing combos through
    /// 9router's local CLI token (ADR-027).
    #[serde(default)]
    pub allow_management: bool,
    /// Run agents through 9router with a combo per role (ADR-028).
    #[serde(default)]
    pub route_agents: bool,
    /// Combo used for each agent role.
    #[serde(default)]
    pub roles: routing::RoleCombos,
    /// Spread agent sessions across a combo's models, one provider per
    /// session (keeps prompt caches warm; ADR-036).
    #[serde(default)]
    pub rotate_per_session: bool,
    /// Executors that bypass HiveRouter and connect directly to their official provider.
    #[serde(default)]
    pub bypassed_agents: Vec<executors::executors::BaseCodingAgent>,
    // Last explicit combo per role while using Auto.
    #[serde(default)]
    pub auto_fallbacks: routing::RoleCombos,
}

impl Default for NineRouterSettings {
    fn default() -> Self {
        Self {
            auto_start: false,
            port: DEFAULT_PORT,
            allow_management: false,
            route_agents: false,
            roles: routing::RoleCombos::default(),
            auto_fallbacks: routing::RoleCombos::default(),
            rotate_per_session: false,
            bypassed_agents: Vec::new(),
        }
    }
}

impl NineRouterSettings {
    /// Optional background work must not send deleted combo names to the proxy.
    pub async fn live_role(&self, role: ComboRole) -> Option<String> {
        if !self.route_agents {
            return None;
        }
        probe(self.port)
            .await?
            .roles_for(self, None)
            .ok()?
            .get(role)
            .map(str::to_owned)
    }

    /// Keep discovery and launch on the same transport.
    pub fn routes_crew(&self, agent: executors::executors::BaseCodingAgent) -> bool {
        use executors::executors::BaseCodingAgent;
        let supported = matches!(
            agent,
            BaseCodingAgent::ClaudeCode
                | BaseCodingAgent::ClaudeCodeHeaded
                | BaseCodingAgent::Codex
                | BaseCodingAgent::Opencode
                | BaseCodingAgent::OpencodeHeaded
                | BaseCodingAgent::Gemini
                | BaseCodingAgent::QwenCode
                | BaseCodingAgent::MimoCode
                | BaseCodingAgent::Droid
        );
        supported && self.is_agent_routed(agent)
    }

    /// Returns true if `agent` should route through HiveRouter.
    /// Antigravity (`agy`) always connects directly without proxy routing.
    pub fn is_agent_routed(&self, agent: executors::executors::BaseCodingAgent) -> bool {
        use executors::executors::BaseCodingAgent;
        let canonical = match agent {
            BaseCodingAgent::ClaudeCodeHeaded => BaseCodingAgent::ClaudeCode,
            BaseCodingAgent::OpencodeHeaded => BaseCodingAgent::Opencode,
            other => other,
        };
        self.route_agents
            && canonical != BaseCodingAgent::Antigravity
            && !self.bypassed_agents.contains(&canonical)
            && !self.bypassed_agents.contains(&agent)
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NineRouterInstallSource {
    /// Installed by HiveKanban under `<hivekanban home>/runtime/9router`.
    Managed,
    /// A global `9router` found on PATH.
    Global,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NineRouterState {
    NotInstalled,
    Installing,
    /// Installing and smoke-testing a newer version.
    Updating,
    Stopped,
    Starting,
    /// Running and started by HiveKanban.
    Running,
    /// Running, but not started by HiveKanban.
    External,
}

#[derive(Clone, Debug, Serialize, TS)]
pub struct NineRouterStatus {
    pub state: NineRouterState,
    pub port: u16,
    /// OpenAI/Anthropic-compatible base URL agents should use.
    pub base_url: String,
    /// Path of the dashboard on the router (relative to its origin).
    pub dashboard_path: String,
    pub install_source: Option<NineRouterInstallSource>,
    pub installed_version: Option<String>,
    pub pinned_version: String,
    /// Latest version on npm (cached; `None` if never fetched or offline).
    pub latest_version: Option<String>,
    /// `latest_version` is newer than `installed_version`.
    pub update_available: bool,
    /// HiveKanban can update this install itself (managed installs only).
    pub can_update: bool,
    /// Managed version kept for rollback.
    pub previous_version: Option<String>,
    /// Version of a global `9router` still installed while a managed copy is
    /// in use (`None` otherwise).
    pub global_version: Option<String>,
    pub package_dir: Option<String>,
    /// PID of the HiveKanban-started process, if any.
    pub pid: Option<u32>,
    pub node_available: bool,
    pub npm_available: bool,
    /// Combo names reported by `GET /v1/models` (`owned_by == "combo"`).
    pub combos: Vec<String>,
    pub auto_policies: Vec<String>,
    pub fallback_policies: Vec<String>,
    pub model_count: usize,
    pub auto_start: bool,
    pub last_error: Option<String>,
    pub log_path: String,
}

#[derive(Clone, Debug, Serialize, TS)]
pub struct NineRouterLogs {
    pub lines: Vec<String>,
    pub log_path: String,
}

#[derive(Debug, thiserror::Error)]
pub enum NineRouterError {
    #[error("9router is not installed")]
    NotInstalled,
    #[error("Node.js was not found on PATH")]
    NodeNotFound,
    #[error("npm was not found on PATH")]
    NpmNotFound,
    #[error("an install or update is already in progress")]
    InstallInProgress,
    #[error(
        "this 9router was not installed by HiveKanban; update it with `npm i -g 9router@latest`"
    )]
    NotManaged,
    #[error("could not reach the npm registry to check for updates")]
    RegistryUnavailable,
    #[error("9router is already up to date (v{0})")]
    UpToDate(String),
    #[error("no previous version to roll back to")]
    NoPrevious,
    #[error("{0}")]
    UpdateFailed(String),
    #[error("allow HiveKanban to manage 9router first (Router page)")]
    ManagementDisabled,
    #[error("9router is not running on port {0}")]
    NotRunning(u16),
    #[error("invalid combo: {0}")]
    InvalidCombo(String),
    #[error(transparent)]
    Api(#[from] api::ApiError),
    #[error("9router is already running on port {0}")]
    AlreadyRunning(u16),
    #[error("9router on port {0} was not started by HiveKanban; stop it from where it was started")]
    External(u16),
    #[error("9router did not become ready within {0} seconds; check the logs")]
    StartTimeout(u64),
    #[error("9router exited during startup; check the logs")]
    ExitedEarly,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

#[derive(Default)]
struct Runtime {
    installing: bool,
    updating: bool,
    starting: bool,
    last_error: Option<String>,
}

static RUNTIME: LazyLock<Mutex<Runtime>> = LazyLock::new(|| Mutex::new(Runtime::default()));
/// Serialises start/stop/install so two clicks can't race.
static LIFECYCLE: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));

fn with_runtime<T>(f: impl FnOnce(&mut Runtime) -> T) -> T {
    let mut guard = RUNTIME.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

fn set_error(err: Option<String>) {
    with_runtime(|r| r.last_error = err);
}

/// `<hivekanban home>/runtime/9router`
pub fn runtime_dir() -> PathBuf {
    utils::path::get_hivekanban_home_dir()
        .join("runtime")
        .join(PACKAGE_NAME)
}

fn log_path() -> PathBuf {
    runtime_dir().join(LOG_FILE)
}

fn pid_path() -> PathBuf {
    runtime_dir().join(PID_FILE)
}

pub(crate) fn base_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/v1")
}

/// Read `version` from a 9router package dir, verifying it really is 9router.
fn read_package_version(dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(dir.join("package.json")).ok()?;
    let json: serde_json::Value = serde_json::from_str(&raw).ok()?;
    if json.get("name")?.as_str()? != PACKAGE_NAME {
        return None;
    }
    Some(json.get("version")?.as_str()?.to_string())
}

struct Install {
    source: NineRouterInstallSource,
    dir: PathBuf,
    version: String,
}

/// Find a usable 9router package: HiveKanban-managed first, then global.
async fn find_install() -> Option<Install> {
    if let Some(version) = versions::active() {
        return Some(Install {
            source: NineRouterInstallSource::Managed,
            dir: versions::version_package_dir(&version),
            version,
        });
    }
    find_global().await
}

/// A global `hiverouter` on PATH, if any.
async fn find_global() -> Option<Install> {
    // The `hiverouter` bin is a symlink to `<pkg>/cli.js`.
    let bin = resolve_executable_path(BIN_NAME).await?;
    let real = std::fs::canonicalize(&bin).unwrap_or(bin);
    let mut candidates = Vec::new();
    if let Some(parent) = real.parent() {
        candidates.push(parent.to_path_buf());
        // Windows npm shim: `<prefix>/9router.cmd` → `<prefix>/node_modules/9router`.
        candidates.push(parent.join("node_modules").join(PACKAGE_NAME));
        // Unix prefix layout: `<prefix>/bin/9router` → `<prefix>/lib/node_modules/9router`.
        if let Some(prefix) = parent.parent() {
            candidates.push(prefix.join("lib").join("node_modules").join(PACKAGE_NAME));
        }
    }
    candidates.into_iter().find_map(|dir| {
        read_package_version(&dir).map(|version| Install {
            source: NineRouterInstallSource::Global,
            dir,
            version,
        })
    })
}

/// Recorded PID of a HiveKanban-started router, if that process is still alive.
fn managed_pid() -> Option<u32> {
    let pid: u32 = std::fs::read_to_string(pid_path())
        .ok()?
        .trim()
        .parse()
        .ok()?;
    if utils::process::is_pid_alive(pid) {
        Some(pid)
    } else {
        let _ = std::fs::remove_file(pid_path());
        None
    }
}

pub struct Probe {
    pub combos: Vec<String>,
    fallback_policies: Vec<String>,
    auto_policies: Vec<String>,
    model_count: usize,
}

impl Probe {
    pub fn roles_for(
        &self,
        settings: &NineRouterSettings,
        selected: Option<&str>,
    ) -> anyhow::Result<routing::RoleCombos> {
        let mut roles = settings.roles.clone();
        roles.validate_launch(&self.combos, selected)?;
        roles.attach_fallbacks(
            &settings.auto_fallbacks,
            &self.combos,
            &self.fallback_policies,
        );
        Ok(roles)
    }
}

/// Whether a 9router answers on `port` right now.
pub async fn is_running(port: u16) -> bool {
    probe(port).await.is_some()
}

/// `is_running` with retries, for decisions that must not flip on one slow
/// answer (9router can be busy, e.g. while testing models). Up to three
/// probes, half a second apart.
/// A live router with no combos returns Some(empty), distinct from an outage.
pub async fn reachable_combos(port: u16) -> Option<Vec<String>> {
    reachable_catalog(port).await.map(|catalog| catalog.combos)
}

pub async fn reachable_catalog(port: u16) -> Option<Probe> {
    for attempt in 0..3 {
        if let Some(status) = probe(port).await {
            return Some(status);
        }
        if attempt < 2 {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }
    None
}

/// `GET /v1/models` — unauthenticated on 9router. `None` when nothing answers.
async fn probe(port: u16) -> Option<Probe> {
    #[derive(Deserialize)]
    struct Model {
        id: String,
        #[serde(default)]
        owned_by: Option<String>,
        #[serde(default)]
        combo_fallback: bool,
    }
    #[derive(Deserialize)]
    struct Models {
        data: Vec<Model>,
    }

    let client = reqwest::Client::builder()
        .timeout(PROBE_TIMEOUT)
        .build()
        .ok()?;
    let resp = client
        .get(format!("{}/models", base_url(port)))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let models: Models = resp.json().await.ok()?;
    let combos = models
        .data
        .iter()
        .filter(|m| matches!(m.owned_by.as_deref(), Some("combo" | "hiverouter-auto")))
        // Per-session rotations (`coder-r2`) are HiveKanban's plumbing.
        .filter(|m| !rotation::is_rotation_name(&m.id))
        .map(|m| m.id.clone())
        .collect();
    let policies = || {
        models
            .data
            .iter()
            .filter(|m| m.owned_by.as_deref() == Some("hiverouter-auto"))
    };
    Some(Probe {
        auto_policies: policies().map(|m| m.id.clone()).collect(),
        fallback_policies: policies()
            .filter(|m| m.combo_fallback)
            .map(|m| m.id.clone())
            .collect(),
        combos,
        model_count: models.data.len(),
    })
}

/// Current status. `check_updates` queries npm now instead of using the
/// cached latest version.
pub async fn status(settings: &NineRouterSettings, check_updates: bool) -> NineRouterStatus {
    let port = settings.port;
    let install = find_install().await;
    let pid = managed_pid();
    let probe = probe(port).await;
    let latest = versions::latest(check_updates).await;
    let (installing, updating, starting, last_error) =
        with_runtime(|r| (r.installing, r.updating, r.starting, r.last_error.clone()));
    let managed = install
        .as_ref()
        .is_some_and(|i| i.source == NineRouterInstallSource::Managed);
    let update_available = match (&latest, &install) {
        (Some(latest), Some(install)) => versions::is_newer(latest, &install.version),
        _ => false,
    };

    let state = if updating {
        NineRouterState::Updating
    } else if installing {
        NineRouterState::Installing
    } else if starting {
        NineRouterState::Starting
    } else if probe.is_some() {
        if pid.is_some() {
            NineRouterState::Running
        } else {
            NineRouterState::External
        }
    } else if pid.is_some() {
        // Process alive but not answering yet (or wedged).
        NineRouterState::Starting
    } else if install.is_some() {
        NineRouterState::Stopped
    } else {
        NineRouterState::NotInstalled
    };

    NineRouterStatus {
        state,
        port,
        base_url: base_url(port),
        dashboard_path: "/dashboard".to_string(),
        install_source: install.as_ref().map(|i| i.source),
        installed_version: install.as_ref().map(|i| i.version.clone()),
        pinned_version: PINNED_VERSION.to_string(),
        latest_version: latest,
        update_available,
        can_update: managed,
        previous_version: if managed { versions::previous() } else { None },
        // A leftover global install next to a managed one can fight over the
        // port and the shared ~/.9router data; the UI suggests removing it.
        global_version: if managed {
            find_global().await.map(|g| g.version)
        } else {
            None
        },
        package_dir: install
            .as_ref()
            .map(|i| i.dir.to_string_lossy().to_string()),
        pid,
        node_available: resolve_executable_path("node").await.is_some(),
        npm_available: resolve_executable_path("npm").await.is_some(),
        combos: probe
            .as_ref()
            .map(|p| {
                p.combos
                    .iter()
                    .filter(|id| !p.auto_policies.contains(id))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default(),
        auto_policies: probe
            .as_ref()
            .map(|p| p.auto_policies.clone())
            .unwrap_or_default(),
        fallback_policies: probe
            .as_ref()
            .map(|p| p.fallback_policies.clone())
            .unwrap_or_default(),
        model_count: probe.as_ref().map(|p| p.model_count).unwrap_or(0),
        auto_start: settings.auto_start,
        last_error,
        log_path: log_path().to_string_lossy().to_string(),
    }
}

async fn open_log() -> std::io::Result<tokio::fs::File> {
    tokio::fs::create_dir_all(runtime_dir()).await?;
    tokio::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path())
        .await
}

async fn log_line(line: &str) {
    if let Ok(mut f) = open_log().await {
        let stamp = chrono::Utc::now().format("%Y-%m-%d %H:%M:%S");
        let _ = f
            .write_all(format!("[hivekanban {stamp}] {line}\n").as_bytes())
            .await;
    }
}

/// Mark a background job (install/update) as running, or fail if one is.
fn begin_job(update: bool) -> Result<(), NineRouterError> {
    with_runtime(|r| {
        if r.installing || r.updating {
            return Err(NineRouterError::InstallInProgress);
        }
        if update {
            r.updating = true;
        } else {
            r.installing = true;
        }
        r.last_error = None;
        Ok(())
    })
}

fn end_job(result: Result<(), String>) {
    with_runtime(|r| {
        r.installing = false;
        r.updating = false;
        r.last_error = result.err();
    });
}

/// Install [`PINNED_VERSION`] as the managed version. Runs in the background;
/// progress goes to the log and `status().state == Installing`. Also used to
/// take over from a global install: if HiveKanban is running the router, it is
/// restarted on the managed copy.
pub async fn install(settings: &NineRouterSettings) -> Result<(), NineRouterError> {
    let npm = resolve_executable_path("npm")
        .await
        .ok_or(NineRouterError::NpmNotFound)?;
    begin_job(false)?;

    let settings = settings.clone();
    tokio::spawn(async move {
        let result = async {
            {
                let _lock = LIFECYCLE.lock().await;
                npm_install(&npm, PINNED_VERSION).await?;
                versions::activate(PINNED_VERSION).map_err(|e| e.to_string())?;
                versions::prune();
                log_line("install finished").await;
            }
            restart_if_managed(&settings)
                .await
                .map_err(|e| format!("installed but restart failed: {e}"))
        }
        .await;
        if let Err(e) = &result {
            tracing::warn!("9router install failed: {e}");
            log_line(&format!("install failed: {e}")).await;
        }
        end_job(result);
    });
    Ok(())
}

/// `npm install --prefix versions/<version> 9router@<version>`.
async fn npm_install(npm: &Path, version: &str) -> Result<(), String> {
    if versions::is_installed(version) {
        log_line(&format!("{PACKAGE_NAME}@{version} already present")).await;
        return Ok(());
    }
    let prefix = versions::version_prefix(version);
    tokio::fs::create_dir_all(&prefix)
        .await
        .map_err(|e| e.to_string())?;
    log_line(&format!(
        "installing {PACKAGE_NAME}@{version} into {}",
        prefix.display()
    ))
    .await;

    let log = open_log()
        .await
        .map_err(|e| e.to_string())?
        .into_std()
        .await;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;
    let status = tokio::process::Command::new(npm)
        .arg("install")
        .arg("--prefix")
        .arg(&prefix)
        .args(["--no-fund", "--no-audit", "--loglevel=error"])
        .arg(format!("{PACKAGE_NAME}@{version}"))
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .status()
        .await
        .map_err(|e| e.to_string())?;
    if !status.success() {
        versions::remove(version);
        return Err(format!("npm install exited with {status}"));
    }
    if !versions::is_installed(version) {
        versions::remove(version);
        return Err("npm install finished but the package is missing".to_string());
    }
    Ok(())
}

/// Update the managed install to the latest npm release. Runs in the
/// background (`status().state == Updating`):
/// install side by side → smoke test on a scratch port and scratch HOME →
/// switch → restart the router if HiveKanban is running it. A failed smoke test
/// leaves the current version untouched.
pub async fn update(settings: &NineRouterSettings) -> Result<(), NineRouterError> {
    let install = find_install().await.ok_or(NineRouterError::NotInstalled)?;
    if install.source != NineRouterInstallSource::Managed {
        return Err(NineRouterError::NotManaged);
    }
    let npm = resolve_executable_path("npm")
        .await
        .ok_or(NineRouterError::NpmNotFound)?;
    let node = resolve_executable_path("node")
        .await
        .ok_or(NineRouterError::NodeNotFound)?;
    let latest = versions::latest(true)
        .await
        .ok_or(NineRouterError::RegistryUnavailable)?;
    if !versions::is_newer(&latest, &install.version) {
        return Err(NineRouterError::UpToDate(install.version));
    }
    begin_job(true)?;

    let settings = settings.clone();
    tokio::spawn(async move {
        let result = run_update(&npm, &node, &install.version, &latest, &settings).await;
        if let Err(e) = &result {
            tracing::warn!("9router update failed: {e}");
            log_line(&format!("update failed: {e}")).await;
        }
        end_job(result);
    });
    Ok(())
}

async fn run_update(
    npm: &Path,
    node: &Path,
    current: &str,
    target: &str,
    settings: &NineRouterSettings,
) -> Result<(), String> {
    {
        let _lock = LIFECYCLE.lock().await;
        log_line(&format!("updating 9router {current} -> {target}")).await;
        npm_install(npm, target).await?;
        if let Err(e) = smoke_test(node, &versions::version_package_dir(target), false).await {
            versions::remove(target);
            return Err(format!(
                "v{target} failed to start in a test run ({e}); staying on v{current}"
            ));
        }
        versions::activate(target).map_err(|e| e.to_string())?;
        versions::prune();
    }
    log_line(&format!("now using 9router {target}")).await;
    restart_if_managed(settings)
        .await
        .map_err(|e| format!("switched to v{target} but restart failed: {e}"))
}

/// Switch back to the previous managed version and restart if running.
pub async fn rollback(settings: &NineRouterSettings) -> Result<(), NineRouterError> {
    {
        let _lock = LIFECYCLE.lock().await;
        if with_runtime(|r| r.installing || r.updating) {
            return Err(NineRouterError::InstallInProgress);
        }
        let version = versions::swap_to_previous().ok_or(NineRouterError::NoPrevious)?;
        log_line(&format!("rolled back to 9router {version}")).await;
    }
    set_error(None);
    restart_if_managed(settings).await
}

async fn restart_if_managed(settings: &NineRouterSettings) -> Result<(), NineRouterError> {
    if managed_pid().is_some() {
        restart(settings).await
    } else {
        Ok(())
    }
}

/// Boot a version once on a free port with a scratch HOME (so it never
/// touches `~/.9router`), wait for `/v1/models`, then kill it.
async fn smoke_test(
    node: &Path,
    package_dir: &Path,
    require_background: bool,
) -> Result<(), NineRouterError> {
    let port = free_port()?;
    let home = runtime_dir().join("smoke-home");
    tokio::fs::create_dir_all(&home).await?;
    log_line(&format!("smoke test on 127.0.0.1:{port}")).await;
    let env = [
        ("HOME", home.clone().into_os_string()),
        ("USERPROFILE", home.clone().into_os_string()),
        ("APPDATA", home.into_os_string()),
    ];
    let mut child = spawn_router(node, package_dir, port, &env).await?;
    let pid = child.id();
    let mut ready = wait_ready(&mut child, port).await;
    if ready.is_ok() && require_background && !idle::valid(port).await {
        ready = Err(NineRouterError::UpdateFailed(
            "Incompatible HiveRouter capabilities".into(),
        ));
    }
    if let Some(pid) = pid {
        let _ = utils::process::terminate_process_group_by_pid(pid).await;
    }
    let _ = child.wait().await;
    ready
}

fn free_port() -> std::io::Result<u16> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    Ok(listener.local_addr()?.port())
}

/// Find orphan HiveKanban-spawned `launch-9router.cjs` / `next-server` processes
/// listening on `port` (e.g. left behind after a dev server restart) and
/// terminate them so we don't hit `EADDRINUSE` or misclassify them as external.
#[cfg(unix)]
async fn is_hivekanban_managed_pid(pid: u32, runtime_prefix: &str) -> bool {
    if let Ok(ps_out) = tokio::process::Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "command="])
        .output()
        .await
    {
        let cmdline = String::from_utf8_lossy(&ps_out.stdout);
        if cmdline.contains("launch-9router.cjs") {
            return true;
        }
    }
    // Next.js standalone sets `process.title = "next-server (...)"` and chdirs
    // into `<runtime_dir>/versions/<ver>/node_modules/@trieuluan/hiverouter/app`.
    if let Ok(cwd_out) = tokio::process::Command::new("lsof")
        .args(["-a", "-p", &pid.to_string(), "-d", "cwd", "-Fn"])
        .output()
        .await
        && cwd_out.status.success()
    {
        let stdout = String::from_utf8_lossy(&cwd_out.stdout);
        for line in stdout.lines() {
            if let Some(cwd) = line.strip_prefix('n')
                && cwd.starts_with(runtime_prefix)
            {
                return true;
            }
        }
    }
    false
}

#[cfg(unix)]
async fn cleanup_orphan_launchers(port: u16) -> bool {
    let Ok(output) = tokio::process::Command::new("lsof")
        .args(["-t", "-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN"])
        .output()
        .await
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let runtime_prefix = runtime_dir().to_string_lossy().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut killed = false;
    for line in stdout.lines() {
        let Ok(pid) = line.trim().parse::<u32>() else {
            continue;
        };
        if is_hivekanban_managed_pid(pid, &runtime_prefix).await {
            let _ = log_line(&format!(
                "cleaning up stuck HiveRouter launcher (pid {pid}) on port {port}"
            ))
            .await;
            let _ = utils::process::terminate_process_group_by_pid(pid).await;
            killed = true;
        }
    }
    if killed {
        let _ = tokio::fs::remove_file(pid_path()).await;
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    killed
}

#[cfg(not(unix))]
async fn cleanup_orphan_launchers(_port: u16) -> bool {
    false
}

/// Start 9router on the configured port and wait until it answers.
pub async fn start(settings: &NineRouterSettings) -> Result<(), NineRouterError> {
    let _lock = LIFECYCLE.lock().await;
    let port = settings.port;
    if probe(port).await.is_some() {
        if managed_pid().is_some() {
            return Err(NineRouterError::AlreadyRunning(port));
        }
        if !cleanup_orphan_launchers(port).await {
            return Err(NineRouterError::External(port));
        }
    } else if let Some(pid) = managed_pid() {
        log_line(&format!(
            "stopping unresponsive HiveRouter (pid {pid}) on port {port}"
        ))
        .await;
        let _ = utils::process::terminate_process_group_by_pid(pid).await;
        let _ = tokio::fs::remove_file(pid_path()).await;
        tokio::time::sleep(Duration::from_millis(250)).await;
    } else {
        cleanup_orphan_launchers(port).await;
    }
    let install = find_install().await.ok_or(NineRouterError::NotInstalled)?;
    let node = resolve_executable_path("node")
        .await
        .ok_or(NineRouterError::NodeNotFound)?;

    with_runtime(|r| {
        r.starting = true;
        r.last_error = None;
    });
    let result = spawn_and_wait(&node, &install, port).await;
    with_runtime(|r| {
        r.starting = false;
        r.last_error = result.as_ref().err().map(|e| e.to_string());
    });
    result
}

/// Spawn the launcher for `package_dir` on `port`, output appended to the log.
async fn spawn_router(
    node: &Path,
    package_dir: &Path,
    port: u16,
    extra_env: &[(&str, OsString)],
) -> Result<AsyncGroupChild, NineRouterError> {
    let dir = runtime_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let launcher = dir.join("launch-9router.cjs");
    tokio::fs::write(&launcher, LAUNCHER_SOURCE).await?;

    let log = open_log().await?.into_std().await;
    let log_err = log.try_clone()?;
    let mut cmd = tokio::process::Command::new(node);
    cmd.arg(&launcher)
        .arg(package_dir)
        .current_dir(&dir)
        .env("PORT", port.to_string())
        .env("HOSTNAME", "127.0.0.1")
        .env("NODE_ENV", "production")
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));
    for (key, value) in extra_env {
        cmd.env(key, value);
    }
    Ok(cmd.group_spawn_no_window()?)
}

/// Wait until the router answers on `port`, or fail if it exits / times out.
async fn wait_ready(child: &mut AsyncGroupChild, port: u16) -> Result<(), NineRouterError> {
    let deadline = tokio::time::Instant::now() + START_TIMEOUT;
    loop {
        if let Ok(Some(_)) = child.try_wait() {
            return Err(NineRouterError::ExitedEarly);
        }
        if probe(port).await.is_some() {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(NineRouterError::StartTimeout(START_TIMEOUT.as_secs()));
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

async fn spawn_and_wait(node: &Path, install: &Install, port: u16) -> Result<(), NineRouterError> {
    log_line(&format!(
        "starting 9router {} ({:?}) on 127.0.0.1:{port}",
        install.version, install.source
    ))
    .await;
    let mut child = spawn_router(node, &install.dir, port, &[]).await?;
    let pid = child
        .id()
        .ok_or_else(|| std::io::Error::other("spawned 9router has no PID"))?;
    tokio::fs::write(pid_path(), pid.to_string()).await?;

    if let Err(e) = wait_ready(&mut child, port).await {
        let _ = utils::process::terminate_process_group_by_pid(pid).await;
        let _ = tokio::fs::remove_file(pid_path()).await;
        return Err(e);
    }

    // Reap the child when it exits so it doesn't linger as a zombie while
    // HiveKanban runs. If HiveKanban exits first, the router keeps running.
    tokio::spawn(async move {
        let status = child.wait().await;
        tracing::info!("9router (pid {pid}) exited: {status:?}");
        log_line(&format!("9router exited: {status:?}")).await;
        if std::fs::read_to_string(pid_path())
            .map(|s| s.trim() == pid.to_string())
            .unwrap_or(false)
        {
            let _ = std::fs::remove_file(pid_path());
        }
    });
    log_line("9router is ready").await;
    Ok(())
}

/// Stop a HiveKanban-started router. Refuses to touch an external one.
pub async fn stop(settings: &NineRouterSettings) -> Result<(), NineRouterError> {
    let _lock = LIFECYCLE.lock().await;
    let Some(pid) = managed_pid() else {
        if probe(settings.port).await.is_some() {
            return Err(NineRouterError::External(settings.port));
        }
        return Ok(());
    };
    log_line(&format!("stopping 9router (pid {pid})")).await;
    utils::process::terminate_process_group_by_pid(pid).await?;
    let _ = tokio::fs::remove_file(pid_path()).await;
    set_error(None);
    Ok(())
}

pub async fn restart(settings: &NineRouterSettings) -> Result<(), NineRouterError> {
    stop(settings).await?;
    start(settings).await
}

/// Last `limit` lines of the router log.
pub async fn logs(limit: usize) -> NineRouterLogs {
    let path = log_path();
    let raw = tokio::fs::read_to_string(&path).await.unwrap_or_default();
    let limit = limit.clamp(1, MAX_LOG_LINES);
    let lines: Vec<&str> = raw.lines().collect();
    let start = lines.len().saturating_sub(limit);
    NineRouterLogs {
        lines: lines[start..].iter().map(|s| s.to_string()).collect(),
        log_path: path.to_string_lossy().to_string(),
    }
}

/// Only live, public combo IDs are selectable. Missing management access
/// means unknown membership, never permission to infer models from names.
pub async fn handoff_combos(
    settings: &NineRouterSettings,
    quota: bool,
) -> Vec<(String, Vec<String>)> {
    let Some(models) = fetch_models(settings.port).await else {
        return vec![];
    };
    let mut combos = Vec::new();
    let mut excluded = Vec::new();
    if let Ok(client) = management_client(settings) {
        combos = client.combos().await.unwrap_or_default();
        if quota {
            let (locks, accounts) = tokio::join!(client.model_locks(), client.connections());
            if let (Ok(locks), Ok(accounts)) = (locks, accounts) {
                excluded = advisor::locked_models(&models, &locks, &accounts);
            }
        }
    }
    models
        .into_iter()
        .filter(|m| {
            matches!(m.owned_by.as_str(), "combo" | "hiverouter-auto")
                && !rotation::is_rotation_name(&m.id)
        })
        .filter_map(|m| {
            let mut members = Vec::new();
            if let Some(combo) = combos.iter().find(|c| c.name == m.id) {
                members = combo
                    .models
                    .iter()
                    .filter(|id| !excluded.iter().any(|e| &e.id == *id))
                    .cloned()
                    .collect();
                if members.is_empty() {
                    return None;
                }
            }
            Some((m.id, members))
        })
        .collect()
}

/// Full `/v1/models` listing with capabilities.
async fn fetch_models(port: u16) -> Option<Vec<advisor::ModelInfo>> {
    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct Caps {
        #[serde(default)]
        tools: bool,
        #[serde(default)]
        reasoning: bool,
        context_window: Option<u64>,
    }
    #[derive(Deserialize)]
    struct Model {
        id: String,
        #[serde(default)]
        owned_by: String,
        #[serde(default)]
        capabilities: Option<Caps>,
        context_length: Option<u64>,
    }
    #[derive(Deserialize)]
    struct Models {
        data: Vec<Model>,
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .ok()?;
    let models: Models = client
        .get(format!("{}/models", base_url(port)))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    Some(
        models
            .data
            .into_iter()
            .map(|m| {
                let caps = m.capabilities.unwrap_or_default();
                advisor::ModelInfo {
                    id: m.id,
                    owned_by: m.owned_by,
                    tools: caps.tools,
                    reasoning: caps.reasoning,
                    context_window: caps.context_window.or(m.context_length),
                }
            })
            .collect(),
    )
}

fn management_client(settings: &NineRouterSettings) -> Result<api::Client, NineRouterError> {
    if !settings.allow_management {
        return Err(NineRouterError::ManagementDisabled);
    }
    Ok(api::Client::new(settings.port)?)
}

/// Suggest a combo per agent role from the models, provider health and quota
/// 9router reports right now.
pub async fn suggestions(
    settings: &NineRouterSettings,
) -> Result<ComboSuggestions, NineRouterError> {
    let client = management_client(settings)?;
    let models = fetch_models(settings.port)
        .await
        .ok_or(NineRouterError::NotRunning(settings.port))?;
    let mut connections = client.connections().await?;
    let existing = client.combos().await?;
    // Older 9router versions may lack the availability route; treat as none.
    let locks = client.model_locks().await.unwrap_or_default();

    // A connection locked as a whole (`__all`) is as good as failing.
    for c in &mut connections {
        if c.error.is_none()
            && let Some(l) = locks.iter().find(|l| {
                l.connection_id == c.id
                    && l.model.is_none()
                    && !l
                        .last_error
                        .as_deref()
                        .is_some_and(|e| api::is_model_specific_error(e, &c.provider))
            })
        {
            c.error = Some(
                l.last_error
                    .clone()
                    .unwrap_or_else(|| "connection unavailable".to_string()),
            );
        }
    }

    // Usage per active, error-free connection, in parallel.
    let usages = futures::future::join_all(connections.iter().map(|c| {
        let client = &client;
        async move {
            if c.is_active && c.error.is_none() {
                client.usage(&c.id).await.ok()
            } else {
                None
            }
        }
    }))
    .await;
    let entries: Vec<_> = connections.iter().cloned().zip(usages).collect();
    let mut health = advisor::provider_health(&entries);

    // Fill alias and model counts; list providers that have models but no
    // connection record (e.g. local/no-auth providers) as unknown.
    for m in models.iter().filter(|m| m.owned_by != "combo") {
        let provider = advisor::provider_for_alias(&m.owned_by);
        let h = health
            .entry(provider.clone())
            .or_insert_with(|| ProviderHealth::unknown(&provider));
        h.alias = m.owned_by.clone();
        h.model_count += 1;
    }
    for h in health.values_mut() {
        h.classify_billing();
    }
    // What each provider cost recently, from 9router's own usage records.
    let (today, month) = tokio::join!(
        client.usage_by_provider("today"),
        client.usage_by_provider("30d")
    );
    let (today, month) = (today.unwrap_or_default(), month.unwrap_or_default());
    for (provider, h) in health.iter_mut() {
        let t = today.get(provider).cloned().unwrap_or_default();
        let m = month.get(provider).cloned().unwrap_or_default();
        if t.requests > 0 || m.requests > 0 {
            h.spend = Some(ProviderSpend {
                today_requests: t.requests,
                today_usd: t.cost,
                month_requests: m.requests,
                month_usd: m.cost,
                month_tokens: m.prompt_tokens + m.completion_tokens,
                priced: t.cost > 0.0 || m.cost > 0.0,
            });
        }
    }

    // Exclusions: models in cooldown on every account, plus models HiveKanban
    // learned are not available at all (kept across cooldown resets).
    let mut blocklist = read_blocklist().await;
    let mut excluded = advisor::locked_models(&models, &locks, &connections);
    let mut learned = false;
    // Models known to refuse agent requests, unless the owner restored them.
    let allowed = read_allowlist().await;
    let keyed: std::collections::HashSet<&str> = connections
        .iter()
        .filter(|c| c.is_active)
        .map(|c| c.provider.as_str())
        .collect();
    for m in &models {
        let provider = advisor::provider_for_alias(&m.owned_by);
        let has_key = keyed.contains(provider.as_str());
        if let Some(reason) = advisor::agent_blocked(&m.id, &provider, has_key)
            && !allowed.contains(&m.id)
            && !blocklist.contains_key(&m.id)
        {
            blocklist.insert(
                m.id.clone(),
                BlockedModel {
                    reason: reason.to_string(),
                    added_at: chrono::Utc::now().to_rfc3339(),
                    until: None,
                },
            );
            learned = true;
        }
    }
    for e in excluded.iter().filter(|e| e.permanent) {
        if !blocklist.contains_key(&e.id) {
            blocklist.insert(
                e.id.clone(),
                BlockedModel {
                    reason: e.reason.clone(),
                    added_at: chrono::Utc::now().to_rfc3339(),
                    until: None,
                },
            );
            learned = true;
        }
    }
    if learned {
        write_blocklist(&blocklist).await?;
    }
    for (id, b) in &blocklist {
        if excluded.iter().all(|e| &e.id != id) && models.iter().any(|m| &m.id == id) {
            excluded.push(ExcludedModel {
                id: id.clone(),
                provider: id
                    .split_once('/')
                    .map(|(a, _)| advisor::provider_for_alias(a))
                    .unwrap_or_default(),
                reason: b.reason.clone(),
                until: b.until.clone(),
                permanent: b.until.is_none(),
            });
        }
    }
    excluded.sort_by(|a, b| (!a.permanent, &a.id).cmp(&(!b.permanent, &b.id)));
    let excluded_ids: std::collections::HashSet<String> =
        excluded.iter().map(|e| e.id.clone()).collect();

    let mut roles = advisor::suggest(&models, &health, &existing, &excluded_ids);
    let history = read_combo_history().await;
    for r in &mut roles {
        r.undo_available = history.contains_key(&r.combo_name);
    }
    let mut providers: Vec<ProviderHealth> = health.into_values().collect();
    providers.sort_by(|a, b| a.provider.cmp(&b.provider));
    Ok(ComboSuggestions {
        roles,
        providers,
        excluded,
        generated_at: chrono::Utc::now().to_rfc3339(),
    })
}

fn valid_combo_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Create the combo `name`, or replace its models if it already exists.
/// Every model must be one 9router currently lists.
pub async fn apply_combo(
    settings: &NineRouterSettings,
    name: &str,
    models: &[String],
) -> Result<(), NineRouterError> {
    if !valid_combo_name(name) {
        return Err(NineRouterError::InvalidCombo(
            "name may only contain letters, digits, - and _".into(),
        ));
    }
    if models.is_empty() {
        return Err(NineRouterError::InvalidCombo(
            "pick at least one model".into(),
        ));
    }
    let client = management_client(settings)?;
    let available = fetch_models(settings.port)
        .await
        .ok_or(NineRouterError::NotRunning(settings.port))?;
    if let Some(unknown) = models.iter().find(|id| {
        !available
            .iter()
            .any(|m| &m.id == *id && m.owned_by != "combo")
    }) {
        return Err(NineRouterError::InvalidCombo(format!(
            "unknown model {unknown}"
        )));
    }
    // Never write a chain with a model that is broken. A model that is only
    // out of quota until a reset is fine: it is a standby (ADR-039).
    let checks = verify_with(&client, models).await?;
    let failed: Vec<String> = checks
        .iter()
        .filter(|c| !c.ok && !c.limited)
        .map(|c| format!("{} ({})", c.id, c.error.as_deref().unwrap_or("failed")))
        .collect();
    if !failed.is_empty() {
        return Err(NineRouterError::InvalidCombo(format!(
            "not saved; these models failed a test request: {}",
            failed.join(", ")
        )));
    }

    let existing = client.combos().await?.into_iter().find(|c| c.name == name);
    // Remember what we replace so the user can undo it.
    let mut history = read_combo_history().await;
    history.insert(
        name.to_string(),
        ComboBackup {
            previous: existing.as_ref().map(|c| c.models.clone()),
            replaced_at: chrono::Utc::now().to_rfc3339(),
        },
    );
    write_combo_history(&history).await?;
    match existing {
        Some(existing) => client.update_combo(&existing.id, models).await?,
        None => client.create_combo(name, models).await?,
    }
    log_line(&format!("combo {name} set to [{}]", models.join(", "))).await;
    rotation::invalidate();
    Ok(())
}

/// A model HiveKanban hides from suggestions until the user restores it.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct BlockedModel {
    reason: String,
    added_at: String,
    /// Set for temporary exclusions (a test failed for a transient reason);
    /// `None` hides the model until the user restores it.
    #[serde(default)]
    until: Option<String>,
}

/// How long a model that failed a test for a transient reason stays out of
/// suggestions (matches 9router's typical cooldown).
const TEST_FAILURE_COOLDOWN: chrono::Duration = chrono::Duration::minutes(30);

fn allowlist_path() -> PathBuf {
    runtime_dir().join("model-allowlist.json")
}

/// Models the owner restored by hand; policy exclusions skip them.
async fn read_allowlist() -> std::collections::HashSet<String> {
    tokio::fs::read_to_string(allowlist_path())
        .await
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

async fn write_allowlist(list: &std::collections::HashSet<String>) -> std::io::Result<()> {
    tokio::fs::create_dir_all(runtime_dir()).await?;
    let raw = serde_json::to_string_pretty(list).map_err(std::io::Error::other)?;
    tokio::fs::write(allowlist_path(), raw).await
}

fn blocklist_path() -> PathBuf {
    runtime_dir().join("model-blocklist.json")
}

/// Hidden models; expired temporary entries are dropped on read.
async fn read_blocklist() -> std::collections::HashMap<String, BlockedModel> {
    let mut list: std::collections::HashMap<String, BlockedModel> =
        tokio::fs::read_to_string(blocklist_path())
            .await
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
    let now = chrono::Utc::now();
    list.retain(|_, b| {
        b.until
            .as_deref()
            .and_then(|u| chrono::DateTime::parse_from_rfc3339(u).ok())
            .is_none_or(|u| u > now)
    });
    list
}

async fn write_blocklist(
    list: &std::collections::HashMap<String, BlockedModel>,
) -> std::io::Result<()> {
    tokio::fs::create_dir_all(runtime_dir()).await?;
    let raw = serde_json::to_string_pretty(list).map_err(std::io::Error::other)?;
    tokio::fs::write(blocklist_path(), raw).await
}

/// Ping each model (in parallel) and remember permanent failures.
async fn verify_with(
    client: &api::Client,
    models: &[String],
) -> Result<Vec<ModelCheck>, NineRouterError> {
    let pings = futures::future::join_all(models.iter().map(|id| client.ping(id))).await;
    let mut checks = Vec::with_capacity(models.len());
    for (id, ping) in models.iter().zip(pings) {
        let ping = ping?;
        let raw = ping.error.clone().unwrap_or_default();
        let permanent = !ping.ok && advisor::is_permanent_failure(&raw);
        let limited = !ping.ok && !permanent && advisor::is_temporary_limit(&raw);
        checks.push(ModelCheck {
            id: id.clone(),
            ok: ping.ok,
            latency_ms: ping.latency_ms,
            error: (!ping.ok).then(|| {
                if raw.is_empty() {
                    "no response".to_string()
                } else {
                    advisor::summarize_message(&raw)
                }
            }),
            permanent,
            limited,
        });
    }
    // Failed models leave suggestions: for good when the failure is
    // permanent, for a cooldown otherwise. A model that passes is cleared.
    let now = chrono::Utc::now();
    let mut list = read_blocklist().await;
    let mut changed = false;
    for c in &checks {
        if c.ok {
            changed |= list.remove(&c.id).is_some_and(|b| b.until.is_some());
            continue;
        }
        // Out of quota is not the model's fault: it stays in chains as a
        // standby and 9router skips it until the reset.
        if c.limited {
            continue;
        }
        let until = (!c.permanent).then(|| (now + TEST_FAILURE_COOLDOWN).to_rfc3339());
        log_line(&format!(
            "test failed for {} ({}): {:?}",
            c.id,
            if c.permanent { "hidden" } else { "cooldown" },
            c.error
        ))
        .await;
        list.insert(
            c.id.clone(),
            BlockedModel {
                reason: c.error.clone().unwrap_or_default(),
                added_at: now.to_rfc3339(),
                until,
            },
        );
        changed = true;
    }
    if changed {
        write_blocklist(&list).await?;
    }
    Ok(checks)
}

/// Send a tiny real request to each model (costs a little quota). Models
/// that fail permanently are hidden from future suggestions.
pub async fn verify_models(
    settings: &NineRouterSettings,
    models: &[String],
) -> Result<Vec<ModelCheck>, NineRouterError> {
    if models.is_empty() || models.len() > 8 {
        return Err(NineRouterError::InvalidCombo(
            "test between 1 and 8 models at a time".into(),
        ));
    }
    let client = management_client(settings)?;
    verify_with(&client, models).await
}

/// Show a hidden model in suggestions again.
pub async fn unblock_model(settings: &NineRouterSettings, id: &str) -> Result<(), NineRouterError> {
    management_client(settings)?;
    let mut list = read_blocklist().await;
    if list.remove(id).is_some() {
        write_blocklist(&list).await?;
        log_line(&format!("model {id} shown again")).await;
    }
    // Don't hide it again by policy (agent_blocked) once the owner chose it.
    let mut allowed = read_allowlist().await;
    if allowed.insert(id.to_string()) {
        write_allowlist(&allowed).await?;
    }
    Ok(())
}

/// What a HiveKanban write replaced: the old model list, or `None` when the
/// combo did not exist before (undo deletes it).
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ComboBackup {
    previous: Option<Vec<String>>,
    replaced_at: String,
}

fn combo_history_path() -> PathBuf {
    runtime_dir().join("combo-history.json")
}

async fn read_combo_history() -> std::collections::HashMap<String, ComboBackup> {
    tokio::fs::read_to_string(combo_history_path())
        .await
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

async fn write_combo_history(
    history: &std::collections::HashMap<String, ComboBackup>,
) -> std::io::Result<()> {
    tokio::fs::create_dir_all(runtime_dir()).await?;
    let raw = serde_json::to_string_pretty(history).map_err(std::io::Error::other)?;
    tokio::fs::write(combo_history_path(), raw).await
}

/// How 9router walks a combo's models.
///
/// `fallback` keeps using the first model until it fails, so consecutive
/// requests of a session hit the same provider and its prompt cache.
/// `round-robin` spreads requests across the models (and their quotas) but
/// switches provider on every request, which defeats prompt caching.
pub async fn set_combo_strategy(
    settings: &NineRouterSettings,
    strategy: &str,
) -> Result<(), NineRouterError> {
    if !matches!(strategy, "fallback" | "round-robin") {
        return Err(NineRouterError::InvalidCombo(
            "strategy must be fallback or round-robin".into(),
        ));
    }
    let client = management_client(settings)?;
    client.set_combo_strategy(strategy).await?;
    log_line(&format!("combo strategy set to {strategy}")).await;
    Ok(())
}

/// Turn per-session rotation on (rotations created now, combos walked as
/// fallback) or off (rotations removed, 9router back to round-robin).
/// Returns combo → rotation count.
pub async fn set_session_rotation(
    settings: &NineRouterSettings,
    enabled: bool,
) -> Result<std::collections::HashMap<String, usize>, NineRouterError> {
    if enabled {
        set_combo_strategy(settings, "fallback").await?;
        // Start clean so rotations of roles no longer rotated go away.
        rotation::remove_all(settings).await?;
        let mut combos: Vec<String> = rotation::ROTATED_ROLES
            .into_iter()
            .filter_map(|role| settings.roles.get(role).map(str::to_string))
            .filter(|id| !id.starts_with("auto/"))
            .collect();
        combos.sort();
        combos.dedup();
        rotation::sync(settings, &combos).await
    } else {
        // Off: sessions use the plain combos, still walked as fallback.
        // Request-level round-robin would move a session to another model on
        // every call and lose its prompt cache (ADR-040).
        rotation::remove_all(settings).await?;
        set_combo_strategy(settings, "fallback").await?;
        Ok(Default::default())
    }
}

/// Restore the combo HiveKanban last replaced (or delete it if HiveKanban
/// created it). One level of undo per combo.
pub async fn undo_combo(settings: &NineRouterSettings, name: &str) -> Result<(), NineRouterError> {
    let client = management_client(settings)?;
    let mut history = read_combo_history().await;
    let backup = history
        .remove(name)
        .ok_or_else(|| NineRouterError::InvalidCombo(format!("nothing to undo for {name}")))?;
    let current = client.combos().await?.into_iter().find(|c| c.name == name);
    match (backup.previous, current) {
        (Some(models), Some(current)) => client.update_combo(&current.id, &models).await?,
        (Some(models), None) => client.create_combo(name, &models).await?,
        (None, Some(current)) => client.delete_combo(&current.id).await?,
        (None, None) => {}
    }
    write_combo_history(&history).await?;
    log_line(&format!("combo {name} restored")).await;
    rotation::invalidate();
    Ok(())
}

/// Boot hook: start the router in the background when `auto_start` is on and
/// nothing is listening yet. Never blocks server startup.
pub fn spawn_autostart(settings: NineRouterSettings) {
    if !settings.auto_start {
        return;
    }
    tokio::spawn(async move {
        if probe(settings.port).await.is_some() {
            tracing::info!("9router already running on port {}", settings.port);
            return;
        }
        match start(&settings).await {
            Ok(()) => tracing::info!("9router auto-started on port {}", settings.port),
            Err(e) => tracing::warn!("9router auto-start failed: {e}"),
        }
    });
}

/// Require both the managed launcher and ownership of this listening socket.
pub async fn managed_listener(port: u16) -> Option<u32> {
    let pid = managed_pid()?;
    #[cfg(unix)]
    {
        let out = tokio::process::Command::new("lsof")
            .args([
                "-a",
                "-p",
                &pid.to_string(),
                "-nP",
                &format!("-iTCP:{port}"),
                "-sTCP:LISTEN",
                "-t",
            ])
            .output()
            .await
            .ok()?;
        if out.status.success()
            && is_hivekanban_managed_pid(pid, &runtime_dir().to_string_lossy()).await
        {
            return Some(pid);
        }
    }
    #[cfg(windows)]
    {
        let out = tokio::process::Command::new("netstat.exe")
            .args(["-ano", "-p", "tcp"])
            .output()
            .await
            .ok()?;
        if String::from_utf8_lossy(&out.stdout).lines().any(|line| {
            let fields: Vec<_> = line.split_whitespace().collect();
            fields.len() == 5
                && fields[1] == format!("127.0.0.1:{port}")
                && fields[3] == "LISTENING"
                && fields[4] == pid.to_string()
        }) {
            return Some(pid);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_uses_standard_port() {
        let s: NineRouterSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(s, NineRouterSettings::default());
        assert_eq!(s.port, DEFAULT_PORT);
        assert!(!s.auto_start);
    }

    #[test]
    fn package_version_requires_matching_name() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("package.json"),
            format!(r#"{{"name":"{PACKAGE_NAME}","version":"1.2.3"}}"#),
        )
        .unwrap();
        assert_eq!(read_package_version(dir.path()).as_deref(), Some("1.2.3"));

        std::fs::write(
            dir.path().join("package.json"),
            r#"{"name":"something-else","version":"1.2.3"}"#,
        )
        .unwrap();
        assert_eq!(read_package_version(dir.path()), None);
    }

    #[test]
    fn validates_combo_names() {
        assert!(valid_combo_name("coder"));
        assert!(valid_combo_name("fast_2-b"));
        assert!(!valid_combo_name(""));
        assert!(!valid_combo_name("bad name"));
        assert!(!valid_combo_name("../x"));
    }

    #[test]
    fn launcher_is_embedded() {
        assert!(LAUNCHER_SOURCE.contains("custom-server.js"));
        assert!(LAUNCHER_SOURCE.contains("server.js"));
    }

    /// End-to-end lifecycle against a real 9router install found on PATH.
    /// Uses a throwaway HOME so it never touches `~/.9router` or a running
    /// router. Run with:
    /// `cargo test -p services --lib nine_router::tests::lifecycle -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "needs a global 9router install and network-free npm runtime"]
    async fn lifecycle_with_isolated_home() {
        let home = tempfile::tempdir().unwrap();
        // SAFETY: test-only, runs alone (ignored by default).
        unsafe { std::env::set_var("HOME", home.path()) };
        let settings = NineRouterSettings {
            port: 20199,
            ..Default::default()
        };

        let before = status(&settings, false).await;
        assert_eq!(before.state, NineRouterState::Stopped, "{before:?}");

        start(&settings).await.expect("start");
        let up = status(&settings, false).await;
        assert_eq!(up.state, NineRouterState::Running, "{up:?}");
        assert!(up.pid.is_some());
        assert!(matches!(
            start(&settings).await,
            Err(NineRouterError::AlreadyRunning(20199))
        ));

        stop(&settings).await.expect("stop");
        let down = status(&settings, false).await;
        assert_eq!(down.state, NineRouterState::Stopped, "{down:?}");
        assert!(
            logs(50)
                .await
                .lines
                .iter()
                .any(|l| l.contains("9router is ready"))
        );
    }

    /// Install → start → update to npm latest (with smoke test) → rollback →
    /// stop, all under a throwaway HOME. Downloads from npm. Run with:
    /// `cargo test -p services --lib nine_router::tests::update -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "downloads 9router from npm"]
    async fn update_and_rollback_with_isolated_home() {
        let home = tempfile::tempdir().unwrap();
        // SAFETY: test-only, runs alone (ignored by default).
        unsafe { std::env::set_var("HOME", home.path()) };
        let settings = NineRouterSettings {
            port: 20198,
            ..Default::default()
        };
        let wait_idle = || async {
            for _ in 0..600 {
                if !with_runtime(|r| r.installing || r.updating) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            panic!("job did not finish");
        };

        install(&settings).await.expect("install");
        wait_idle().await;
        let installed = status(&settings, true).await;
        assert_eq!(
            installed.install_source,
            Some(NineRouterInstallSource::Managed)
        );
        assert_eq!(installed.installed_version.as_deref(), Some(PINNED_VERSION));
        // The machine's global 9router (used by the lifecycle test) is still
        // on PATH, so it must be reported as a leftover.
        assert!(installed.global_version.is_some(), "{installed:?}");
        let latest = installed.latest_version.clone().expect("npm latest");

        start(&settings).await.expect("start");
        if !installed.update_available {
            eprintln!("pinned {PINNED_VERSION} is already latest ({latest}); skipping update");
            stop(&settings).await.unwrap();
            return;
        }

        update(&settings).await.expect("update");
        wait_idle().await;
        let updated = status(&settings, false).await;
        assert_eq!(updated.last_error, None, "{updated:?}");
        assert_eq!(updated.installed_version.as_deref(), Some(latest.as_str()));
        assert_eq!(updated.previous_version.as_deref(), Some(PINNED_VERSION));
        assert_eq!(updated.state, NineRouterState::Running, "{updated:?}");

        rollback(&settings).await.expect("rollback");
        let rolled = status(&settings, false).await;
        assert_eq!(rolled.installed_version.as_deref(), Some(PINNED_VERSION));
        assert_eq!(rolled.previous_version.as_deref(), Some(latest.as_str()));
        assert_eq!(rolled.state, NineRouterState::Running, "{rolled:?}");

        stop(&settings).await.expect("stop");
    }
}
