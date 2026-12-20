//! A planning client only sees our filtered stdio server. Never forward
//! arbitrary JSON-RPC, credentials, subscriptions or server-initiated calls.
use crate::{mcp_registry::InjectedMcpServer, plugins::PluginMcpEntry};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdout, Command},
    time::timeout,
};

pub const FLAG: &str = "--hive-plan-mcp";
const CONTEXT: &str = "https://mcp.context7.com/mcp";
const DOCS: &str = "https://developers.openai.com/mcp";
const MAX: u64 = 2 * 1024 * 1024;
const VERSION: &str = "2025-06-18";
const SANDBOX: &str = r#"
(version 1)
(deny default)
(import "dyld-support.sb")
(allow sysctl-read file-read-metadata)
(allow process-exec (literal (param "NODE")))
(allow file-read* (subpath "/usr/lib") (subpath "/System/Library")
    (subpath "/private/var/db/dyld") (literal "/dev/null") (literal "/dev/urandom")
    (literal (param "NODE")) (subpath (param "ROOT")) (subpath (param "PKG")))
"#;

#[derive(Serialize, Deserialize, Clone)]
enum Source {
    Local {
        root: PathBuf,
        node: PathBuf,
        script: PathBuf,
        package: PathBuf,
        digest: String,
    },
    Docs(String),
}

// Reject obvious mutation verbs even if a plugin claims read-only behavior.
// The OS sandbox is the enforcement boundary for misleading names.
fn tool_words(name: &str) -> String {
    let mut words = String::new();
    let mut lower = false;
    for c in name.chars() {
        if lower && c.is_ascii_uppercase() {
            words.push('_');
        }
        words.push(c.to_ascii_lowercase());
        lower = c.is_ascii_lowercase();
    }
    words
}

fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && !s.contains("__")
        && !s.starts_with('_')
        && !s.ends_with('_')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) fn eligible(e: &PluginMcpEntry) -> bool {
    valid(&e.name)
        && e.name != "codemap"
        && e.name != "hivekanban"
        && !e.oauth
        && e.env.is_empty()
        && e.headers.is_empty()
        && match e.transport.as_str() {
            "http" => {
                e.command.is_none()
                    && e.args.is_empty()
                    && matches!(e.url.as_deref(), Some(CONTEXT | DOCS))
            }
            "stdio" if cfg!(target_os = "macos") && e.url.is_none() => {
                match (e.command.as_deref(), e.args.as_slice()) {
                    (Some("node"), [file]) => {
                        Path::new(file).is_absolute()
                            && matches!(
                                Path::new(file).extension().and_then(|s| s.to_str()),
                                Some("js" | "cjs" | "mjs")
                            )
                    }
                    (Some("npx"), [yes, pkg]) => yes == "-y" && package_name(pkg).is_some(),
                    _ => false,
                }
            }
            _ => false,
        }
}

fn package_name(s: &str) -> Option<&str> {
    let name = s.strip_suffix("@latest").unwrap_or(s);
    let (scope, pkg) = name.strip_prefix('@')?.split_once('/')?;
    (valid(scope) && valid(pkg)).then_some(name)
}

