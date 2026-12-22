//! Per-plugin bindings to immutable, host-owned model installations.
use super::*;

#[derive(Clone, Deserialize, Serialize)]
pub struct Spec {
    pub id: String,
    pub label: String,
    pub version: String,
    pub installer: String,
    #[serde(default)]
    pub when: BTreeMap<String, String>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Binding {
    slot: Uuid,
    revision: String,
    version: String,
    bytes: u64,
}
type Registry = BTreeMap<String, BTreeMap<String, Binding>>;

fn invalid() -> PluginError {
    PluginError::BadRequest("Invalid or changed model declaration".into())
}
fn lock() -> Result<std::sync::MutexGuard<'static, ()>, PluginError> {
    WRITE_LOCK.lock().map_err(|_| invalid())
}
fn root(dir: &Path) -> PathBuf {
    dir.join("plugin_models")
}
fn registry(dir: &Path) -> PathBuf {
    root(dir).join("registry.json")
}
pub(super) fn specs(dir: &Path, name: &str) -> Result<Vec<Spec>, PluginError> {
    if !valid_name(name) {
        return Err(invalid());
    }
    let base = plugin_asset_dir(dir, name);
    for file in [".claude-plugin/plugin.json", "plugin.json"] {
        let path = base.join(file);
        if path.is_file() {
            let manifest: Value = read_json_or_default(&path)?;
            let Some(raw) = manifest.get("hiveModels") else {
                return Ok(vec![]);
            };
            let specs: Vec<Spec> = serde_json::from_value(raw.clone()).map_err(|_| invalid())?;
            let mut ids = BTreeSet::new();
            for s in &specs {
                if !valid_name(&s.id)
                    || !ids.insert(&s.id)
                    || s.version.is_empty()
                    || !s.installer.ends_with(".mjs")
                {
                    return Err(invalid());
                }
            }
            return Ok(specs);
        }
    }
    Ok(vec![])
}

fn resolve(dir: &Path, name: &str, s: &Spec) -> Result<(PathBuf, String), PluginError> {
    let base = plugin_asset_dir(dir, name);
    let script = resolve_rel_path(&base, &s.installer)?.canonicalize()?;
    if !script.starts_with(base.canonicalize()?) || !script.is_file() {
        return Err(invalid());
    }
    let hash = Sha256::digest(fs::read(&script)?);
    Ok((script, format!("{}:{hash:x}", s.version)))
}
pub fn list(dir: &Path, name: &str) -> Result<Vec<Value>, PluginError> {
    let _guard = lock()?;
    let all: Registry = read_json_or_default(&registry(dir))?;
    let mut result = vec![];
    for spec in specs(dir, name)? {
        let (_, revision) = resolve(dir, name, &spec)?;
        let current = all.get(name).and_then(|m| m.get(&spec.id));
        let users: Vec<_> = all
            .iter()
            .filter(|(_, m)| {
                m.get(&spec.id)
                    .is_some_and(|b| current.is_some_and(|c| c.slot == b.slot))
            })
            .map(|(n, _)| n)
            .collect();
        let ready = current
            .is_some_and(|b| b.revision == revision && root(dir).join(b.slot.to_string()).is_dir());
        let reusable = shared(&all, dir, &spec.id, &revision).is_some();
        result.push(
            json!({"spec":spec,"current":current,"users":users,"ready":ready,"reusable":reusable}),
        );
    }
    Ok(result)
}

fn persist(dir: &Path, all: &Registry, old: Option<Binding>) -> Result<(), PluginError> {
    write_atomic(&registry(dir), all, false)?;
    if let Some(b) = old
        && !all.values().any(|m| m.values().any(|x| x.slot == b.slot))
    {
        let path = root(dir).join(b.slot.to_string());
        if path.exists() {
            let _ = fs::remove_dir_all(path);
        }
    }
    Ok(())
}
pub(super) fn detach(dir: &Path, name: &str, keep: &[Spec]) -> Result<(), PluginError> {
    let mut all: Registry = read_json_or_default(&registry(dir))?;
    let Some(bindings) = all.get_mut(name) else {
        return Ok(());
    };
    let mut stale = vec![];
    bindings.retain(|id, b| {
        if keep.iter().any(|s| &s.id == id) {
            true
        } else {
            stale.push(b.clone());
            false
        }
    });
    if bindings.is_empty() {
        all.remove(name);
    }
    for b in stale {
        persist(dir, &all, Some(b))?;
    }
    Ok(())
}
pub fn remove(dir: &Path, name: &str, id: &str) -> Result<(), PluginError> {
    let _guard = lock()?;
    let mut all: Registry = read_json_or_default(&registry(dir))?;
    let old = all
        .get_mut(name)
        .and_then(|m| m.remove(id))
        .ok_or_else(invalid)?;
    persist(dir, &all, Some(old))
}

pub struct Install {
    pub script: PathBuf,
    pub path: PathBuf,
    dir: PathBuf,
    name: String,
    pub id: String,
    revision: String,
    slot: Uuid,
    committed: bool,
}
impl Drop for Install {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}
fn selected(dir: &Path, name: &str, id: &str) -> Result<(Spec, PathBuf, String), PluginError> {
    if !read_plugins(dir)?
        .iter()
        .any(|p| p.name == name && p.enabled)
    {
        return Err(invalid());
    }
    let spec = specs(dir, name)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(invalid)?;
    let (script, revision) = resolve(dir, name, &spec)?;
    Ok((spec, script, revision))
}

fn shared(all: &Registry, dir: &Path, id: &str, revision: &str) -> Option<Binding> {
    all.values()
        .filter_map(|m| m.get(id))
        .find(|b| b.revision == revision && root(dir).join(b.slot.to_string()).is_dir())
        .cloned()
}

pub fn begin(dir: &Path, name: &str, id: &str) -> Result<Option<Install>, PluginError> {
    let _guard = lock()?;
    let (_, script, revision) = selected(dir, name, id)?;
    let mut all: Registry = read_json_or_default(&registry(dir))?;
    let shared = shared(&all, dir, id, &revision);
    if let Some(b) = shared {
        let old = all.entry(name.into()).or_default().insert(id.into(), b);
        persist(dir, &all, old)?;
        return Ok(None);
    }
    let slot = Uuid::new_v4();
    fs::create_dir_all(root(dir))?;
    let path = root(dir).join(slot.to_string());
    fs::create_dir(&path)?;
    Ok(Some(Install {
        script,
        path,
        dir: dir.into(),
        name: name.into(),
        id: id.into(),
        revision,
        slot,
        committed: false,
    }))
}
impl Install {
    pub fn finish(mut self) -> Result<(), PluginError> {
        let bytes = walkdir::WalkDir::new(&self.path)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_file())
            .filter_map(|e| e.metadata().ok())
            .map(|m| m.len())
            .sum::<u64>();
        if bytes == 0 {
            return Err(invalid());
        }
        let _guard = lock()?;
        let (spec, _, revision) = selected(&self.dir, &self.name, &self.id)?;
        if revision != self.revision {
            return Err(invalid());
        }
        let mut all: Registry = read_json_or_default(&registry(&self.dir))?;
        let old = all.entry(self.name.clone()).or_default().insert(
            self.id.clone(),
            Binding {
                slot: self.slot,
                revision,
                bytes,
                version: spec.version,
            },
        );
        persist(&self.dir, &all, old)?;
        self.committed = true;
        Ok(())
    }
}
