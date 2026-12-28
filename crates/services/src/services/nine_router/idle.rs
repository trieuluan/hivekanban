// Managed patch releases only. A manual downgrade is a pin until the user updates.
use super::*;
use sqlx::SqlitePool;

fn compatible(current: &str, target: &str) -> bool {
    current
        .split(['-', '+'])
        .next()
        .and_then(|v| v.rsplit_once('.'))
        .zip(target.rsplit_once('.'))
        .is_some_and(|((a, _), (b, _))| a == b)
        && !target.contains('-')
        && versions::is_newer(target, current)
}
async fn idle(pool: &SqlitePool) -> bool {
    sqlx::query_scalar::<_,bool>("SELECT NOT EXISTS(SELECT 1 FROM execution_processes WHERE status='running') AND NOT EXISTS(SELECT 1 FROM hive_auto_trials WHERE outcome='running') AND NOT EXISTS(SELECT 1 FROM hive_benchmark_jobs WHERE state='running')").fetch_one(pool).await.unwrap_or(false)
}
pub(super) async fn valid(port: u16) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(PROBE_TIMEOUT)
        .build()
    else {
        return false;
    };
    let Ok(res) = client
        .get(format!("http://127.0.0.1:{port}/api/routing/capabilities"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
    else {
        return false;
    };
    res.json::<serde_json::Value>().await.is_ok_and(|v| {
        v["version"] == 1 && v["roleFeedback"] == true && v["backgroundQuota"]["version"] == 1
    })
}

pub async fn refresh(
    pool: &SqlitePool,
    settings: &NineRouterSettings,
    config: &tokio::sync::RwLock<crate::services::config::Config>,
) {
    if !settings.auto_start
        || !settings.allow_management
        || runtime_dir().join("pinned").exists()
        || !idle(pool).await
    {
        return;
    }
    let Some(current) = versions::active() else {
        return;
    };
    if versions::previous().is_some_and(|p| versions::is_newer(&p, &current)) {
        return;
    }
    let Some(pid) = managed_listener(settings.port).await else {
        return;
    };
    let Some(target) = versions::latest(false)
        .await
        .filter(|t| compatible(&current, t))
    else {
        return;
    };
    let (Some(npm), Some(node)) = (
        resolve_executable_path("npm").await,
        resolve_executable_path("node").await,
    ) else {
        return;
    };
    if begin_job(true).is_err() {
        return;
    }
    let result: Result<(), String> = async {
        npm_install(&npm, &target).await?;
        let candidate = Install {
            source: NineRouterInstallSource::Managed,
            dir: versions::version_package_dir(&target),
            version: target.clone(),
        };
        smoke_test(&node, &candidate.dir, true)
            .await
            .map_err(|e| e.to_string())?;
        let _lock = LIFECYCLE.lock().await;
        let port = settings.port;
        if versions::active().as_deref() != Some(current.as_str())
            || runtime_dir().join("pinned").exists()
            || managed_listener(port).await != Some(pid)
            || !idle(pool).await
        {
            return Ok(());
        }
        let latest = config.read().await.nine_router.clone();
        if !compatible(&current, &target)
            || !latest.auto_start
            || !latest.allow_management
            || latest.port != port
        {
            return Ok(());
        }
        utils::process::terminate_process_group_by_pid(pid)
            .await
            .map_err(|e| e.to_string())?;
        let _ = tokio::fs::remove_file(pid_path()).await;
        if spawn_and_wait(&node, &candidate, port).await.is_ok()
            && valid(port).await
            && versions::activate(&target).is_ok()
        {
            versions::prune();
            log_line(&format!("HiveRouter updated while idle to {target}")).await;
            return Ok(());
        }
        if let Some(child) = managed_pid() {
            utils::process::terminate_process_group_by_pid(child)
                .await
                .map_err(|e| e.to_string())?;
            let _ = tokio::fs::remove_file(pid_path()).await;
        }
        versions::activate(&current).map_err(|e| e.to_string())?;
        let old = Install {
            source: NineRouterInstallSource::Managed,
            dir: versions::version_package_dir(&current),
            version: current.clone(),
        };
        spawn_and_wait(&node, &old, port)
            .await
            .map_err(|e| e.to_string())?;
        Err(format!(
            "HiveRouter {target} failed validation. Restored {current}."
        ))
    }
    .await;
    end_job(result);
}
#[test]
fn patch_releases_only() {
    assert!(compatible("1.2.1", "1.2.2"));
    assert!(compatible("1.2.1-local.abc", "1.2.1"));
    assert!(!compatible("1.2.1", "1.3.0"));
    assert!(!compatible("1.2.1", "1.2.2-beta"));
    assert!(!compatible("1.2.1", "1.2.0"));
}
