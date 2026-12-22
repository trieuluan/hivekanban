//! Opt-in plugin settings. Keep credentials outside plugin assets and API responses.
use super::*;
use serde_json::Map;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsSchema {
    pub fields: Vec<Field>,
    pub handler: Option<String>,
    pub preview: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub ui: Option<SettingsUi>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct SettingsUi {
    pub fields: BTreeMap<String, FieldUi>,
    pub preview_label: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct FieldUi {
    pub group: Option<String>,
    pub wide: bool,
    pub step: Option<f64>,
    pub unit: Option<String>,
    pub help: Option<String>,
    pub multiline: bool,
    pub action_label: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub key: String,
    pub label: String,
    pub kind: String,
    pub default: Option<Value>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub options: Option<Vec<String>>,
    pub when: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub dynamic: bool,
    pub depends_on: Option<String>,
}

fn invalid() -> PluginError {
    PluginError::BadRequest("Invalid plugin settings schema or value".into())
}

impl Field {
    fn accepts(&self, value: &Value) -> bool {
        match self.kind.as_str() {
            "number" => value.as_f64().is_some_and(|n| {
                n.is_finite() && self.min.is_none_or(|a| n >= a) && self.max.is_none_or(|a| n <= a)
            }),
            "boolean" => value.is_boolean(),
            "select" => value.as_str().is_some_and(|s| {
                self.options
                    .as_ref()
                    .is_some_and(|items| items.iter().any(|v| v == s))
            }),
            "secret" | "text" => value
                .as_str()
                .is_some_and(|s| s.len() <= 4096 && !s.contains('\0')),
            _ => false,
        }
    }
}

pub(super) fn parse(root: &Path, manifest: &Value) -> Result<Option<SettingsSchema>, PluginError> {
    let Some(raw) = manifest.get("hiveSettings") else {
        return Ok(None);
    };
    let mut schema: SettingsSchema = serde_json::from_value(raw.clone()).map_err(|_| invalid())?;
    if schema.fields.is_empty() || schema.fields.len() > 64 {
        return Err(invalid());
    }
    if let Some(script) = &schema.handler {
        let file = resolve_rel_path(root, script)?;
        if !script.ends_with(".mjs")
            || !file.is_file()
            || !file.canonicalize()?.starts_with(root.canonicalize()?)
        {
            return Err(invalid());
        }
    }
    let mut seen = BTreeSet::new();
    for f in &schema.fields {
        if !valid_name(&f.key)
            || matches!(f.key.as_str(), "__proto__" | "constructor" | "prototype")
            || !seen.insert(&f.key)
            || f.label.trim().is_empty()
            || (f.dynamic
                && (f.kind != "text"
                    || schema.handler.is_none()
                    || matches!(f.key.as_str(), "save" | "preview")))
            || f.depends_on.as_ref().is_some_and(|key| {
                !f.dynamic
                    || !schema
                        .fields
                        .iter()
                        .any(|p| p.kind == "select" && &p.key == key)
            })
            || (f.kind != "select" && f.options.is_some())
            || (if f.kind == "secret" {
                f.default.is_some()
            } else {
                !f.default.as_ref().is_some_and(|v| f.accepts(v))
            })
            || f.when.iter().flatten().any(|(k, v)| {
                !schema
                    .fields
                    .iter()
                    .any(|p| p.key == *k && p.kind == "select" && p.accepts(&json!(v)))
            })
        {
            return Err(invalid());
        }
    }
    if schema.preview.is_some() && schema.handler.is_none() {
        return Err(invalid());
    }
    // Presentation is optional and never changes validation or handler permissions.
    // Keep it outside the strict hiveSettings contract for older hosts.
    schema.ui = manifest.get("hiveSettingsUi")
        .and_then(|raw| serde_json::from_value::<SettingsUi>(raw.clone()).ok())
        .map(|mut ui| {
            ui.fields.retain(|key, hint| {
                let Some(field) = schema.fields.iter().find(|f| &f.key == key) else {return false};
                hint.step = hint.step.filter(|step| *step > 0. && field.kind == "number"
                    && matches!((field.min,field.max), (Some(a), Some(b)) if a < b && *step <= b-a));
                true
            });
            ui
        });
    Ok(Some(schema))
}

fn path(dir: &Path, name: &str) -> PathBuf {
    dir.join("plugin_settings").join(format!("{name}.json"))
}

pub(super) fn remove(dir: &Path, name: &str) -> Result<(), PluginError> {
    match fs::remove_file(path(dir, name)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

fn schema_for(dir: &Path, name: &str) -> Result<Option<SettingsSchema>, PluginError> {
    let root = plugin_asset_dir(dir, name);
    for file in [".claude-plugin/plugin.json", "plugin.json"] {
        let file = root.join(file);
        if file.is_file() {
            return parse(&root, &read_json_or_default::<Value>(&file)?);
        }
    }
    Ok(None)
}

pub(super) fn bind(dir: &Path, name: &str, dst: &Path) -> Result<(), PluginError> {
    if valid_name(name) && schema_for(dir, name)?.is_some() {
        fs::write(
            dst.join(".hive-settings-path"),
            path(dir, name).to_string_lossy().as_bytes(),
        )?;
    }
    Ok(())
}

pub struct Handler {
    pub script: PathBuf,
    pub input: Value,
}

type LoadedSettings = (SettingsSchema, Map<String, Value>);

fn load(
    dir: &Path,
    name: &str,
    patch: Map<String, Value>,
    action: bool,
) -> Result<Option<LoadedSettings>, PluginError> {
    if !valid_name(name) {
        return Err(invalid());
    }
    let plugin = read_plugins(dir)?
        .into_iter()
        .find(|p| p.name == name)
        .ok_or_else(|| PluginError::NotFound("Unknown plugin".into()))?;
    if action && !plugin.enabled {
        return Err(invalid());
    }
    let Some(schema) = schema_for(dir, name)? else {
        return Ok(None);
    };
    let old: Map<String, Value> = read_json_or_default(&path(dir, name))?;
    let mut values = Map::new();
    for f in &schema.fields {
        // Namespaced storage prevents a schema upgrade from exposing a former secret.
        let key = if f.kind == "secret" {
            format!("secret:{}", f.key)
        } else {
            f.key.clone()
        };
        if let Some(value) = old
            .get(&key)
            .filter(|v| f.accepts(v))
            .or(f.default.as_ref())
        {
            values.insert(key, value.clone());
        }
    }
    for f in &schema.fields {
        if let Some(parent) = &f.depends_on
            && patch.contains_key(parent)
            && patch.get(parent) != values.get(parent)
            && !patch.contains_key(&f.key)
        {
            values.insert(f.key.clone(), f.default.clone().ok_or_else(invalid)?);
        }
    }
    for (k, v) in patch {
        let f = schema
            .fields
            .iter()
            .find(|f| f.key == k)
            .ok_or_else(invalid)?;
        if f.kind == "secret" && (v.is_null() || v == "") {
            values.remove(&format!("secret:{k}"));
            continue;
        }
        if !f.accepts(&v) {
            return Err(invalid());
        }
        values.insert(
            if f.kind == "secret" {
                format!("secret:{k}")
            } else {
                k
            },
            v,
        );
    }
    Ok(Some((schema, values)))
}

pub fn view(
    dir: &Path,
    name: &str,
    patch: Option<Map<String, Value>>,
) -> Result<Value, PluginError> {
    let _guard = WRITE_LOCK.lock().map_err(|_| invalid())?;
    let save = patch.is_some();
    let Some((schema, mut values)) = load(dir, name, patch.unwrap_or_default(), false)? else {
        return if save {
            Err(invalid())
        } else {
            Ok(Value::Null)
        };
    };
    if save {
        write_atomic(&path(dir, name), &values, true)?
    }
    let mut configured = Vec::new();
    values.retain(|k, _| {
        if let Some(key) = k.strip_prefix("secret:") {
            configured.push(key.to_owned());
            false
        } else {
            true
        }
    });
    Ok(json!({"schema":schema,"values":values,"configured":configured}))
}

pub fn handler(
    dir: &Path,
    name: &str,
    action: &str,
    patch: Map<String, Value>,
    text: &str,
) -> Result<Handler, PluginError> {
    let (schema, values) = load(dir, name, patch, true)?.ok_or_else(invalid)?;
    if !(schema.fields.iter().any(|f| f.dynamic && f.key == action)
        || (action == "preview"
            && schema.preview.is_some()
            && !text.trim().is_empty()
            && text.chars().count() <= 300))
    {
        return Err(invalid());
    }
    let root = plugin_asset_dir(dir, name);
    Ok(Handler {
        script: resolve_rel_path(&root, &schema.handler.ok_or_else(invalid)?)?,
        input: json!({"action":action,"values":values,"text":text}),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presentation_hints_are_optional_and_cannot_add_fields() {
        let mut manifest = json!({"hiveSettings":{"fields":[{"key":"x","label":"X","kind":"number","min":0,"max":2,"default":1}]}});
        let read = |m: &Value| parse(Path::new("."), m).unwrap().unwrap();
        assert!(read(&manifest).ui.is_none());
        manifest["hiveSettingsUi"] = json!({"fields":{"x":{"step":0.25},"fake":{"wide":true}}});
        let ui = read(&manifest).ui.unwrap();
        assert_eq!(ui.fields.len(), 1);
        assert_eq!(ui.fields["x"].step, Some(0.25));
        manifest["hiveSettingsUi"]["fields"]["x"]["step"] = json!(-1);
        assert!(read(&manifest).ui.unwrap().fields["x"].step.is_none());
        manifest["hiveSettingsUi"] = json!("bad");
        assert!(read(&manifest).ui.is_none());
    }

    #[test]
    fn settings_follow_selected_skills_without_copying_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let src = tempfile::tempdir().unwrap();
        let skill = src.path().join("skills/test");
        fs::create_dir_all(&skill).unwrap();
        fs::write(
            skill.join("SKILL.md"),
            "---\nname: test\ndescription: Test skill\n---\nBody",
        )
        .unwrap();
        let manifest = json!({"name":"demo","version":"1.0.0","skills":[{"path":"skills/test","roles":["crew","captain"]}],"hiveSettings":{"fields":[{"kind":"secret","key":"token","label":"Key"}]}});
        fs::write(src.path().join("plugin.json"), manifest.to_string()).unwrap();
        let req = serde_json::from_value(json!({"source":src.path()})).unwrap();
        let plugin = install_plugin(dir.path(), req).unwrap();
        view(
            dir.path(),
            "demo",
            Some(Map::from_iter([("token".into(), json!("test-key"))])),
        )
        .unwrap();
        for cli in executor_compatibility().into_iter().filter_map(|c| c.cli) {
            for role in ["crew", "captain"] {
                let skills = select_skills_for_run(
                    dir.path(),
                    std::slice::from_ref(&plugin),
                    &cli,
                    role,
                    None,
                );
                assert_eq!(skills.len(), 1);
                let run = format!("{cli}-{role}");
                materialize_run_skills(dir.path(), &run, &cli, &skills).unwrap();
                let prefix = match cli.as_str() {
                    "claude_code" => "claude/.claude/skills",
                    "opencode" => "opencode",
                    "cursor_agent" => "cursor_plugin/skills",
                    _ => "skills",
                };
                let pointer = dir
                    .path()
                    .join("run_skills")
                    .join(&run)
                    .join(prefix)
                    .join("test/.hive-settings-path");
                assert_eq!(
                    fs::read_to_string(pointer).unwrap(),
                    path(dir.path(), "demo").to_string_lossy()
                );
                cleanup_run_skills(dir.path(), &run);
            }
        }
    }
}
