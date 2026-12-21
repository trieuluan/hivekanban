//! Local price references only. No request or account data is sent to the router.
use super::*;
use crate::services::nine_router;
use serde_json::json;
use std::{path::PathBuf, sync::RwLock};

#[derive(Default)]
struct Prices {
    custom: Value,
    router: Value,
}
fn custom_file() -> PathBuf {
    utils::path::get_hivekanban_home_dir().join("meter-prices.json")
}
fn read(path: PathBuf) -> std::io::Result<Value> {
    match std::fs::read(path) {
        Ok(data) => Ok(serde_json::from_slice(&data)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e),
    }
}
fn router_prices() -> std::io::Result<Value> {
    let mut doc = read(nine_router::api::data_dir().join("model-catalog.json"))?;
    Ok(doc.get_mut("prices").map(Value::take).unwrap_or_default())
}
static PRICES: LazyLock<RwLock<Prices>> = LazyLock::new(|| {
    RwLock::new(Prices {
        custom: read(custom_file()).unwrap_or_default(),
        router: router_prices().unwrap_or_default(),
    })
});

// Only verified model families. In particular, never strip arbitrary effort
// suffixes, or treat a dynamic combo as a single vendor model.
fn reference(provider: &str, name: &str) -> Option<String> {
    if provider.is_empty()
        && let Some((p, m)) = name.split_once('/')
        && p.starts_with("xiaomi-token-plan-")
        && m == "mimo-v2.6-pro"
    {
        return Some(format!("xiaomi:{m}"));
    }
    match name {
        "gemini-4-carbon-medium" | "gemini-4-hydrogen-medium"
            if matches!(provider, "" | "google" | "antigravity") =>
        {
            Some(format!("google:{}", name.trim_end_matches("-medium")))
        }
        "mimo-v2.6-pro" if provider.starts_with("xiaomi-token-plan-") || provider.is_empty() => {
            Some(format!("xiaomi:{name}"))
        }
        _ if provider == "codex" && name.starts_with("gpt-") => Some(format!("openai:{name}")),
        _ if !matches!(provider, "" | "firstParty") => Some(format!("{provider}:{name}")),
        _ if name.starts_with("gpt-") => Some(format!("openai:{name}")),
        _ if name.starts_with("claude-") => Some(format!("anthropic:{name}")),
        _ if name.starts_with("gemini-") && name != "gemini-pro-orchestrator" => {
            Some(format!("google:{name}"))
        }
        _ if name.starts_with("grok-") => Some(format!("xai:{name}")),
        _ => name.split_once('/').map(|(p, m)| format!("{p}:{m}")),
    }
}

