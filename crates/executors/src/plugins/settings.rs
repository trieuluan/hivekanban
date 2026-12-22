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
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub help_by_value: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub children: BTreeMap<String, FieldUi>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hide_when: Option<BTreeMap<String, Vec<String>>>,
    pub group: Option<String>,
    pub model_path: bool,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fields: Option<Vec<Field>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub option_field: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bind_keys: Vec<String>,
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
    validate_fields(&schema.fields, schema.handler.is_some(), false)?;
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

fn validate_fields(fields: &[Field], handler: bool, nested: bool) -> Result<(), PluginError> {
    let mut seen = BTreeSet::new();
    for f in fields {
        if f.kind == "profiles" {
            let children = f.fields.as_ref().ok_or_else(invalid)?;
            if nested
                || children.len() > 24
                || !children.iter().any(|c| c.key == "name" && c.kind == "text")
                || children
                    .iter()
                    .any(|c| c.key == "id" || c.dynamic || c.depends_on.is_some())
            {
                return Err(invalid());
            }
            if f.option_field.as_ref().is_some_and(|k| {
                !handler || !children.iter().any(|c| &c.key == k && c.kind == "text")
            }) || f.bind_keys.iter().any(|k| {
                !children
                    .iter()
                    .any(|c| &c.key == k && matches!(c.kind.as_str(), "select" | "text"))
            }) {
                return Err(invalid());
            }
            validate_fields(children, handler, true)?;
        } else if f.fields.is_some() || f.option_field.is_some() || !f.bind_keys.is_empty() {
            return Err(invalid());
        }
        if !valid_name(&f.key)
            || matches!(f.key.as_str(), "__proto__" | "constructor" | "prototype")
            || !seen.insert(&f.key)
            || f.label.trim().is_empty()
            || (f.dynamic
                && (!matches!(f.kind.as_str(), "profiles" | "text")
                    || !handler
                    || matches!(f.key.as_str(), "save" | "preview")))
            || f.depends_on.as_ref().is_some_and(|key| {
                f.kind != "text"
                    || !f.dynamic
                    || !fields.iter().any(|p| p.kind == "select" && &p.key == key)
            })
            || (f.kind != "select" && f.options.is_some())
            || (if matches!(f.kind.as_str(), "profiles" | "secret") {
                f.default.is_some()
            } else {
                !f.default.as_ref().is_some_and(|v| f.accepts(v))
            })
            || f.when.iter().flatten().any(|(k, v)| {
                !fields
                    .iter()
                    .any(|p| p.key == *k && p.kind == "select" && p.accepts(&json!(v)))
            })
        {
            return Err(invalid());
        }
    }
    Ok(())
}

// The first entry is active. Rebuild secrets only for surviving IDs and
// never carry credentials across an endpoint or protocol change.
fn profiles(
    f: &Field,
    old: &Map<String, Value>,
    patch: Option<&Value>,
    values: &mut Map<String, Value>,
) -> Result<(), PluginError> {
    let children = f.fields.as_ref().ok_or_else(invalid)?;
    let previous = old.get(&f.key).and_then(Value::as_array);
    let mut entries = match patch {
        Some(v) => v.as_array().ok_or_else(invalid)?.clone(),
        None => previous.cloned().unwrap_or_default(),
    };
    if entries.len() > 32 {
        return Err(invalid());
    }
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    for item in &mut entries {
        let id = item["id"]
            .as_str()
            .filter(|s| s.len() <= 64 && valid_name(s))
            .ok_or_else(invalid)?
            .to_owned();
        let name = item["name"].as_str().ok_or_else(invalid)?.trim().to_owned();
        if name.is_empty() || !names.insert(name.to_lowercase()) || !ids.insert(id.clone()) {
            return Err(invalid());
        }
        item["name"] = json!(name);
        let prior = previous.and_then(|a| a.iter().find(|e| e["id"] == id));
        let obj = item.as_object_mut().ok_or_else(invalid)?;
        if obj
            .keys()
            .any(|k| k != "id" && !children.iter().any(|c| &c.key == k))
        {
            return Err(invalid());
        }
        for c in children {
            if c.kind == "secret" {
                let key = format!("secret:{}:{id}:{}", f.key, c.key);
                let unchanged =
                    prior.is_some_and(|prev| f.bind_keys.iter().all(|k| prev.get(k) == obj.get(k)));
                let secret = obj.remove(&c.key).or_else(|| {
                    if unchanged {
                        old.get(&key).cloned()
                    } else {
                        None
                    }
                });
                if let Some(v) = secret.filter(|v| !v.is_null() && v != "") {
                    if !c.accepts(&v) {
                        return Err(invalid());
                    }
                    values.insert(key, v);
                }
            } else {
                let v = obj
                    .entry(c.key.clone())
                    .or_insert_with(|| c.default.clone().unwrap_or_default());
                if !c.accepts(v) {
                    return Err(invalid());
                }
            }
        }
    }
    values.insert(f.key.clone(), Value::Array(entries));
    Ok(())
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
        if f.kind == "profiles" {
            profiles(f, &old, patch.get(&f.key), &mut values)?;
            continue;
        }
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
        if f.kind == "profiles" {
            continue;
        }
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
    if !(schema.fields.iter().any(|f| {
        (f.dynamic && f.key == action)
            || f.option_field
                .as_ref()
                .is_some_and(|k| action == format!("{}.{k}", f.key))
    }) || (action == "preview"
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
    fn profiles_keep_only_bound_credentials() {
        let manifest = json!({"hiveSettings":{"fields":[{"kind":"profiles","label":"Connections","key":"list","bind_keys":["url"],"fields":[{"key":"name","kind":"text","label":"Name","default":""},{"key":"url","kind":"text","label":"URL","default":""},{"key":"token","kind":"secret","label":"Token"}]}]}});
        let field = &parse(Path::new("."), &manifest).unwrap().unwrap().fields[0];
        let merge = |old: &Map<String, Value>, items: Value| {
            let mut out = Map::new();
            profiles(field, old, Some(&items), &mut out).map(|_| out)
        };
        let a=merge(&Map::new(),json!([{"id":"a","name":"A","url":"one","token":"private"},{"id":"b","name":"B","token":"other"}])).unwrap();
        assert!(!a["list"].to_string().contains("private"));
        let b = merge(&a, json!([{"id":"a","name":"Renamed","url":"one"}])).unwrap();
        assert_eq!(b["secret:list:a:token"], "private");
        assert!(!b.contains_key("secret:list:b:token"));
        for items in [
            json!([{"id":"a","name":"A","url":"two"}]),
            json!([{"id":"a","name":"A","url":"one","token":null}]),
        ] {
            assert_eq!(merge(&a, items).unwrap().len(), 1);
        }
        for items in [
            json!([{"id":"a","name":"A","extra":true}]),
            json!([{"id":"a","name":"A"},{"id":"a","name":"B"}]),
            json!([{"id":"a","name":"A"},{"id":"b","name":"a"}]),
        ] {
            assert!(merge(&a, items).is_err());
        }
    }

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