// Resolve an already installed single-bin package. Never invoke npm or
// download code while inspecting an untrusted manifest.
fn cached(pkg: &str) -> Option<(PathBuf, PathBuf)> {
    let cache = dirs::home_dir()?.join(".npm/_npx").canonicalize().ok()?;
    let mut found = None;
    for dir in cache.read_dir().ok()?.flatten() {
        let modules = dir.path().join("node_modules");
        if modules.canonicalize().ok().as_ref() != Some(&modules) {
            continue;
        }
        let base = modules.join(pkg);
        if !base.join("package.json").is_file() {
            continue;
        }
        let manifest: Value =
            serde_json::from_slice(&std::fs::read(base.join("package.json")).ok()?).ok()?;
        if manifest["name"] != pkg || found.is_some() {
            return None;
        }
        let bin = &manifest["bin"];
        let path = bin.as_str().or_else(|| {
            let map = bin.as_object()?;
            if map.len() != 1 {
                return None;
            }
            map.values().next()?.as_str()
        })?;
        let script = base.join(path).canonicalize().ok()?;
        if !script.starts_with(&base) || !script.starts_with(&cache) {
            return None;
        }
        found = Some((script, modules));
    }
    found
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
impl Source {
    async fn from_entry(entry: &PluginMcpEntry, root: &Path) -> Option<Self> {
        if !eligible(entry) {
            return None;
        }
        if let Some(url) = &entry.url {
            return Some(Self::Docs(url.clone()));
        }
        let root = root.canonicalize().ok()?;
        let node = workspace_utils::shell::resolve_executable_path("node")
            .await?
            .canonicalize()
            .ok()?;
        let (script, package) = if entry.command.as_deref() == Some("node") {
            let path = Path::new(&entry.args[0]).canonicalize().ok()?;
            let dir = path.parent()?.to_owned();
            if dir == std::env::temp_dir().canonicalize().ok()? || dir == Path::new("/private/tmp")
            {
                return None;
            }
            (path, dir)
        } else {
            let pkg = package_name(&entry.args[1])?.to_owned();
            tokio::task::spawn_blocking(move || cached(&pkg))
                .await
                .ok()??
        };
        if node.starts_with(&root)
            || script.starts_with(&root)
            || root.starts_with(&package)
            || package.parent().is_none()
            || dirs::home_dir()?.starts_with(&package)
            || !script.is_file()
            || script.metadata().ok()?.len() > 32 * 1024 * 1024
        {
            return None;
        }
        let digest = digest(&tokio::fs::read(&script).await.ok()?);
        Some(Self::Local {
            root,
            node,
            script,
            package,
            digest,
        })
    }

    fn allows(&self, tool: &Value) -> bool {
        let Some(name) = tool["name"].as_str().filter(|s| valid(s)) else {
            return false;
        };
        let a = &tool["annotations"];
        if a["readOnlyHint"] != true
            || a["destructiveHint"] != false
            || tool["inputSchema"]["type"] != "object"
        {
            return false;
        }
        match self {
            Self::Docs(url) if url == CONTEXT => {
                matches!(name, "resolve-library-id" | "query-docs")
            }
            Self::Docs(url) => {
                url == DOCS
                    && matches!(
                        name,
                        "search_openai_docs"
                            | "list_openai_docs"
                            | "fetch_openai_doc"
                            | "list_api_endpoints"
                            | "get_openapi_spec"
                    )
            }
            Self::Local { .. } => {
                a["openWorldHint"] == false
                    && !tool_words(name).split(['_', '-']).any(|v| {
                        matches!(
                            v,
                            "write"
                                | "edit"
                                | "delete"
                                | "update"
                                | "create"
                                | "remove"
                                | "run"
                                | "exec"
                                | "execute"
                                | "patch"
                                | "push"
                                | "apply"
                                | "send"
                                | "shell"
                                | "commit"
                                | "move"
                                | "rename"
                                | "install"
                                | "drop"
                                | "insert"
                                | "set"
                                | "save"
                        )
                    })
            }
        }
    }

    async fn connect(&self) -> Option<Peer> {
        let mut peer = match self {
            Self::Docs(url) if matches!(url.as_str(), CONTEXT | DOCS) => Peer::Web {
                client: reqwest::Client::builder()
                    .timeout(Duration::from_secs(15))
                    .redirect(reqwest::redirect::Policy::none())
                    .no_proxy()
                    .build()
                    .ok()?,
                url: url.clone(),
                session: None,
            },
            Self::Local {
                root,
                node,
                script,
                package,
                digest: expected,
            } if cfg!(target_os = "macos") => {
                if !script.starts_with(package)
                    || node.starts_with(root)
                    || [root, package]
                        .iter()
                        .any(|p| p.to_string_lossy().contains('*'))
                    || digest(&tokio::fs::read(script).await.ok()?) != *expected
                {
                    return None;
                }
                let mut cmd = Command::new("/usr/bin/sandbox-exec");
                for (k, p) in [("NODE", node), ("ROOT", root), ("PKG", package)] {
                    cmd.arg("-D").arg(format!("{k}={}", p.to_str()?));
                }
                let mut child = cmd
                    .env_clear()
                    // Some SDKs call os.homedir() during initialization.
                    .env("HOME", "/var/empty")
                    .current_dir(root)
                    .args(["-p", SANDBOX])
                    .arg(node)
                    .args(["--no-warnings", "--permission"])
                    .arg(format!("--allow-fs-read={}", root.display()))
                    .arg(format!("--allow-fs-read={}", package.display()))
                    .arg(script)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .spawn()
                    .ok()?;
                Peer::Process {
                    output: BufReader::new(child.stdout.take()?),
                    child,
                }
            }
            _ => return None,
        };
        let init=peer.exchange(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":VERSION,"capabilities":{},"clientInfo":{"name":"HiveDeck","version":"1"}}})).await?;
        let identity = init["serverInfo"]["name"].as_str()?;
        if let Self::Docs(url) = self
            && !matches!(
                (url.as_str(), identity),
                (CONTEXT, "Context7") | (DOCS, "openai-docs-mcp")
            )
        {
            return None;
        }
        peer.exchange(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        Some(peer)
    }
}

enum Peer {
    Process {
        child: Child,
        output: BufReader<ChildStdout>,
    },
    Web {
        client: reqwest::Client,
        url: String,
        session: Option<String>,
    },
}
async fn frame<R: AsyncRead + Unpin>(r: &mut BufReader<R>) -> Option<Value> {
    let mut buf = vec![];
    r.take(MAX).read_until(b'\n', &mut buf).await.ok()?;
    if buf.last() != Some(&b'\n') {
        return None;
    }
    serde_json::from_slice(&buf).ok()
}

impl Peer {
    async fn exchange(&mut self, req: Value) -> Option<Value> {
        let id = req.get("id");
        let reply = match self {
            Self::Process { child, output } => {
                child
                    .stdin
                    .as_mut()?
                    .write_all(format!("{req}\n").as_bytes())
                    .await
                    .ok()?;
                if id.is_none() {
                    return Some(Value::Null);
                }
                frame(output).await?
            }
            Self::Web {
                client,
                url,
                session,
            } => {
                let mut post = client
                    .post(url.as_str())
                    .header("Accept", "application/json, text/event-stream")
                    .json(&req);
                if req["method"] != "initialize" {
                    post = post.header("MCP-Protocol-Version", VERSION);
                }
                if let Some(token) = session.as_ref() {
                    post = post.header("Mcp-Session-Id", token)
                }
                let mut res = post.send().await.ok()?;
                if !res.status().is_success() {
                    return None;
                }
                if req["method"] == "initialize" {
                    *session = res
                        .headers()
                        .get("Mcp-Session-Id")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_owned);
                }
                let Some(id) = id else {
                    return Some(Value::Null);
                };
                let mut buf = vec![];
                while let Some(chunk) = res.chunk().await.ok()? {
                    if buf.len() + chunk.len() > MAX as usize {
                        return None;
                    }
                    buf.extend(chunk);
                    if buf.ends_with(b"\n")
                        && (buf.starts_with(b"event:") || buf.starts_with(b"data:"))
                        && let Some(v) = crate::mcp_oauth::parse_mcp_jsonrpc_body(
                            std::str::from_utf8(&buf).ok()?,
                            id.as_i64()?,
                        )
                    {
                        return result(v, id);
                    }
                }
                crate::mcp_oauth::parse_mcp_jsonrpc_body(
                    std::str::from_utf8(&buf).ok()?,
                    id.as_i64()?,
                )?
            }
        };
        result(reply, id?)
    }
    async fn tools(&mut self, source: &Source) -> Option<BTreeMap<String, Value>> {
        let list = self
            .exchange(json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}))
            .await?;
        if list.get("nextCursor").is_some() {
            return None;
        }
        let mut seen = BTreeSet::new();
        let mut allowed = BTreeMap::new();
        for tool in list["tools"].as_array()? {
            let name = tool["name"].as_str()?;
            if !seen.insert(name) {
                return None;
            }
            if source.allows(tool) {
                allowed.insert(name.to_owned(), tool.clone());
            }
        }
        Some(allowed)
    }
}

