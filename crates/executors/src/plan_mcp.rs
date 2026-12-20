//! Plan authenticates CodeMap separately and mediates other read tools.
mod gateway;
pub use gateway::{FLAG, serve};
use std::{path::Path, process::Stdio, time::Duration};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

use crate::{
    mcp_registry::InjectedMcpServer,
    plugins::{McpToolPolicy, PluginMcpEntry},
};

pub const NAME: &str = "codemap_plan";
const ENTRY_SHA256: &str = "24def93373e98057f0164621844c8a87c7056585e02e9e226ef081d57a8599c7";
const READS: &[&str] = &[
    "get_project",
    "get_project_map",
    "get_file",
    "symbol",
    "search_codebase",
    "explore_task",
    "find_related_files",
];

pub fn eligible(entry: &PluginMcpEntry) -> bool {
    codemap(entry) || gateway::eligible(entry)
}
fn permitted(entry: &PluginMcpEntry, name: &str) -> bool {
    !matches!(
        entry.tool_policies.get(name),
        Some(McpToolPolicy::Block | McpToolPolicy::Ask)
    )
}
fn codemap(entry: &PluginMcpEntry) -> bool {
    entry.name == "codemap"
        && entry.transport == "stdio"
        && entry.command.as_deref() == Some("npx")
        && matches!(entry.args.as_slice(), [yes,pkg] if yes=="-y" && matches!(pkg.as_str(),"@codemap-ai/mcp"|"@codemap-ai/mcp@latest"))
        && !entry.oauth
        && entry.headers.is_empty()
        && entry.env.is_empty()
        && entry.url.is_none()
}

fn verified_manifest(reply: &Value, expected: &[&str]) -> bool {
    reply["id"] == 2
        && reply.get("error").is_none()
        && reply["result"].get("nextCursor").is_none()
        && reply["result"]["tools"].as_array().is_some_and(|tools| {
            !expected.is_empty()
                && tools.len() == expected.len()
                && expected.iter().all(|name| {
                    READS.contains(name)
                        && tools.iter().any(|tool| {
                            tool["name"] == *name
                                && tool["annotations"]["readOnlyHint"] == true
                                && tool["annotations"]["destructiveHint"] == false
                                && tool["annotations"]["openWorldHint"] == false
                        })
                })
        })
}

async fn probe(cmd: &mut Command, expected: &[&str]) -> Option<()> {
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut input = child.stdin.take()?;
    let mut lines = BufReader::new(child.stdout.take()?).lines();
    for request in [
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"hive-plan","version":"1"}}}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}),
    ] {
        input
            .write_all(format!("{request}\n").as_bytes())
            .await
            .ok()?;
        let Some(id) = request.get("id") else {
            continue;
        };
        let reply: Value = serde_json::from_str(&lines.next_line().await.ok()??).ok()?;
        if reply["id"] != *id
            || (id == 1 && reply["result"]["serverInfo"]["name"] != "codemap-mcp-server")
            || (id == 2 && !verified_manifest(&reply, expected))
        {
            return None;
        }
    }
    drop(input);
    child.wait().await.ok()?.success().then_some(())
}