fn valid(p: &Value) -> bool {
    rate(&p["input"]).is_some() && rate(&p["output"]).is_some()
}
impl Prices {
    fn lookup(&self, provider: &str, name: &str) -> Option<(Value, &'static str)> {
        let direct = &self.custom["providers"][provider][name];
        let rule = &self.custom["models"][name];
        for v in [direct, rule] {
            if valid(v) {
                return Some((v.clone(), "override"));
            }
        }
        let target = rule["alias"].as_str().unwrap_or(name);
        if name != target && valid(&self.custom["models"][target]) {
            return Some((self.custom["models"][target].clone(), "override"));
        }
        let provider = if target != name { "" } else { provider };
        if let Some(key) = reference(provider, target) {
            let p = &self.router[&key];
            if valid(p) && (p["input"].as_f64()? > 0. || p["output"].as_f64()? > 0.) {
                return Some((p.clone(), "synced"));
            }
        }
        for v in [
            &CATALOG["providers"][provider][target],
            &CATALOG["models"][target],
        ] {
            if valid(v) {
                return Some((v.clone(), "catalog"));
            }
        }
        None
    }
}
pub(super) fn lookup(provider: &str, name: &str) -> Option<(Value, &'static str)> {
    PRICES.read().ok()?.lookup(provider, name)
}
pub(super) fn billing(provider: &str, name: &str) -> Option<String> {
    let p = PRICES.read().ok()?;
    p.custom["providers"][provider][name]["billing"]
        .as_str()
        .or_else(|| p.custom["models"][name]["billing"].as_str())
        .map(str::to_owned)
}
pub fn refresh() -> std::io::Result<()> {
    let router = router_prices()?;
    let mut prices = PRICES.write().unwrap_or_else(|e| e.into_inner());
    prices.custom = read(custom_file())?;
    prices.router = router;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    model: String,
    rule: Option<Value>,
}
fn valid_name(s: &str) -> bool {
    !s.trim().is_empty() && s.trim() == s && s.len() <= 256 && !s.contains(char::is_control)
}
pub fn edit(change: Edit) -> std::io::Result<()> {
    let invalid = || std::io::Error::other("invalid model price");
    let name = change.model;
    if !valid_name(&name) {
        return Err(invalid());
    }
    let mut prices = PRICES.write().unwrap_or_else(|e| e.into_inner());
    let path = custom_file();
    let mut custom = read(path.clone())?;
    if !custom.is_object() {
        return Err(invalid());
    }
    if custom.get("models").is_none() {
        custom["models"] = json!({})
    }
    let models = custom["models"].as_object_mut().ok_or_else(invalid)?;
    if let Some(rule) = change.rule {
        let obj = rule.as_object().ok_or_else(invalid)?;
        for (k, v) in obj {
            let ok = match k.as_str() {
                "billing" => matches!(
                    v.as_str(),
                    Some("api" | "subscription" | "credits" | "local")
                ),
                "input" | "output" | "cached" | "cache_creation" | "reasoning"
                | "cache_creation_1h" => rate(v).is_some_and(|n| n <= 1e9),
                "alias" => v.as_str().is_some_and(|s| {
                    valid_name(s)
                        && s != name
                        && prices.custom["models"][s]["alias"].is_null()
                        && prices.lookup("", s).is_some()
                }),
                _ => false,
            };
            if !ok {
                return Err(invalid());
            }
        }
        if (obj.contains_key("alias")
            && obj
                .keys()
                .any(|k| !matches!(k.as_str(), "alias" | "billing")))
            || matches!(name.as_str(), "planner" | "coder" | "default")
            || (valid(&rule) == obj.contains_key("alias"))
        {
            return Err(invalid());
        }
        models.insert(name, rule);
    } else {
        models.remove(&name);
    }
    let dir = path.parent().ok_or_else(invalid)?;
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(tmp.as_file_mut(), &custom)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    prices.custom = custom;
    Ok(())
}

pub async fn status(pool: &SqlitePool) -> sqlx::Result<Value> {
    let missing=sqlx::query_as::<_,(Option<String>,Option<String>,i64)>("SELECT s.executor,CASE WHEN a.execution IS NULL THEN r.model ELSE a.model END,count(DISTINCT e.id) FROM remediation_usage r JOIN execution_processes e ON e.id=r.execution JOIN sessions s ON s.id=e.session_id LEFT JOIN usage_events a ON a.execution=r.execution AND a.source=r.source WHERE r.cost IS NULL AND a.estimate IS NULL AND NOT e.dropped GROUP BY 1,2 ORDER BY 3 DESC").fetch_all(pool).await?;
    let prices = PRICES.read().unwrap_or_else(|e| e.into_inner());
    Ok(
        json!({"missing":missing,"models":prices.custom["models"],"synced":prices.router.as_object().map_or(0,|m|m.len())}),
    )
}
pub(super) fn initialize() {
    LazyLock::force(&PRICES);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_only_known_aliases_and_preserves_override_priority() {
        let p = Prices {
            custom: json!({"models":{"small":{"alias":"gemini-4-hydrogen-medium"},"priced":{"input":4,"output":9}}}),
            router: json!({"google:gemini-4-hydrogen":{"input":1,"output":2},"xiaomi:mimo-v2.6-pro":{"input":3,"output":6},"xiaomi-token-plan-sgp:mimo-v2.6-pro":{"input":0,"output":0},"demo:priced":{"input":1,"output":1}}),
        };
        assert_eq!(p.lookup("", "small").unwrap().0["output"], 2);
        assert_eq!(p.lookup("demo", "priced").unwrap().1, "override");
        assert_eq!(
            p.lookup("xiaomi-token-plan-sgp", "mimo-v2.6-pro")
                .unwrap()
                .0["input"],
            3
        );
        for unresolved in [
            "gemini-4-hydrogen-unknown",
            "gemini-pro-orchestrator",
            "planner",
            "coder",
        ] {
            assert!(p.lookup("", unresolved).is_none());
        }
    }
}
