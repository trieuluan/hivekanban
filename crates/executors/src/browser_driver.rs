//! Immutable, backend-pinned headless QA tools. See ADR-174.
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::OnceLock,
};

use sha2::{Digest, Sha256};

use crate::env::ExecutionEnv;

const FILES: [(&str, &[u8]); 4] = [
    (
        "cdp.mjs",
        include_bytes!("../../../scripts/browser/cdp.mjs"),
    ),
    (
        "cdp-transport.mjs",
        include_bytes!("../../../scripts/browser/cdp-transport.mjs"),
    ),
    (
        "chrome-owner.mjs",
        include_bytes!("../../../scripts/browser/chrome-owner.mjs"),
    ),
    (
        "compat.mjs",
        include_bytes!("../../../scripts/browser/compat.mjs"),
    ),
];
const MAX_FILE: u64 = 1024 * 1024;
pub const GUIDANCE: &str = r#"
For permitted isolated headless Chrome QA (Node 22+), use const {launch}=await import(process.env.HIVEKANBAN_BROWSER_DRIVER) and close in finally. For legacy scripts importing scripts/browser/cdp.mjs run node --import "$HIVEKANBAN_BROWSER_COMPAT" script.mjs from the repo root. Do not edit the managed runtime. This does not replace required preview checks or authorize personal browser access."#;

fn fingerprint(mut content: impl FnMut(&str, &[u8]) -> io::Result<Vec<u8>>) -> io::Result<String> {
    let mut hash = Sha256::new();
    for (name, embedded) in FILES {
        let bytes = content(name, embedded)?;
        hash.update(name);
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn valid_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn verify(dir: &Path, id: &str) -> io::Result<()> {
    if !dir.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("expected browser version directory"));
    }
    let digest = fingerprint(|name, _| {
        let file = dir.join(name);
        let meta = file.symlink_metadata()?;
        if !meta.is_file() || meta.len() > MAX_FILE || !meta.permissions().readonly() {
            return Err(io::Error::other("unsafe browser driver file"));
        }
        fs::read(file)
    })?;
    if digest != id {
        return Err(io::Error::other("browser driver checksum mismatch"));
    }
    Ok(())
}

struct Driver {
    dir: PathBuf,
    id: String,
    // One backend can serve many overlapping executions. Keep the shared
    // lease through idle periods too, including when the Mac is asleep.
    _lease: File,
}

fn lease(dir: &Path) -> io::Result<File> {
    let path = dir.join(".lease");
    if !path.symlink_metadata()?.is_file() {
        return Err(io::Error::other("invalid lease"));
    }
    File::options().read(true).write(true).open(path)
}

fn collect(root: &Path, current: &Path) -> io::Result<()> {
    let mut old = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry.path() != current
            && entry.file_type()?.is_dir()
            && valid_id(&entry.file_name().to_string_lossy())
            && verify(&entry.path(), &entry.file_name().to_string_lossy()).is_ok()
        {
            old.push((entry.metadata()?.modified()?, entry.path()));
        }
    }
    old.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    // Retain the two newest alternatives for explicit rollback. Never
    // remove an unknown directory, an unverified version or a live lease.
    for (_, path) in old.into_iter().skip(2) {
        let Ok(lock) = lease(&path) else { continue };
        if lock.try_lock().is_err() {
            continue;
        }
        // A detached tmux session leaves an extra per-execution pin.
        let expected = FILES.len() + 1;
        if fs::read_dir(&path)?.count() != expected {
            continue;
        }
        drop(lock); // installer lock still held, including on Windows
        fs::remove_dir_all(path)?;
    }
    Ok(())
}

