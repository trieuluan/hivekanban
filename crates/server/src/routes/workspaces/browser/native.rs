//! Commands are selected here. MCP callers cannot supply CDP methods or file paths.
use super::*;
use BrowserOperation::*;

fn bad(e: impl ToString) -> ApiError {
    ApiError::BadRequest(e.to_string())
}

pub(super) async fn control(
    workspace: Uuid,
    issue: Option<Uuid>,
    project: &str,
    qa: Option<Uuid>,
    session: Option<&Arc<WorkspaceBrowserSession>>,
    op: &BrowserOperation,
) -> Result<BrowserRpcResponse, ApiError> {
    let send = |mut payload: Value| async move {
        if let Some(id) = qa {
            payload["qa_id"] = json!(id);
        }
        electron_host_bridge()
            .call_rpc(workspace, project, payload)
            .await
            .map_err(bad)
    };
    let eval = |expression: String| async move {
        if let Some(tab) = session {
            return tab.eval_js(&expression).await.map_err(bad);
        }
        Ok(send(json!({"action":"eval","expression":expression})).await?["value"].take())
    };
    let value = match op {
        Metrics | Accessibility | Dialog { .. } => {
            if let Dialog {
                prompt: Some(s), ..
            } = op
                && s.len() > 1024
            {
                return Err(bad("Prompt reply too large"));
            }
            let raw = if let Some(tab) = session {
                tab.diagnostic(json!(op)).await.map_err(bad)?
            } else {
                send(json!({"action":"diagnostic","operation":op})).await?
            };
            match op {
                Accessibility => {
                    let nodes=raw["nodes"].as_array().into_iter().flatten().filter(|n|n["ignored"]!=true).take(250).map(|n|{
                        let name:String=n["name"]["value"].as_str().unwrap_or_default().chars().take(120).collect();
                        json!({"id":n["nodeId"],"parent":n["parentId"],"role":n["role"]["value"],"name":name})
                    }).collect::<Vec<_>>();
                    json!({"nodes":nodes,"limit":250})
                }
                Metrics => {
                    let mut values = json!({});
                    for metric in raw["metrics"].as_array().into_iter().flatten() {
                        if let Some(key) = metric["name"].as_str() {
                            values[key] = metric["value"].clone();
                        }
                    }
                    values
                }
                _ => raw,
            }
        }
        Tabs | NewTab { .. } | SwitchTab { .. } | CloseTab { .. } => {
            if let NewTab { url } = op {
                let parsed = url::Url::parse(url).map_err(bad)?;
                if !matches!(parsed.scheme(), "http" | "https") {
                    return Err(bad("Expected HTTP(S) URL"));
                }
            }
            if session.is_some() {
                return Err(bad("Tab controls require the desktop Workbench"));
            }
            send(json!({"action":"tabs","operation":op})).await?
        }
        Upload { target, name, text } => {
            if name.is_empty()
                || name.len() > 120
                || name.contains(['/', '\\'])
                || name.chars().any(char::is_control)
                || text.len() > 262144
            {
                return Err(bad("Use a simple filename and at most 256 KiB"));
            }
            let data = base64::engine::general_purpose::STANDARD.encode(text);
            let probe = automation::probe(
                json!({"condition":"upload","target":target,"expected":{"name":name,"data":data,"mime":"text/plain"}}),
            );
            eval(local(&probe)).await?
        }
        Download { target } => {
            let probe = automation::probe(json!({"condition":"download","target":target}));
            let reply = eval(local(&probe)).await?;
            let data = reply["data"]
                .as_str()
                .filter(|v| v.len() < 1400000)
                .ok_or_else(|| bad("No bounded download"))?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(bad)?;
            let dir = utils::path::artifacts_dir()?
                .join(issue.unwrap_or(workspace).to_string())
                .join(workspace.to_string());
            tokio::fs::create_dir_all(&dir).await?;
            let path = dir.join(format!("download-{}.bin", Uuid::new_v4()));
            tokio::fs::write(&path, &bytes).await?;
            json!({"path":path,"bytes":bytes.len()})
        }
        Storage { .. } => {
            eval(local(&format!(
                "({})({})",
                include_str!("storage.js"),
                json!(op)
            )))
            .await?
        }
        Select { .. } | SetChecked { .. } => unreachable!("normalized by prepare_preview"),
    };
    Ok(BrowserRpcResponse::Eval { value })
}

fn local(expression: &str) -> String {
    format!(
        r#"(()=>{{if(!['localhost','127.0.0.1','[::1]'].includes(location.hostname)||!['http:','https:'].includes(location.protocol))throw Error('Requires loopback QA');return {expression};}})()"#
    )
}