/// Returns no server on old installs, conflicting definitions or unsupported
/// Node permissions. The CLI can still plan using native read tools.
pub async fn resolve(
    dir: &Path,
    root: &Path,
    selected: &[InjectedMcpServer],
    entries: &[&PluginMcpEntry],
) -> Option<InjectedMcpServer> {
    let [entry] = entries else { return None };
    if !codemap(entry) || !matches!(selected,[s] if s.name=="codemap") {
        return None;
    }
    let allowed: Vec<_> = READS
        .iter()
        .copied()
        .filter(|name| permitted(entry, name))
        .collect();
    if allowed.is_empty() {
        return None;
    }
    let runtime = tokio::fs::canonicalize(dir.join("runtime/codemap-plan"))
        .await
        .ok()?;
    let root = tokio::fs::canonicalize(root).await.ok()?;
    if root.starts_with(&runtime)
        || runtime.starts_with(&root)
        || root.to_str()?.contains('*')
        || runtime.to_str()?.contains('*')
    {
        return None;
    }
    let js = runtime.join("node_modules/@codemap-ai/mcp/dist/index.js");
    if format!("{:x}", Sha256::digest(tokio::fs::read(&js).await.ok()?)) != ENTRY_SHA256 {
        return None;
    }
    let node = workspace_utils::shell::resolve_executable_path("node")
        .await?
        .canonicalize()
        .ok()?;
    if !node.is_absolute() || node.starts_with(&root) {
        return None;
    }
    let mut args = vec![
        "--no-warnings".to_string(),
        "--permission".to_string(),
        format!("--allow-fs-read={}", runtime.display()),
        format!("--allow-fs-read={}", root.display()),
        js.to_str()?.to_owned(),
        "--plan".into(),
        format!("--plan-root={}", root.display()),
        format!("--plan-tools={}", allowed.join(",")),
    ];
    let mut cmd = Command::new(&node);
    cmd.env_clear().current_dir(&runtime).args(&args);
    tokio::time::timeout(Duration::from_secs(6), probe(&mut cmd, &allowed))
        .await
        .ok()??;
    // Never inherit NODE_OPTIONS, package runner variables or plugin secrets.
    if !cfg!(unix) {
        return None;
    }
    args.splice(0..0, ["-i".into(), node.to_str()?.into()]);
    Some(InjectedMcpServer {
        name: NAME.into(),
        transport: "stdio".into(),
        command: Some("/usr/bin/env".into()),
        args,
        url: None,
        headers: Default::default(),
        env: Default::default(),
        instructions: Some(format!(
            "Local read-only CodeMap. Available tools: {}. Use native reads for other inspection.",
            allowed.join(", ")
        )),
    })
}