impl Driver {
    fn install(root: &Path, pin: Option<&str>) -> io::Result<Self> {
        let embedded = fingerprint(|_, bytes| Ok(bytes.to_vec()))?;
        let id = pin.unwrap_or(&embedded);
        if !valid_id(id) {
            return Err(io::Error::other("invalid HIVEKANBAN_BROWSER_VERSION"));
        }
        fs::create_dir_all(root)?;
        if !root.symlink_metadata()?.is_dir() {
            return Err(io::Error::other("invalid browser runtime root"));
        }
        let root = root.canonicalize()?;
        let guard = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(root.join(".install.lock"))?;
        // Do not stall backend startup indefinitely behind another publisher.
        for attempt in 0..=50 {
            match guard.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) if attempt < 50 => {
                    std::thread::sleep(std::time::Duration::from_millis(10))
                }
                Err(error) => return Err(error.into()),
            }
        }
        let dir = root.join(id);
        if id == embedded && !dir.try_exists()? {
            let tmp = tempfile::Builder::new()
                .prefix(".install-")
                .tempdir_in(&root)?;
            File::create_new(tmp.path().join(".lease"))?;
            for (name, bytes) in FILES {
                let path = tmp.path().join(name);
                fs::write(&path, bytes)?;
                let mut perms = path.metadata()?.permissions();
                perms.set_readonly(true);
                fs::set_permissions(path, perms)?;
            }
            verify(tmp.path(), id)?;
            fs::rename(tmp.path(), &dir)?;
        }
        verify(&dir, id)?;
        let lock = lease(&dir)?;
        lock.try_lock_shared()?;
        if let Err(error) = collect(&root, &dir) {
            tracing::warn!(%error,"Browser driver cleanup skipped");
        }
        Ok(Self {
            dir,
            id: id.to_owned(),
            _lease: lock,
        })
    }

    fn pin(&self, id: uuid::Uuid) -> io::Result<()> {
        File::create_new(self.dir.join(format!(".detached-{id}")))?;
        Ok(())
    }

    fn bind(&self, env: &mut ExecutionEnv) -> io::Result<()> {
        verify(&self.dir, &self.id)?;
        for (key, name) in [
            ("HIVEKANBAN_BROWSER_DRIVER", "cdp.mjs"),
            ("HIVEKANBAN_BROWSER_COMPAT", "compat.mjs"),
        ] {
            let url = reqwest::Url::from_file_path(self.dir.join(name))
                .map_err(|_| io::Error::other("invalid browser path"))?;
            env.insert(key, url.to_string());
        }
        Ok(())
    }
}

fn runtime() -> io::Result<&'static Driver> {
    static DRIVER: OnceLock<Driver> = OnceLock::new();
    if let Some(driver) = DRIVER.get() {
        return Ok(driver);
    }
    let root = workspace_utils::assets::asset_dir().join("runtime/browser");
    let pin = std::env::var("HIVEKANBAN_BROWSER_VERSION").ok();
    let driver = Driver::install(&root, pin.as_deref())?;
    Ok(DRIVER.get_or_init(|| driver))
}

// tmux can be re-adopted by a newer backend. Its pin must outlive this process.
pub fn pin_detached(id: uuid::Uuid) -> io::Result<()> {
    runtime()?.pin(id)
}

fn release(root: &Path, id: uuid::Uuid) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if valid_id(&entry.file_name().to_string_lossy())
            && entry.file_type().is_ok_and(|ty| ty.is_dir())
        {
            let file = entry.path().join(format!(".detached-{id}"));
            if let Err(error) = fs::remove_file(file)
                && error.kind() != io::ErrorKind::NotFound
            {
                tracing::warn!(%error,%id,"Could not release Chrome runtime pin");
            }
        }
    }
}
pub fn release_detached(id: uuid::Uuid) {
    release(
        &workspace_utils::assets::asset_dir().join("runtime/browser"),
        id,
    );
}

pub fn prepare() {
    match runtime() {
        Ok(driver) => tracing::info!(version=%driver.id,"Headless Chrome driver ready"),
        Err(error) => tracing::warn!(%error,"Headless Chrome driver unavailable"),
    }
}

