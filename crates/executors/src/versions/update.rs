use super::{Package, Policy, Release, State, binary, probe, read, save, stable, valid};
use semver::Version;
use serde::Deserialize;
use std::{fs, path::Path, time::Duration};
use tokio::time::timeout;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    Check,
    Update,
    Rollback,
    Set {
        policy: Policy,
        version: Option<String>,
    },
    #[serde(skip)]
    Tick,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
async fn latest(p: Package) -> Result<String, String> {
    let url = format!(
        "https://registry.npmjs.org/{}/latest",
        p.npm.replace('/', "%2f")
    );
    let data = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(err)?
        .get(url)
        .send()
        .await
        .map_err(err)?
        .error_for_status()
        .map_err(err)?
        .json::<serde_json::Value>()
        .await
        .map_err(err)?;
    let v = data["version"].as_str().ok_or("Missing version")?;
    if data["name"] != p.npm || !valid(v) {
        return Err("Invalid npm release".into());
    }
    Ok(v.to_string())
}
async fn prepare(p: Package, dir: &Path, v: &str) -> Result<Release, String> {
    if !valid(v) {
        return Err("An exact semantic version is required".into());
    }
    let dest = dir.join(v);
    if !dest.exists() {
        let stage = tempfile::Builder::new()
            .prefix(".stage-")
            .tempdir_in(dir)
            .map_err(err)?;
        let npm = workspace_utils::shell::resolve_executable_path("npm")
            .await
            .ok_or("npm not found")?;
        let home = tempfile::tempdir().map_err(err)?;
        let mut installer = probe::isolated(&npm, home.path());
        for k in [
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "NO_PROXY",
            "NODE_EXTRA_CA_CERTS",
        ] {
            if let Some(v) = std::env::var_os(k) {
                installer.env(k, v);
            }
        }
        let out = timeout(
            Duration::from_secs(150),
            installer
                .current_dir(stage.path())
                .args([
                    "install",
                    "--no-audit",
                    "--no-fund",
                    "--no-save",
                    "--no-package-lock",
                    "--global=false",
                    "--registry=https://registry.npmjs.org",
                    "--prefix",
                ])
                .arg(stage.path())
                .arg(format!("{}@{v}", p.npm))
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| "npm install timed out")?
        .map_err(err)?;
        if !out.status.success() {
            return Err(format!(
                "npm install failed for {}@{v} ({})",
                p.npm, out.status
            ));
        }
        probe::check(p, &binary(stage.path(), p.bin), v)
            .await
            .map_err(|e| format!("Incompatible {v}: {e}"))?;
        fs::rename(stage.path(), &dest).map_err(err)?;
    } else {
        probe::check(p, &binary(&dest, p.bin), v).await?;
    }
    Ok(Release::Managed(v.into()))
}
fn activate(s: &mut State, policy: Policy, next: Release) {
    if s.active != next {
        s.previous = Some(std::mem::replace(&mut s.active, next));
    }
    s.policy = policy;
    s.error = None;
    s.rejected = None;
}
async fn verify(p: Package, dir: &Path, r: &Release) -> Result<(), String> {
    match r {
        Release::Local => {
            let exe = workspace_utils::shell::resolve_executable_path(p.bin)
                .await
                .ok_or("Local executable not found")?;
            let v = probe::version(&exe).await?;
            probe::check(p, &exe, &v).await
        }
        Release::Baseline => Ok(()),
        Release::Npx(v) if valid(v) => Ok(()),
        Release::Managed(v) if valid(v) => probe::check(p, &binary(&dir.join(v), p.bin), v).await,
        _ => Err("Invalid saved release".into()),
    }
}
async fn rollback(p: Package, dir: &Path, s: &mut State) -> Result<(), String> {
    let prev = s.previous.clone().ok_or("No previous release")?;
    verify(p, dir, &prev).await?;
    let policy = if prev == Release::Local {
        Policy::Local
    } else {
        Policy::Pinned
    };
    activate(s, policy, prev);
    Ok(())
}
fn target(p: Package, s: &State, policy: Policy, v: &str, automatic: bool) -> Result<bool, String> {
    if !valid(v) {
        return Err("Invalid release".into());
    }
    if policy == Policy::AutoStable {
        if !stable(p.bin, v) {
            return Err("Waiting for a stable release".into());
        }
        if let Some(cur) = p.version(&s.active)
            && Version::parse(cur)
                .map_err(err)?
                .cmp_precedence(&Version::parse(v).map_err(err)?)
                .is_gt()
            && stable(p.bin, cur)
        {
            return Ok(false);
        }
    }
    Ok(!automatic || s.rejected.as_deref() != Some(v))
}
async fn apply(p: Package, dir: &Path, s: &mut State, a: Action) -> Result<(), String> {
    let auto = matches!(a, Action::Tick);
    if matches!(a, Action::Rollback) {
        return rollback(p, dir, s).await;
    }
    if auto && matches!(s.active, Release::Managed(_)) {
        // Retry a failed probe before moving the pointer. Never retry an owner task.
        if verify(p, dir, &s.active).await.is_err()
            && let Err(e) = verify(p, dir, &s.active).await
        {
            let failed = p.version(&s.active).map(str::to_owned);
            rollback(p, dir, s).await?;
            s.rejected = failed;
            return Err(format!("Rolled back after failed CLI check: {e}"));
        }
    }
    let policy = match &a {
        Action::Set { policy, .. } => *policy,
        _ => s.policy,
    };
    if let Action::Set {
        policy: Policy::Local,
        ..
    } = a
    {
        verify(p, dir, &Release::Local).await?;
        activate(s, Policy::Local, Release::Local);
        return Ok(());
    }
    let version = if let Action::Set {
        policy: Policy::Pinned,
        version,
    } = a
    {
        version.ok_or("Enter a version")?
    } else {
        let v = latest(p).await?;
        s.latest = Some(v.clone());
        s.checked = chrono::Utc::now().timestamp();
        if matches!(a, Action::Check) && s.rejected.is_none() {
            s.error = None;
        }
        if matches!(a, Action::Check) || matches!(policy, Policy::Pinned | Policy::Local) {
            return Ok(());
        }
        v
    };
    if !target(p, s, policy, &version, auto)? {
        s.policy = policy;
        return Ok(());
    }
    if auto && matches!(&s.active,Release::Managed(v) if *v==version) {
        s.error = None;
        return Ok(());
    }
    let release = prepare(p, dir, &version).await.inspect_err(|e| {
        if e.starts_with("Incompatible ") {
            s.rejected = Some(version.clone())
        }
    })?;
    activate(s, policy, release);
    Ok(())
}
pub async fn run(p: Package, a: Action) -> Result<State, String> {
    let dir = p.dir();
    fs::create_dir_all(&dir).map_err(err)?;
    let lock = fs::File::create(dir.join(".update.lock")).map_err(err)?;
    lock.try_lock().map_err(|_| "Another update is running")?;
    let mut state = read(&dir).map_err(err)?;
    if matches!(a, Action::Tick) && matches!(state.policy, Policy::Pinned | Policy::Local) {
        return Ok(state);
    }
    let res = apply(p, &dir, &mut state, a).await;
    if state.previous == Some(Release::Baseline) {
        state.previous = Some(Release::Npx(p.baseline.into()));
    }
    if let Err(e) = &res {
        state.error = Some(e.clone());
    }
    save(&dir.join("state.json"), &state).map_err(err)?;
    res.map(|_| state)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_guards() {
        let p = super::super::package("codex").unwrap();
        let mut s = State::default();
        assert!(!target(p, &s, Policy::AutoStable, "0.140.0", true).unwrap());
        assert!(target(p, &s, Policy::AutoStable, "0.178.0-alpha.5", true).is_err());
        assert!(target(p, &s, Policy::Latest, "0.178.0-alpha.5", true).unwrap());
        assert!(target(p, &s, Policy::Pinned, "0.140.0", false).unwrap());
        activate(
            &mut s,
            Policy::AutoStable,
            Release::Managed("0.178.0".into()),
        );
        assert_eq!(s.previous, Some(Release::Baseline));
        s.rejected = Some("0.180.0".into());
        assert!(!target(p, &s, Policy::AutoStable, "0.180.0", true).unwrap());
    }
    #[tokio::test]
    async fn rollback_offline_and_invalid_pin() {
        let dir = tempfile::tempdir().unwrap();
        let p = super::super::package("codex").unwrap();
        let mut s = State::default();
        let old = Release::Managed("0.178.0".into());
        activate(&mut s, Policy::AutoStable, old.clone());
        assert!(
            apply(
                p,
                dir.path(),
                &mut s,
                Action::Set {
                    policy: Policy::Pinned,
                    version: Some("../bad".into())
                }
            )
            .await
            .is_err()
        );
        assert_eq!(s.active, old);
        apply(p, dir.path(), &mut s, Action::Tick)
            .await
            .unwrap_err();
        assert_eq!(s.active, Release::Baseline);
        assert_eq!(s.policy, Policy::Pinned);
        assert!(rollback(p, dir.path(), &mut s).await.is_err());
        assert_eq!(s.active, Release::Baseline);
    }
}

#[tokio::test]
#[ignore = "Downloads official npm packages into an isolated temporary directory"]
async fn managed_install() {
    for name in std::env::var("HD_PROBE_PACKAGES")
        .unwrap_or("codex".into())
        .split(',')
    {
        let p = super::package(name).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let v = latest(p).await.unwrap();
        println!("staging {}@{v}", p.npm);
        if std::env::var("HD_EXPECT_REJECTION").is_ok() {
            let mut state = State::default();
            let error = apply(p, dir.path(), &mut state, Action::Update)
                .await
                .unwrap_err();
            assert!(error.starts_with("Incompatible "), "{error}");
            assert_eq!(state.active, Release::Baseline);
            assert_eq!(state.rejected.as_deref(), Some(v.as_str()));
            assert!(!dir.path().join(&v).exists());
            println!("Rejected safely: {error}");
            continue;
        }
        let release = prepare(p, dir.path(), &v).await.unwrap();
        verify(p, dir.path(), &release).await.unwrap();
        let mut s = State::default();
        activate(&mut s, Policy::AutoStable, release);
        rollback(p, dir.path(), &mut s).await.unwrap();
        assert_eq!(s.active, Release::Baseline);
    }
}