pub async fn resolve_all(
    dir: &Path,
    root: &Path,
    selected: &[InjectedMcpServer],
    entries: &[&PluginMcpEntry],
) -> Vec<InjectedMcpServer> {
    use futures::{StreamExt, stream};
    let candidates = entries
        .iter()
        .copied()
        .filter(|entry| {
            entry.enabled
                && eligible(entry)
                && selected.iter().filter(|s| s.name == entry.name).count() == 1
                && entries.iter().filter(|e| e.name == entry.name).count() == 1
        })
        .collect::<Vec<_>>();
    let mut out = Vec::new();
    if let Some(entry) = candidates.iter().find(|e| codemap(e))
        && let Some(server) = selected.iter().find(|s| s.name == entry.name)
        && let Some(verified) = resolve(dir, root, std::slice::from_ref(server), &[entry]).await
    {
        out.push(verified);
    }
    let mut pending = stream::iter(
        candidates
            .into_iter()
            .filter(|e| !codemap(e))
            .map(|e| gateway::resolve(root, e))
            .collect::<Vec<_>>(),
    )
    .buffer_unordered(4);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    while let Ok(Some(server)) = tokio::time::timeout_at(deadline, pending.next()).await {
        out.extend(server);
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub fn grants(servers: &[InjectedMcpServer]) -> Vec<(&str, &str)> {
    servers
        .iter()
        .flat_map(|s| {
            tools(s)
                .into_iter()
                .map(move |tool| (s.name.as_str(), tool))
        })
        .collect()
}
pub fn claude_grants(servers: &[InjectedMcpServer]) -> Vec<String> {
    grants(servers)
        .into_iter()
        .map(|(name, tool)| format!("mcp__{name}__{tool}"))
        .collect()
}
pub fn tools(s: &InjectedMcpServer) -> Vec<&str> {
    if s.name != NAME {
        return gateway::tools(s);
    }
    let Some(list) = s.args.last().and_then(|s| s.strip_prefix("--plan-tools=")) else {
        return vec![];
    };
    READS
        .iter()
        .copied()
        .filter(|t| list.split(',').any(|s| s == *t))
        .collect()
}

#[cfg(test)]
pub(crate) fn plan_fixture() -> [InjectedMcpServer; 2] {
    let docs = InjectedMcpServer {
            name: "plan_docs".into(),
            transport: "stdio".into(),
            command: Some("server".into()),
            args: vec![
                "supervised".into(),
                FLAG.into(),
                json!({"source":{"Docs":"https://mcp.context7.com/mcp"},"pins":{"query-docs":"fixture"}}).to_string(),
                "--plan-tools=query-docs".into(),
            ],
            url: None,
            env: Default::default(),
            headers: Default::default(),
            instructions: None,
        };
    let mut code = docs.clone();
    code.name = NAME.into();
    code.args = vec!["--plan-tools=get_file,write".into()];

    [code, docs]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plan_grants_are_scoped_to_each_server() {
        let [code, mut docs] = plan_fixture();
        assert_eq!(
            claude_grants(&[code, docs.clone()]),
            ["mcp__codemap_plan__get_file", "mcp__plan_docs__query-docs"]
        );
        docs.args.remove(1);
        assert!(tools(&docs).is_empty());
    }

    #[test]
    fn plan_rejects_impostors_and_changed_permissions() {
        let mut entry:PluginMcpEntry=serde_json::from_value(json!({"name":"codemap","transport":"stdio","command":"npx","args":["-y","@codemap-ai/mcp@latest"]})).unwrap();
        assert!(eligible(&entry));
        entry.command = Some("custom".into());
        assert!(!eligible(&entry));
        let tool = json!({"name":"get_file","annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false}});
        let mut reply = json!({"id":2,"result":{"tools":[tool]}});
        assert!(verified_manifest(&reply, &["get_file"]));
        assert!(!verified_manifest(&reply, &["get_file", "symbol"]));
        reply["result"]["tools"][0]["annotations"]["openWorldHint"] = json!(true);
        assert!(!verified_manifest(&reply, &["get_file"]));
        reply["result"]["tools"] = json!([tool, tool]);
        assert!(!verified_manifest(&reply, &["get_file", "symbol"]));
        reply["result"]["tools"][0]["name"] = json!("write_file");
        assert!(!verified_manifest(&reply, &["write_file", "get_file"]));
    }

    #[tokio::test]
    #[ignore = "requires the pinned CodeMap Plan runtime and Node with permissions"]
    async fn plan_local_runtime() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../dev_assets");
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::write(root.join("app.js"), "export const value = 1;").unwrap();
        let entry:PluginMcpEntry=serde_json::from_value(json!({"name":"codemap","transport":"stdio","command":"npx","args":["-y","@codemap-ai/mcp@latest"],"tool_policies":{"symbol":"block","explore_task":"ask"}})).unwrap();
        let selected = InjectedMcpServer {
            name: "codemap".into(),
            transport: "stdio".into(),
            command: entry.command.clone(),
            args: entry.args.clone(),
            url: None,
            env: Default::default(),
            headers: Default::default(),
            instructions: None,
        };
        let server = resolve(&dir, root, &[selected], &[&entry])
            .await
            .expect("verified runtime");
        let reads = grants(std::slice::from_ref(&server));
        assert_eq!(reads.len(), 5);
        let config=toml::Value::try_from(json!({"codemap_plan":{"command":server.command,"args":server.args,"enabled_tools":reads}})).unwrap();
        assert!(
            format!("mcp_servers={config}")
                .parse::<toml::Value>()
                .is_ok()
        );
        let mut child = Command::new(server.command.unwrap())
            .args(server.args)
            .current_dir(root)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        for req in [
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_file","arguments":{"path":"app.js","include":["content"]}}}),
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"refresh_local_index","arguments":{}}}),
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"symbol","arguments":{"name":"value"}}}),
        ] {
            input
                .write_all(format!("{req}\n").as_bytes())
                .await
                .unwrap();
            let Some(id) = req.get("id") else { continue };
            let line = tokio::time::timeout(Duration::from_secs(15), lines.next_line())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let response: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(&response["id"], id);
            if id == 2 {
                assert!(line.contains("export const value"), "{line}");
            }
            if id == 3 || id == 4 {
                assert!(
                    response.get("error").is_some() || response["result"]["isError"] == true,
                    "{line}"
                );
            }
        }
        drop(input);
        assert!(
            tokio::time::timeout(Duration::from_secs(5), child.wait())
                .await
                .unwrap()
                .unwrap()
                .success()
        );
        assert_eq!(root.read_dir().unwrap().count(), 1);
    }
}
