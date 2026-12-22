//! Dependencies are references. Only the owning plugin supplies files, credentials and scope.
use super::*;
use semver::{Version, VersionReq};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DependencyKind {
    Skill,
    Mcp,
    System,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PluginDependency {
    pub kind: DependencyKind,
    pub name: String,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub optional: bool,
    #[serde(default)]
    pub aliases: Vec<String>,
    // Original name of a bundled resource replaced by an explicit Reuse decision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bundled_as: Option<String>,
}

#[derive(Debug, Serialize, TS)]
pub struct DependencyStatus {
    pub dependency: PluginDependency,
    pub status: String,
    pub installed_version: Option<String>,
    pub roles: Vec<String>,
    pub boards: Vec<String>,
    pub clis: Vec<String>,
    pub on_demand: bool,
}

use DependencyKind::*;

impl PluginDependency {
    fn accepts(&self, version: &str) -> bool {
        self.version.as_ref().is_none_or(|req| {
            VersionReq::parse(req).is_ok_and(|r| {
                Version::parse(version.trim_start_matches('v')).is_ok_and(|v| r.matches(&v))
            })
        })
    }
    fn provided_by(&self, p: &InstalledPlugin) -> bool {
        self.provider.as_ref().is_none_or(|owner| owner == &p.name)
            && match self.kind {
                Skill => p.skills.iter().any(|s| s.name == self.name),
                Mcp => p.mcp.iter().any(|m| m.name == self.name),
                System => false,
            }
    }
}

fn validate(deps: &[PluginDependency]) -> Result<(), PluginError> {
    let mut seen = BTreeSet::new();
    if deps.len() > 64 {
        return Err(PluginError::BadRequest(
            "Too many plugin dependencies".into(),
        ));
    }
    for d in deps {
        if !valid_name(&d.name)
            || d.name == "hivekanban"
            || !seen.insert((d.kind, &d.name))
            || d.provider.as_ref().is_some_and(|v| !valid_name(v))
            || d.aliases.len() > 16
            || d.aliases
                .iter()
                .any(|a| !valid_name(a) || a == "hivekanban")
            || d.version
                .as_ref()
                .is_some_and(|v| VersionReq::parse(v).is_err())
            || (d.kind == System
                && (d.provider.is_some()
                    || !d.aliases.is_empty()
                    || probe_command(&d.name).is_none()))
        {
            return Err(PluginError::BadRequest(format!(
                "Invalid or duplicate dependency: {}",
                d.name
            )));
        }
    }
    Ok(())
}

pub(super) fn parse(
    obj: &serde_json::Map<String, Value>,
) -> Result<Option<Vec<PluginDependency>>, PluginError> {
    let Some(raw) = obj.get("hiveDependencies") else {
        return Ok(None);
    };
    let deps: Vec<PluginDependency> = serde_json::from_value(raw.clone())
        .map_err(|e| PluginError::BadRequest(format!("Invalid hiveDependencies: {e}")))?;
    validate(&deps)?;
    if deps.iter().any(|d| d.bundled_as.is_some()) {
        return Err(PluginError::BadRequest(
            "bundled_as is registry metadata".into(),
        ));
    }
    Ok(Some(deps))
}

// Never execute a manifest-supplied command, package installer or shell.
fn probe_command(name: &str) -> Option<(&'static str, &'static str)> {
    Some(match name {
        "node" => ("node", "--version"),
        "uvx" => ("uvx", "--version"),
        #[cfg(target_os = "macos")]
        "chrome" => (
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "--version",
        ),
        #[cfg(not(target_os = "macos"))]
        "chrome" => ("google-chrome", "--version"),
        "remotion" => ("remotion", "versions"),
        "ffmpeg" => ("ffmpeg", "-version"),
        "ffprobe" => ("ffprobe", "-version"),
        "python3" => ("python3", "--version"),
        "git" => ("git", "--version"),
        "blender" => ("blender", "--version"),
        _ => return None,
    })
}

// Avoid relaunching version commands for every agent turn. A manual check bypasses this cache.
fn system_version(name: &str, for_run: bool) -> Option<String> {
    use std::time::{Duration, Instant};
    type Versions = BTreeMap<String, (Instant, Option<String>)>;
    static CACHE: Mutex<Versions> = Mutex::new(BTreeMap::new());
    if for_run
        && let Ok(cache) = CACHE.lock()
        && let Some((at, result)) = cache.get(name)
        && at.elapsed() < Duration::from_secs(60)
    {
        return result.clone();
    }
    let result = probe(name);
    if let Ok(mut cache) = CACHE.lock() {
        cache.insert(name.to_owned(), (Instant::now(), result.clone()));
    }
    result
}

fn probe(name: &str) -> Option<String> {
    use std::{
        io::Read,
        process::Stdio,
        time::{Duration, Instant},
    };
    // Chrome on Windows is a GUI executable and does not print --version.
    // Inspect the versioned application directory without launching a window.
    #[cfg(windows)]
    if name == "chrome" {
        return ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
            .into_iter()
            .filter_map(std::env::var_os)
            .map(|base| PathBuf::from(base).join("Google/Chrome/Application"))
            .filter(|dir| dir.join("chrome.exe").is_file())
            .filter_map(|dir| fs::read_dir(dir).ok())
            .flatten()
            .flatten()
            .filter(|entry| entry.path().join("chrome.dll").is_file())
            .filter_map(|entry| {
                let file = entry.file_name();
                let mut parts = file.to_str()?.split('.');
                Some(Version::new(
                    parts.next()?.parse().ok()?,
                    parts.next()?.parse().ok()?,
                    parts.next()?.parse().ok()?,
                ))
            })
            .max()
            .map(|v| v.to_string());
    }
    let (bin, arg) = probe_command(name)?;
    // Remotion's CLI can load a project config. Read installed package metadata only.
    if name == "remotion" {
        return std::env::split_paths(&std::env::var_os("PATH")?)
            .filter(|d| d.is_absolute())
            .find_map(|dir| {
                let cli = dir.join(bin).canonicalize().ok()?;
                let file = cli
                    .ancestors()
                    .take(4)
                    .map(|d| d.join("package.json"))
                    .find(|p| p.is_file())?;
                let data: Value = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
                if data["name"] != "@remotion/cli" {
                    return None;
                }
                Some(Version::parse(data["version"].as_str()?).ok()?.to_string())
            });
    }
    let mut child = Command::new(bin)
        .arg(arg)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if start.elapsed() < Duration::from_secs(2) => {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut out = String::new();
    child.stdout?.take(4096).read_to_string(&mut out).ok()?;
    let re = regex::Regex::new(r"v?(\d+)\.(\d+)(?:\.(\d+))?").ok()?;
    let caps = re.captures(&out)?;
    Some(format!(
        "{}.{}.{}",
        &caps[1],
        &caps[2],
        caps.get(3).map_or("0", |v| v.as_str())
    ))
}

pub fn inspect_dependencies(
    dir: &Path,
    owner: &str,
    deps: &[PluginDependency],
    plugins: &[InstalledPlugin],
) -> Result<Vec<DependencyStatus>, PluginError> {
    inspect(dir, owner, deps, plugins, false)
}

fn inspect(
    dir: &Path,
    owner: &str,
    deps: &[PluginDependency],
    plugins: &[InstalledPlugin],
    for_run: bool,
) -> Result<Vec<DependencyStatus>, PluginError> {
    validate(deps)?;
    if deps.is_empty() {
        return Ok(vec![]);
    }
    let secrets = read_plugin_secrets(dir)?;
    let tokens = crate::mcp_oauth::read_oauth_tokens(dir)?;
    let mut rows = Vec::new();
    for d in deps {
        let mut row = DependencyStatus {
            dependency: d.clone(),
            status: "missing".into(),
            installed_version: None,
            roles: vec![],
            boards: vec![],
            clis: vec![],
            on_demand: false,
        };
        if d.kind == System {
            if let Some(v) = system_version(&d.name, for_run) {
                row.status = if d.accepts(&v) { "ready" } else { "version" }.into();
                row.installed_version = Some(v);
            }
        } else {
            let mut found = vec![];
            for name in std::iter::once(&d.name).chain(&d.aliases) {
                row.dependency.name = name.clone();
                found = plugins
                    .iter()
                    .filter(|p| p.name != owner && row.dependency.provided_by(p))
                    .collect();
                if !found.is_empty() {
                    break;
                }
            }
            let active: Vec<_> = found
                .iter()
                .copied()
                .filter(|p| {
                    p.enabled
                        && d.accepts(&p.version)
                        && match d.kind {
                            Skill => p
                                .skills
                                .iter()
                                .any(|s| s.name == row.dependency.name && s.enabled),
                            Mcp => p
                                .mcp
                                .iter()
                                .any(|m| m.name == row.dependency.name && m.enabled),
                            System => false,
                        }
                })
                .collect();
            let matches = if active.is_empty() { found } else { active };
            if let [p] = matches.as_slice() {
                let key = &row.dependency.name;
                row.dependency.provider = Some(p.name.clone());
                row.installed_version = Some(p.version.clone());
                let mut state = "ready";
                if d.kind == Skill {
                    let s = p.skills.iter().find(|s| s.name == *key).unwrap();
                    row.roles = s.roles.clone();
                    row.boards = s.boards.clone();
                    row.clis = s.clis.clone();
                    row.on_demand = s.injection_mode == McpInjectionMode::OnDemand;
                    if !s.enabled {
                        state = "disabled"
                    } else if !resolve_rel_path(&plugin_asset_dir(dir, &p.name), &s.path)
                        .is_ok_and(|f| f.is_file())
                    {
                        state = "missing"
                    }
                } else {
                    let m = p.mcp.iter().find(|m| m.name == *key).unwrap();
                    row.roles = m.roles.clone();
                    row.boards = m.boards.clone();
                    row.on_demand = m.injection_mode == McpInjectionMode::OnDemand;
                    if !m.enabled {
                        state = "disabled"
                    } else if m.headers.values().chain(m.env.values()).any(|k| {
                        secrets
                            .get(&p.name)
                            .and_then(|all| all.get(key))
                            .and_then(|refs| refs.get(k))
                            .is_none_or(|s| s.is_empty())
                    }) || (m.oauth
                        && !tokens.get(&p.name).is_some_and(|t| t.contains_key(key)))
                    {
                        state = "credentials"
                    }
                }
                row.status = if !p.enabled {
                    "disabled"
                } else if !d.accepts(&p.version) {
                    "version"
                } else {
                    state
                }
                .into();
            } else {
                row.dependency = d.clone();
                if !matches.is_empty() {
                    row.status = "ambiguous".into()
                }
            }
        }
        rows.push(row);
    }
    Ok(rows)
}

fn same_service(a: &PluginMcpEntry, b: &PluginMcpEntry) -> bool {
    a.transport == b.transport
        && a.command == b.command
        && a.args == b.args
        && a.url == b.url
        && a.oauth == b.oauth
        && a.headers.keys().eq(b.headers.keys())
        && a.env.keys().eq(b.env.keys())
}

fn providers<'a>(
    plugins: &'a [InstalledPlugin],
    owner: &str,
) -> impl Iterator<Item = (&'a InstalledPlugin, &'a PluginMcpEntry)> {
    plugins
        .iter()
        .filter(move |p| p.enabled && p.name != owner)
        .flat_map(|p| p.mcp.iter().filter(|m| m.enabled).map(move |m| (p, m)))
}

pub fn suggest_reuse(plugin: &mut InstalledPlugin, plugins: &[InstalledPlugin]) {
    for m in &plugin.mcp {
        for (owner, entry) in providers(plugins, &plugin.name) {
            if m.name != entry.name && same_service(m, entry) {
                plugin.notes.push(PluginConflict {
                    kind: "mcp".into(),
                    name: m.name.clone(),
                    against: format!("{}/{}", owner.name, entry.name),
                    action: Some("alias".into()),
                });
            }
        }
    }
}

// Convert bundled collisions only on explicit consent. Never import the consumer's secrets.
pub(super) fn prepare(
    dir: &Path,
    root: &Path,
    parsed: &mut ParsedManifest,
    plugins: &[InstalledPlugin],
    reuse: bool,
) -> Result<(), PluginError> {
    let mut deps = parsed.dependencies.take().unwrap_or_default();
    let old = plugins
        .iter()
        .find(|p| p.name == parsed.name)
        .and_then(|p| p.dependencies.as_deref())
        .unwrap_or_default();
    let mut linked = BTreeSet::new();
    for (kind, name) in parsed
        .mcp
        .iter()
        .map(|m| (Mcp, &m.name))
        .chain(parsed.skills.iter().map(|s| (Skill, &s.name)))
    {
        let previous = old
            .iter()
            .find(|d| d.kind == kind && d.bundled_as.as_ref() == Some(name));
        if !reuse && previous.is_none() {
            continue;
        }
        let mut candidates = Vec::new();
        if kind == Mcp {
            let from = parsed.mcp.iter().find(|m| m.name == *name).unwrap();
            for (owner, to) in providers(plugins, &parsed.name) {
                let compatible = same_service(from, to);
                if name == &to.name && !compatible {
                    return Err(PluginError::BadRequest(format!("Incompatible MCP: {name}")));
                }
                if compatible && (reuse || previous.is_some_and(|d| d.name == to.name)) {
                    candidates.push((&owner.name, &to.name));
                }
            }
        } else {
            for p in plugins
                .iter()
                .filter(|p| p.enabled && p.name != parsed.name)
            {
                if let Some(to) = p.skills.iter().find(|s| s.enabled && s.name == *name) {
                    let from = resolve_rel_path(
                        root,
                        &parsed.skills.iter().find(|s| s.name == *name).unwrap().path,
                    )?;
                    let path = resolve_rel_path(&plugin_asset_dir(dir, &p.name), &to.path)?;
                    if compute_dir_hash(from.parent().unwrap())?
                        != compute_dir_hash(path.parent().unwrap())?
                    {
                        return Err(PluginError::BadRequest(format!(
                            "Incompatible skill: {name}"
                        )));
                    }
                    candidates.push((&p.name, &to.name));
                }
            }
        }
        if candidates.is_empty() && previous.is_none() {
            continue;
        }
        let [(owner, key)] = candidates.as_slice() else {
            return Err(PluginError::BadRequest(format!(
                "No unique provider for {name}"
            )));
        };
        if let Some(prev) = previous
            && prev.provider.as_ref() != Some(*owner)
        {
            return Err(PluginError::BadRequest(format!(
                "Provider changed for {name}"
            )));
        }
        linked.insert((kind, name.clone()));
        deps.push(PluginDependency {
            kind,
            name: (*key).clone(),
            bundled_as: Some(name.clone()),
            provider: Some((*owner).clone()),
            version: previous.and_then(|d| d.version.clone()),
            optional: false,
            aliases: vec![],
        });
    }
    parsed
        .mcp
        .retain(|m| !linked.contains(&(Mcp, m.name.clone())));
    parsed
        .skills
        .retain(|s| !linked.contains(&(Skill, s.name.clone())));
    parsed
        .literal_secrets
        .retain(|key, _| parsed.mcp.iter().any(|m| &m.name == key));
    let rows = inspect_dependencies(dir, &parsed.name, &deps, plugins)?;
    for (dep, row) in deps.iter_mut().zip(rows) {
        if row.status != "ready" && !dep.optional {
            return Err(PluginError::BadRequest(format!(
                "Dependency {}: {}",
                dep.name, row.status
            )));
        }
        if row.status == "ready" {
            *dep = row.dependency;
            dep.aliases.clear();
        }
        if (dep.kind == Skill && parsed.skills.iter().any(|s| s.name == dep.name))
            || (dep.kind == Mcp && parsed.mcp.iter().any(|m| m.name == dep.name))
        {
            return Err(PluginError::BadRequest(format!(
                "Dependency duplicates bundled resource: {}",
                dep.name
            )));
        }
    }
    validate(&deps)?;
    // Walk required edges only. Optional references never own or block anything.
    let mut pending: Vec<_> = required(&deps).collect();
    let mut seen = BTreeSet::new();
    while let Some(name) = pending.pop() {
        if name == parsed.name {
            return Err(PluginError::BadRequest("Circular plugin dependency".into()));
        }
        if seen.insert(name)
            && let Some(p) = plugins.iter().find(|p| p.name == name)
        {
            pending.extend(required(p.dependencies.as_deref().unwrap_or_default()));
        }
    }
    parsed.dependencies = (!deps.is_empty()).then_some(deps);
    Ok(())
}

fn required(deps: &[PluginDependency]) -> impl Iterator<Item = &str> {
    deps.iter()
        .filter(|d| !d.optional)
        .filter_map(|d| d.provider.as_deref())
}

pub(super) fn protect(
    plugins: &[InstalledPlugin],
    name: &str,
    replacement: Option<&InstalledPlugin>,
    resource: Option<(DependencyKind, &str)>,
) -> Result<(), PluginError> {
    for consumer in plugins {
        for dep in consumer.dependencies.iter().flatten().filter(|d| {
            !d.optional
                && d.provider.as_deref() == Some(name)
                && resource.is_none_or(|(kind, key)| d.kind == kind && d.name == key)
        }) {
            if !replacement.is_some_and(|p| dep.provided_by(p) && dep.accepts(&p.version)) {
                return Err(PluginError::ConflictMessage(format!(
                    "{} requires {name}/{}",
                    consumer.name, dep.name
                )));
            }
        }
    }
    Ok(())
}

// Apply after mention selection. Never enable providers or add on-demand selections.
pub fn filter_for_run(
    dir: &Path,
    plugins: &mut [InstalledPlugin],
    cli: &str,
    role: &str,
    board: Option<&str>,
    mcps: &[String],
    skills: &[String],
) {
    if !plugins
        .iter()
        .any(|p| p.enabled && p.dependencies.is_some())
    {
        return;
    }
    let in_scope = |roles: &[String], boards: &[String]| {
        roles.iter().any(|r| r == role)
            && (boards.is_empty() || board.is_some_and(|b| boards.iter().any(|id| id == b)))
    };
    let mut unavailable = BTreeSet::new();
    for p in plugins.iter().filter(|p| p.enabled) {
        let Some(deps) = &p.dependencies else {
            continue;
        };
        let needed: Vec<_> = deps.iter().filter(|d| !d.optional).cloned().collect();
        let Ok(rows) = inspect(dir, &p.name, &needed, plugins, true) else {
            unavailable.insert(p.name.clone());
            continue;
        };
        for row in rows {
            let d = row.dependency;
            let selected = match d.kind {
                Mcp => mcps.contains(&d.name),
                Skill => {
                    skills.contains(&d.name)
                        || plugins.iter().any(|owner| {
                            Some(&owner.name) == d.provider.as_ref()
                                && owner.mcp.iter().any(|m| {
                                    m.enabled
                                        && mcps.contains(&m.name)
                                        && in_scope(&m.roles, &m.boards)
                                })
                        })
                }
                System => true,
            };
            if row.status != "ready"
                || (d.kind != System && !in_scope(&row.roles, &row.boards))
                || (!row.clis.is_empty() && !row.clis.iter().any(|c| c == cli))
                || (role == "crew" && row.on_demand && !selected)
            {
                tracing::debug!(plugin=%p.name,dependency=%d.name,"Skipping plugin for this run");
                unavailable.insert(p.name.clone());
                break;
            }
        }
    }
    loop {
        let count = unavailable.len();
        for p in plugins.iter() {
            if required(p.dependencies.as_deref().unwrap_or_default())
                .any(|name| unavailable.contains(name))
            {
                unavailable.insert(p.name.clone());
            }
        }
        if count == unavailable.len() {
            break;
        }
    }
    for p in plugins {
        if unavailable.contains(&p.name) {
            p.enabled = false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(path: &Path) -> InstallPluginRequest {
        InstallPluginRequest {
            roles: Some(vec!["crew".into(), "captain".into()]),
            source: path.display().to_string(),
            ..Default::default()
        }
    }
    fn provider(dir: &Path) -> InstalledPlugin {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/sample-plugin");
        let mut req = request(&path);
        req.secrets = BTreeMap::from([(
            "fixture-tool".into(),
            BTreeMap::from([("FIXTURE_API_KEY".into(), "only-owner".into())]),
        )]);
        install_plugin(dir, req).unwrap()
    }
    fn consumer(name: &str, deps: Value) -> TempDir {
        let src = TempDir::new().unwrap();
        let skill = src.path().join("skills").join(name);
        fs::create_dir_all(&skill).unwrap();
        fs::write(
            skill.join("SKILL.md"),
            format!("---\nname: {name}\ndescription: testing\n---\nTest"),
        )
        .unwrap();
        fs::write(
            src.path().join("plugin.json"),
            json!({"name":name,"version":"1.0.0","hiveDependencies":deps}).to_string(),
        )
        .unwrap();
        src
    }
    fn shared() -> Value {
        json!([{"kind":"mcp","name":"alias","aliases":["fixture-tool"],"version":"^1"},{"kind":"skill","name":"fixture-skill"}])
    }
    #[test]
    fn shared_across_roles_executors_and_removal_orders() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path();
        let owner = provider(dir);
        assert!(owner.dependencies.is_none());
        let original = fs::read(secrets_path(dir)).unwrap();
        for name in ["first", "second"] {
            let src = consumer(name, shared());
            let req = request(src.path());
            assert!(preview_plugin(req.clone()).unwrap().dependencies.is_some());
            let p = install_plugin(dir, req).unwrap();
            assert!(p.mcp.is_empty());
            assert_eq!(p.dependencies.unwrap()[0].name, "fixture-tool");
        }
        let all = read_plugins(dir).unwrap();
        let secrets = read_plugin_secrets(dir).unwrap();
        let mut count = 0;
        for entry in executor_compatibility() {
            let Some(cli) = entry.cli else { continue };
            count += 1;
            for role in ["captain", "crew"] {
                let mut run = all.clone();
                filter_for_run(dir, &mut run, &cli, role, None, &[], &[]);
                assert!(run.iter().all(|p| p.enabled));
                let (servers, vars) = select_mcp_for_run(
                    dir,
                    vec![],
                    &Default::default(),
                    &run,
                    &secrets,
                    &cli,
                    role,
                    None,
                )
                .unwrap();
                assert_eq!(servers.len(), 1);
                assert_eq!(vars.len(), 1);
                let skills = select_skills_for_run(dir, &run, &cli, role, None);
                assert_eq!(skills.len(), 3);
                assert_eq!(
                    skills.iter().filter(|s| s.name == "fixture-skill").count(),
                    1
                );
            }
        }
        assert_eq!(count, 13);
        assert!(uninstall_plugin(dir, &owner.name).is_err());
        uninstall_plugin(dir, "second").unwrap();
        assert!(uninstall_plugin(dir, &owner.name).is_err());
        assert_eq!(fs::read(secrets_path(dir)).unwrap(), original);
        uninstall_plugin(dir, "first").unwrap();
        assert_eq!(read_plugins(dir).unwrap(), vec![owner.clone()]);
        assert_eq!(fs::read(secrets_path(dir)).unwrap(), original);
        uninstall_plugin(dir, &owner.name).unwrap();
        assert!(read_plugin_secrets(dir).unwrap().is_empty());
        assert!(!plugin_asset_dir(dir, &owner.name).exists());
    }

    #[test]
    fn mandatory_optional_scope_and_on_demand() {
        let tmp = TempDir::new().unwrap();
        let dir = tmp.path();
        let need = consumer("required", shared());
        assert!(install_plugin(dir, request(need.path())).is_err());
        assert!(!plugin_asset_dir(dir, "required").exists());
        let opt = consumer(
            "optional",
            json!([{"kind":"skill","name":"fixture-skill","optional":true}]),
        );
        provider(dir);
        install_plugin(dir, request(opt.path())).unwrap();
        install_plugin(dir, request(need.path())).unwrap();
        let mut all = read_plugins(dir).unwrap();
        all[0].skills[0].boards = vec!["scope".into()];
        all[0].skills[0].clis = vec!["codex".into()];
        all[0].mcp[0].roles = vec!["crew".into()];
        all[0].mcp[0].injection_mode = McpInjectionMode::OnDemand;
        for (cli, role, board, select, ok) in [
            ("codex", "crew", "scope", true, true),
            ("codex", "crew", "scope", false, false),
            ("codex", "captain", "scope", true, false),
            ("codex", "crew", "other", true, false),
            ("gemini", "crew", "scope", true, false),
        ] {
            let mut run = all.clone();
            let selected = if select {
                vec!["fixture-tool".to_string()]
            } else {
                vec![]
            };
            filter_for_run(dir, &mut run, cli, role, Some(board), &selected, &[]);
            assert_eq!(run[2].enabled, ok);
            assert!(run[1].enabled);
        }
        uninstall_plugin(dir, "required").unwrap();
        uninstall_plugin(dir, "sample-plugin").unwrap();
        assert_eq!(read_plugins(dir).unwrap()[0].name, "optional");
    }

    #[test]
    fn compatible_bundles_reuse_only_with_consent() {
        let tmp = TempDir::new().unwrap();
        let dir = tmp.path();
        let owner = provider(dir);
        let copy = TempDir::new().unwrap();
        copy_dir_filtered(Path::new(&owner.source), copy.path()).unwrap();
        let path = copy.path().join(".claude-plugin/plugin.json");
        fs::write(
            &path,
            fs::read_to_string(&path)
                .unwrap()
                .replace("sample-plugin", "bundle"),
        )
        .unwrap();
        let mut req = request(copy.path());
        assert!(matches!(
            install_plugin(dir, req.clone()),
            Err(PluginError::Conflict(_))
        ));
        req.conflict_policy = ConflictPolicy::Reuse;
        let installed = install_plugin(dir, req.clone()).unwrap();
        assert!(installed.mcp.is_empty() && installed.skills.is_empty());
        assert_eq!(installed.dependencies.unwrap().len(), 2);
        uninstall_plugin(dir, "bundle").unwrap();
        let path = copy.path().join(".mcp.json");
        fs::write(
            &path,
            fs::read_to_string(&path).unwrap().replace("node", "other"),
        )
        .unwrap();
        assert!(install_plugin(dir, req).is_err());
        assert_eq!(read_plugins(dir).unwrap(), vec![owner]);
    }

    #[test]
    fn invalid_version_missing_secret_and_disabled_provider() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path();
        let owner = provider(dir);
        let mut plugins = vec![owner];
        let deps = serde_json::from_value::<Vec<PluginDependency>>(
            json!([{"kind":"mcp","name":"fixture-tool","version":">=2.0.0"}]),
        )
        .unwrap();
        assert_eq!(
            inspect_dependencies(dir, "test", &deps, &plugins).unwrap()[0].status,
            "version"
        );
        let deps = serde_json::from_value::<Vec<PluginDependency>>(shared()).unwrap();
        plugins[0].enabled = false;
        assert_eq!(
            inspect_dependencies(dir, "test", &deps, &plugins).unwrap()[0].status,
            "disabled"
        );
        plugins[0].enabled = true;
        fs::remove_file(secrets_path(dir)).unwrap();
        assert_eq!(
            inspect_dependencies(dir, "test", &deps, &plugins).unwrap()[0].status,
            "credentials"
        );
        let bad = consumer("bad", json!([{"kind":"system","name":"sh"}]));
        assert!(preview_plugin(request(bad.path())).is_err());
        assert!(probe("sh").is_none());
    }
    #[test]
    fn reuse_alias_survives_upgrade_and_provider_breakage_rolls_back() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path();
        let owner = provider(dir);
        let copy = TempDir::new().unwrap();
        copy_dir_filtered(Path::new(&owner.source), copy.path()).unwrap();
        let manifest = copy.path().join(".claude-plugin/plugin.json");
        let config = copy.path().join(".mcp.json");
        let original = fs::read_to_string(&manifest).unwrap();
        fs::write(&manifest, original.replace("sample-plugin", "bundle")).unwrap();
        fs::write(
            &config,
            fs::read_to_string(&config)
                .unwrap()
                .replace("fixture-tool", "local-alias"),
        )
        .unwrap();
        let mut req = request(copy.path());
        let mut preview = preview_plugin(req.clone()).unwrap();
        suggest_reuse(&mut preview, &read_plugins(dir).unwrap());
        assert_eq!(preview.notes[0].against, "sample-plugin/fixture-tool");
        req.conflict_policy = ConflictPolicy::Reuse;
        req.secrets = BTreeMap::from([(
            "local-alias".into(),
            BTreeMap::from([("FIXTURE_API_KEY".into(), "ignored".into())]),
        )]);
        let installed = install_plugin(dir, req).unwrap();
        assert_eq!(read_plugin_secrets(dir).unwrap().len(), 1);
        let updated = upgrade_plugin(dir, "bundle", Default::default()).unwrap();
        assert_eq!(updated.dependencies, installed.dependencies);
        assert!(updated.mcp.is_empty() && updated.skills.is_empty());
        fs::write(&manifest, original).unwrap();
        let before = read_plugins(dir).unwrap();
        assert!(
            upgrade_plugin(
                dir,
                &owner.name,
                UpgradePluginRequest {
                    source: Some(copy.path().display().to_string()),
                    ..Default::default()
                }
            )
            .is_err()
        );
        assert_eq!(before, read_plugins(dir).unwrap());
        assert_eq!(
            compute_dir_hash(&plugin_asset_dir(dir, &owner.name)).unwrap(),
            owner.asset_hash
        );
    }

    #[test]
    fn version_check_uses_fixed_system_commands() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path();
        let deps: Vec<PluginDependency> =
            serde_json::from_value(json!([{"kind":"system","name":"git","version":">=1.0.0"}]))
                .unwrap();
        let rows = inspect_dependencies(dir, "demo", &deps, &[]).unwrap();
        assert_eq!(rows[0].status, "ready");
        assert!(rows[0].installed_version.is_some());
        let mut deps = deps;
        deps[0].version = Some(">=9999".into());
        assert_eq!(
            inspect_dependencies(dir, "demo", &deps, &[]).unwrap()[0].status,
            "version"
        );
    }
    #[test]
    #[ignore = "requires HIVEDECK_PLUGINS_DIR, Node 22+, ffmpeg and ffprobe"]
    fn real_video_and_tts_share_optional_provider_in_both_orders() {
        let root = PathBuf::from(std::env::var_os("HIVEDECK_PLUGINS_DIR").unwrap());
        let tts = "text-to-speech";
        let video = "video-production";
        for (first, last) in [(tts, video), (video, tts)] {
            let tmp = TempDir::new().unwrap();
            let dir = tmp.path();
            let mcp:InstallPluginRequest=serde_json::from_value(json!({
                "source":"uvx",
                "single_mcp":{"name":"elevenlabs","transport":"stdio","command":"uvx","args":["elevenlabs-mcp"],"env":{"ELEVENLABS_API_KEY":"SECRET_0"},"roles":["captain","crew"]},
                "secrets":{"elevenlabs":{"SECRET_0":"offline-placeholder"}}
            })).unwrap();
            install_plugin(dir, mcp.clone()).unwrap();
            let before = fs::read(secrets_path(dir)).unwrap();
            for name in [first, last] {
                let mut req = request(&root.join(name));
                req.roles = Some(vec!["crew".into()]);
                let preview = preview_plugin(req.clone()).unwrap();
                assert_eq!(preview.skills.len(), if name == tts { 1 } else { 7 });
                let installed = install_plugin(dir, req).unwrap();
                assert!(installed.skills.iter().all(|s| s.roles == ["crew"]));
            }
            let inspect = |owner: &str, resource: &str| {
                let all = read_plugins(dir).unwrap();
                let plugin = all.iter().find(|p| p.name == owner).unwrap();
                inspect_dependencies(dir, owner, plugin.dependencies.as_ref().unwrap(), &all)
                    .unwrap()
                    .into_iter()
                    .find(|r| r.dependency.name == resource)
                    .unwrap()
                    .status
            };
            assert_eq!(inspect(video, tts), "ready");
            for name in [first, last] {
                assert_eq!(inspect(name, "elevenlabs"), "ready");
            }
            assert_eq!(read_plugins(dir).unwrap().len(), 3);
            uninstall_plugin(dir, first).unwrap();
            if first == tts {
                assert_eq!(inspect(video, tts), "missing");
            }
            assert_eq!(inspect(last, "elevenlabs"), "ready");
            assert_eq!(fs::read(secrets_path(dir)).unwrap(), before);
            uninstall_plugin(dir, "elevenlabs").unwrap();
            assert_eq!(inspect(last, "elevenlabs"), "missing");
            install_plugin(dir, mcp).unwrap();
            assert_eq!(inspect(last, "elevenlabs"), "ready");
            uninstall_plugin(dir, last).unwrap();
            assert_eq!(read_plugins(dir).unwrap().len(), 1);
            uninstall_plugin(dir, "elevenlabs").unwrap();
            assert!(read_plugins(dir).unwrap().is_empty());
        }
    }
}