pub fn bind(env: &mut ExecutionEnv) -> bool {
    if let Err(error) = runtime().and_then(|driver| driver.bind(env)) {
        tracing::warn!(%error,"Skipping managed Chrome driver for this execution");
        return false;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env() -> ExecutionEnv {
        ExecutionEnv::new(Default::default(), false, String::new())
    }

    #[test]
    fn concurrent_publication_and_pinned_rollback() {
        let root = tempfile::Builder::new().prefix("QA # ").tempdir().unwrap();
        let drivers = std::thread::scope(|s| {
            let threads: Vec<_> = (0..4)
                .map(|_| s.spawn(|| Driver::install(root.path(), None).unwrap()))
                .collect();
            threads
                .into_iter()
                .map(|t| t.join().unwrap())
                .collect::<Vec<_>>()
        });
        for d in &drivers {
            assert_eq!(d.dir, drivers[0].dir);
            let mut env = env();
            d.bind(&mut env).unwrap();
            let url = reqwest::Url::parse(env.get("HIVEKANBAN_BROWSER_DRIVER").unwrap()).unwrap();
            assert_eq!(url.to_file_path().unwrap(), d.dir.join("cdp.mjs"));
        }
        assert!(Driver::install(root.path(), Some("../other")).is_err());
        assert!(Driver::install(root.path(), Some(&"0".repeat(64))).is_err());
        assert!(Driver::install(root.path(), Some(&drivers[0].id)).is_ok());
    }

    fn fixture(root: &Path, suffix: &[u8]) -> String {
        let tmp = tempfile::tempdir_in(root).unwrap();
        let id = fingerprint(|name, bytes| {
            let mut bytes = bytes.to_vec();
            bytes.extend_from_slice(suffix);
            let file = tmp.path().join(name);
            fs::write(&file, &bytes)?;
            let mut perms = file.metadata()?.permissions();
            perms.set_readonly(true);
            fs::set_permissions(file, perms)?;
            Ok(bytes)
        })
        .unwrap();
        File::create_new(tmp.path().join(".lease")).unwrap();
        fs::rename(tmp.path(), root.join(&id)).unwrap();
        id
    }

    #[test]
    fn rollback_selects_a_verified_prior_version_without_switching_live_agents() {
        let root = tempfile::tempdir().unwrap();
        let current = Driver::install(root.path(), None).unwrap();
        let id = fixture(root.path(), b"\n// prior release");
        let prior = Driver::install(root.path(), Some(&id)).unwrap();
        assert_ne!(current.id, prior.id);
        assert_eq!(prior.id, id);
        assert_eq!(Driver::install(root.path(), None).unwrap().id, current.id);
        let mut first = env();
        let mut second = env();
        current.bind(&mut first).unwrap();
        prior.bind(&mut second).unwrap();
        assert_ne!(
            first.get("HIVEKANBAN_BROWSER_DRIVER"),
            second.get("HIVEKANBAN_BROWSER_DRIVER")
        );
    }

    #[test]
    fn reject_corruption_before_dispatch() {
        let root = tempfile::tempdir().unwrap();
        let d = Driver::install(root.path(), None).unwrap();
        let file = d.dir.join("cdp.mjs");
        fs::rename(&file, d.dir.join("saved")).unwrap();
        fs::write(&file, b"bad").unwrap();
        let mut perms = file.metadata().unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&file, perms).unwrap();
        let mut env = env();
        assert!(d.bind(&mut env).is_err());
        assert!(env.vars.is_empty());
        assert!(Driver::install(root.path(), None).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn gc_respects_live_and_detached_versions() {
        let root = tempfile::tempdir().unwrap();
        let d = Driver::install(root.path(), None).unwrap();
        // A malformed directory must not consume a rollback slot.
        fs::create_dir(root.path().join("0".repeat(64))).unwrap();
        let newer = std::time::SystemTime::now() + std::time::Duration::from_secs(30);
        let other = root.path().join("current");
        collect(root.path(), &other).unwrap();
        for suffix in [b"// a", b"// b"] {
            let path = root.path().join(fixture(root.path(), suffix));
            File::open(path).unwrap().set_modified(newer).unwrap();
        }
        collect(root.path(), &other).unwrap();
        assert!(d.dir.exists());
        let id = uuid::Uuid::new_v4();
        d.pin(id).unwrap();
        let path = d.dir.clone();
        drop(d);
        collect(root.path(), &other).unwrap();
        assert!(path.exists());
        release(root.path(), id);
        collect(root.path(), &other).unwrap();
        assert!(!path.exists());
    }
}