fn result(mut reply: Value, id: &Value) -> Option<Value> {
    if reply["jsonrpc"] != "2.0"
        || reply["id"] != *id
        || reply.get("error").is_some()
        || !reply["result"].is_object()
    {
        return None;
    }
    Some(reply["result"].take())
}

#[derive(Serialize, Deserialize)]
struct Contract {
    source: Source,
    pins: BTreeMap<String, String>,
}

impl Contract {
    async fn discover(source: Source, entry: &PluginMcpEntry) -> Option<Self> {
        let mut peer = source.connect().await?;
        let pins: BTreeMap<_, _> = peer
            .tools(&source)
            .await?
            .into_iter()
            .filter(|(k, _)| super::permitted(entry, k))
            .take(64)
            .map(|(k, v)| (k, digest(v.to_string().as_bytes())))
            .collect();
        if pins.is_empty() {
            return None;
        }
        Some(Self { source, pins })
    }

    async fn handle(&self, peer: &mut Peer, req: &Value) -> Option<Value> {
        match req["method"].as_str()? {
            "initialize" => Some(
                json!({"protocolVersion":VERSION,"capabilities":{"tools":{}},"serverInfo":{"name":"hivedeck-plan","version":"1"}}),
            ),
            "ping" => Some(json!({})),
            method @ ("tools/list" | "tools/call") => {
                // Recheck the live schema and annotations even after the client
                // cached tools/list. Never forward a name supplied only by a CLI.
                let mut live = peer.tools(&self.source).await?;
                live.retain(|k, v| self.pins.get(k) == Some(&digest(v.to_string().as_bytes())));
                if method == "tools/list" {
                    return Some(json!({"tools":live.into_values().collect::<Vec<_>>()}));
                }
                let name = req["params"]["name"].as_str()?;
                if !live.contains_key(name) {
                    return None;
                }
                let args = req["params"].get("arguments").cloned().unwrap_or(json!({}));
                if !args.is_object() {
                    return None;
                }
                let out=peer.exchange(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":name,"arguments":args}})).await?;
                let content: Vec<_> = out["content"]
                    .as_array()?
                    .iter()
                    .filter_map(|item| {
                        if item["type"] != "text" {
                            return None;
                        }
                        Some(json!({"type":"text","text":item["text"].as_str()?}))
                    })
                    .collect();
                Some(json!({"content":content,"isError":out["isError"]==true}))
            }
            _ => None,
        }
    }
}

pub(super) async fn resolve(root: &Path, entry: &PluginMcpEntry) -> Option<InjectedMcpServer> {
    let source = Source::from_entry(entry, root).await?;
    let contract = Contract::discover(source, entry).await?;
    let names = contract.pins.keys().cloned().collect::<Vec<_>>().join(",");
    Some(InjectedMcpServer {
        name: format!("plan_{}", entry.name),
        transport: "stdio".into(),
        command: Some(std::env::current_exe().ok()?.to_str()?.into()),
        args: vec![
            FLAG.into(),
            serde_json::to_string(&contract).ok()?,
            format!("--plan-tools={names}"),
        ],
        url: None,
        env: Default::default(),
        headers: Default::default(),
        instructions: Some(format!(
            "Verified read-only tools: {names}. Do not send secrets or private code to documentation services."
        )),
    })
}

pub fn tools(server: &InjectedMcpServer) -> Vec<&str> {
    if !server.name.starts_with("plan_")
        || !valid(server.name.trim_start_matches("plan_"))
        || !matches!(server.args.as_slice(),[..,flag,_,_] if flag==FLAG)
    {
        return vec![];
    }
    let Some(list) = server
        .args
        .last()
        .and_then(|v| v.strip_prefix("--plan-tools="))
    else {
        return vec![];
    };
    let Ok(contract) = serde_json::from_str::<Contract>(&server.args[server.args.len() - 2]) else {
        return vec![];
    };
    if !contract.pins.keys().map(String::as_str).eq(list.split(','))
        || !contract.pins.keys().all(|key| valid(key))
    {
        return vec![];
    }
    list.split(',').collect()
}

#[tokio::main(flavor = "current_thread")]
pub async fn serve() -> io::Result<()> {
    let contract: Contract =
        serde_json::from_str(&std::env::args().nth(2).ok_or(io::ErrorKind::InvalidInput)?)?;
    let mut peer = timeout(Duration::from_secs(10), contract.source.connect())
        .await?
        .ok_or(io::ErrorKind::ConnectionRefused)?;
    let mut stdin = BufReader::new(tokio::io::stdin());
    let mut stdout = tokio::io::stdout();
    while let Some(req) = frame(&mut stdin).await {
        let Some(id) = req.get("id") else { continue };
        if req["jsonrpc"] != "2.0" || !(id.is_string() || id.is_number()) {
            break;
        }
        let response = match timeout(Duration::from_secs(25), contract.handle(&mut peer, &req))
            .await?
        {
            Some(out) => json!({"jsonrpc":"2.0","id":id,"result":out}),
            None => {
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unavailable in read-only Plan"}})
            }
        };
        stdout.write_all(format!("{response}\n").as_bytes()).await?;
        stdout.flush().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(url: &str) -> PluginMcpEntry {
        serde_json::from_value(json!({"name":"docs","transport":"http","url":url})).unwrap()
    }

    #[test]
    fn plan_does_not_trust_annotations_or_credentials_alone() {
        let mut e = entry(CONTEXT);
        assert!(eligible(&e));
        e.oauth = true;
        assert!(!eligible(&e));
        e.oauth = false;
        e.headers.insert("Authorization".into(), "TOKEN".into());
        assert!(!eligible(&e));
        for url in [
            "https://mcp.context7.com.example.com/mcp",
            "http://mcp.context7.com/mcp",
            "https://developers.openai.com/mcp?token=foo",
            "http://localhost:3002",
        ] {
            assert!(!eligible(&entry(url)));
        }
        let source = Source::Docs(CONTEXT.into());
        let mut tool = json!({"name":"query-docs","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":true}});
        assert!(source.allows(&tool));
        assert!(!Source::Docs(DOCS.into()).allows(&tool));
        for name in [
            "delete",
            "query-docs/*",
            "query-docs,other",
            "query-docs__x",
        ] {
            tool["name"] = json!(name);
            assert!(!source.allows(&tool));
        }
        tool["name"] = json!("query-docs");
        for annotations in [
            json!({}),
            json!({"readOnlyHint":true,"destructiveHint":true}),
            json!({"readOnlyHint":false,"destructiveHint":false}),
        ] {
            tool["annotations"] = annotations;
            assert!(!source.allows(&tool));
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore = "requires macOS sandbox-exec and Node with permissions"]
    async fn plan_sandbox_live() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path().join("pkg");
        let root = temp.path().join("work");
        std::fs::create_dir(&app).unwrap();
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("file.txt"), "original").unwrap();
        let script = app.join("test.cjs");
        std::fs::write(&script,r#"
const fs=require('fs');
const denied=fn=>{try{fn();return false}catch{return true}};
const check=()=>denied(()=>fs.writeFileSync("file.txt","bad")) &&
  denied(()=>fs.writeFileSync("extra","bad")) &&
  denied(()=>require("child_process").execFileSync("/bin/echo")) &&
  denied(()=>fs.readFileSync("/etc/hosts")) && process.env.HOME==='/var/empty';
if(!check())process.exit(8);
const net=require("net");
const socket=net.connect({host:"127.0.0.1",port:9});
socket.on("connect",()=>process.exit(10));
socket.on("error",err=>{if(!["EPERM","EACCES"].includes(err.code))process.exit(11);});
let lists=0;
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);if(!id)return;
 const tool=name=>({name,inputSchema:{type:"object"},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}});
 let result={serverInfo:{name:"sample"}};
 if(method==="tools/list"){
   const changing=tool("change");if(++lists>1)changing.inputSchema.description="changed";
   result={tools:[tool("lookup"),tool("delete_file"),tool("writeFile"),tool("ask"),tool("blocked"),changing,{name:"unknown"}]};
 }
 if(method==="tools/call"){
   if(params.name!=="lookup"||!check())process.exit(9);
   result={content:[{type:"text",text:fs.readFileSync("file.txt","utf8")}]};
 }
 console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
});"#).unwrap();
        let e:PluginMcpEntry=serde_json::from_value(json!({"name":"local","transport":"stdio","command":"node","args":[script],"tool_policies":{"ask":"ask","blocked":"block","delete_file":"allow"}})).unwrap();
        let selected = InjectedMcpServer {
            name: e.name.clone(),
            transport: e.transport.clone(),
            command: e.command.clone(),
            args: e.args.clone(),
            url: None,
            env: Default::default(),
            headers: Default::default(),
            instructions: None,
        };
        let servers = super::super::resolve_all(temp.path(), &root, &[selected], &[&e]).await;
        assert_eq!(servers.len(), 1);
        let server = servers[0].clone();
        assert_eq!(tools(&server), ["change", "lookup"]);
        let contract: Contract = serde_json::from_str(&server.args[1]).unwrap();
        if let Ok(binary) = std::env::var("HD_PLAN_TEST_BINARY") {
            let mut gateway = Command::new(binary)
                .args(&server.args)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let mut input = gateway.stdin.take().unwrap();
            let mut output = BufReader::new(gateway.stdout.take().unwrap());
            for (id, method, name) in [
                (1, "initialize", ""),
                (2, "tools/list", ""),
                (3, "tools/call", "delete_file"),
                (4, "tools/call", "lookup"),
            ] {
                let request =
                    json!({"jsonrpc":"2.0","id":id,"method":method,"params":{"name":name}});
                input
                    .write_all(format!("{request}\n").as_bytes())
                    .await
                    .unwrap();
                let reply = timeout(Duration::from_secs(5), frame(&mut output))
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(reply["id"], id);
                match id {
                    1 => assert!(reply["result"]["capabilities"]["tools"].is_object()),
                    2 => assert_eq!(reply["result"]["tools"].as_array().unwrap().len(), 2),
                    3 => assert!(reply["error"].is_object()),
                    _ => assert_eq!(reply["result"]["content"][0]["text"], "original"),
                }
            }
            drop(input);
            assert!(
                timeout(Duration::from_secs(4), gateway.wait())
                    .await
                    .unwrap()
                    .unwrap()
                    .success()
            );
        }
        let mut peer = contract.source.connect().await.unwrap();
        let list = contract
            .handle(&mut peer, &json!({"method":"tools/list"}))
            .await
            .unwrap();
        assert_eq!(list["tools"].as_array().unwrap().len(), 2);
        for name in [
            "change",
            "delete_file",
            "ask",
            "blocked",
            "unknown",
            "arbitrary",
        ] {
            assert!(
                contract
                    .handle(
                        &mut peer,
                        &json!({"method":"tools/call","params":{"name":name}})
                    )
                    .await
                    .is_none()
            );
        }
        for method in [
            "resources/read",
            "prompts/get",
            "sampling/createMessage",
            "tools/other",
        ] {
            assert!(
                contract
                    .handle(&mut peer, &json!({"method":method}))
                    .await
                    .is_none()
            );
        }
        let result = contract
            .handle(
                &mut peer,
                &json!({"method":"tools/call","params":{"name":"lookup"}}),
            )
            .await
            .unwrap();
        assert_eq!(result["content"][0]["text"], "original");
        assert_eq!(root.read_dir().unwrap().count(), 1);
        std::fs::write(script, "process.exit()").unwrap();
        assert!(contract.source.connect().await.is_none());
    }

    #[tokio::test]
    #[ignore = "public documentation services"]
    async fn plan_public_docs_live() {
        for (url, name, args) in [
            (
                CONTEXT,
                "resolve-library-id",
                json!({"libraryName":"react","query":"React hooks"}),
            ),
            (
                DOCS,
                "search_openai_docs",
                json!({"query":"responses","limit":1}),
            ),
        ] {
            let source = Source::Docs(url.into());
            let contract = Contract::discover(source, &entry(url)).await.expect(url);
            assert!(contract.pins.contains_key(name));
            let mut peer = contract.source.connect().await.expect(url);
            let out = contract
                .handle(
                    &mut peer,
                    &json!({"method":"tools/call","params":{"name":name,"arguments":args}}),
                )
                .await
                .expect(url);
            assert_eq!(out["isError"], false, "{url}: {out}");
            assert!(!out["content"].as_array().unwrap().is_empty());
        }
    }
}
