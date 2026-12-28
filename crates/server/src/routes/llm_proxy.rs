use std::sync::OnceLock;

use axum::{
    Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, RawQuery, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
};
use bytes::Bytes;
use deployment::Deployment;
use futures_util::StreamExt;
use services::services::llm_inspector::SseUsageExtractor;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;

use crate::DeploymentImpl;

mod recovery;

static PROXY_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn proxy_client() -> &'static reqwest::Client {
    PROXY_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("failed to build LLM proxy reqwest client")
    })
}

pub fn router(deployment: &DeploymentImpl) -> Router {
    Router::new()
        .route("/{execution_id}/{provider}", any(proxy_root_handler))
        .route("/{execution_id}/{provider}/{*rest}", any(proxy_handler))
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(deployment.clone())
}

async fn proxy_root_handler(
    State(deployment): State<DeploymentImpl>,
    Path((execution_id, provider)): Path<(Uuid, String)>,
    RawQuery(query): RawQuery,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    forward_request(
        deployment,
        execution_id,
        provider,
        String::new(),
        query,
        method,
        headers,
        body,
    )
    .await
}

async fn proxy_handler(
    State(deployment): State<DeploymentImpl>,
    Path((execution_id, provider, rest)): Path<(Uuid, String, String)>,
    RawQuery(query): RawQuery,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    forward_request(
        deployment,
        execution_id,
        provider,
        rest,
        query,
        method,
        headers,
        body,
    )
    .await
}

fn is_hop_by_hop_request_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "host" | "content-length" | "connection" | "transfer-encoding" | "accept-encoding"
    )
}

fn is_hop_by_hop_response_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "transfer-encoding" | "content-length" | "content-encoding" | "connection"
    )
}

fn build_upstream_url(upstream_base: &str, rest: &str, query: Option<&str>) -> String {
    let base = upstream_base.trim_end_matches('/');
    let mut path = rest.trim_start_matches('/');
    // Avoid doubling `/v1/v1/...` when upstream base already ends with `/v1`
    if base.ends_with("/v1") && path.starts_with("v1/") {
        path = &path[3..];
    } else if base.ends_with("/v1") && path == "v1" {
        path = "";
    }
    let mut url = if path.is_empty() {
        base.to_string()
    } else {
        format!("{base}/{path}")
    };
    if let Some(q) = query.filter(|s| !s.is_empty()) {
        url.push('?');
        url.push_str(q);
    }
    url
}

#[allow(clippy::too_many_arguments)]
async fn forward_request(
    deployment: DeploymentImpl,
    execution_id: Uuid,
    provider: String,
    rest: String,
    query: Option<String>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(route) = deployment
        .llm_inspector()
        .get_route(execution_id, &provider)
    else {
        return (StatusCode::NOT_FOUND, "unknown LLM proxy execution route").into_response();
    };

    let request_id = Uuid::new_v4().to_string();
    let inference = method == Method::POST && !body.is_empty() && !rest.ends_with("/count_tokens");
    let auxiliary = inference
        && deployment.llm_inspector().inspect_request_payload(
            route.session_id,
            &rest,
            &body,
            &route.upstream_label,
            &request_id,
            route.helper_route.as_deref(),
        );

    let upstream_url = build_upstream_url(&route.upstream_base_url, &rest, query.as_deref());
    let reqwest_method = match reqwest::Method::from_bytes(method.as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => return (StatusCode::BAD_REQUEST, "invalid HTTP method").into_response(),
    };

    let mut feedback = None;
    let port = deployment.config().read().await.nine_router.port;
    let base = route.upstream_base_url.trim_end_matches('/');
    let local_inference = inference
        && route.upstream_label == "9router"
        && base.strip_suffix("/v1").unwrap_or(base) == format!("http://127.0.0.1:{port}")
        && matches!(
            rest.as_str(),
            "messages"
                | "v1/messages"
                | "chat/completions"
                | "v1/chat/completions"
                | "responses"
                | "v1/responses"
        );
    // Captain has a project but no issue workspace. Use the same learning
    // identity as Crew without assigning the Crew verdict to Captain.
    if local_inference && let Some(key) = super::hivemind::feedback_key(port) {
        let scope=sqlx::query_scalar::<_,bool>(
            "SELECT w.kind IS 'orchestrator' FROM execution_processes e
             JOIN sessions s ON s.id=e.session_id JOIN workspaces w ON w.id=s.workspace_id
             LEFT JOIN issue_workspaces iw ON iw.workspace_id=w.id
             LEFT JOIN issues i ON i.id=iw.issue_id
             LEFT JOIN hive_learning l ON l.project=CASE WHEN w.kind='orchestrator'
                THEN w.captain_project_id ELSE i.project_id END
             WHERE e.id=? AND w.archived=0 AND e.dropped=0
             GROUP BY w.id HAVING COUNT(l.project)=COUNT(*) AND MIN(l.enabled AND l.sharing)=1 AND COUNT(DISTINCT l.project)=1")
            .bind(execution_id).fetch_optional(&deployment.db().pool).await.unwrap_or_default();
        if let Some(captain) = scope {
            feedback = Some((port, key, captain));
        }
    }
    let mut upstream_req = proxy_client().request(reqwest_method, &upstream_url);
    for (name, value) in &headers {
        if feedback.is_some()
            && matches!(
                name.as_str(),
                "authorization" | "x-api-key" | "x-goog-api-key"
            )
        {
            continue;
        }
        if is_hop_by_hop_request_header(name.as_str())
            || matches!(name.as_str(), "x-hiverouter-request" | "x-hiverouter-role")
        {
            continue;
        }
        if let (Ok(rname), Ok(rval)) = (
            reqwest::header::HeaderName::from_bytes(name.as_str().as_bytes()),
            reqwest::header::HeaderValue::from_bytes(value.as_bytes()),
        ) {
            upstream_req = upstream_req.header(rname, rval);
        }
    }
    if let Some((_, key, captain)) = &feedback {
        upstream_req = upstream_req.bearer_auth(key);
        if !auxiliary {
            upstream_req = upstream_req.header(
                "x-hiverouter-role",
                if *captain { "captain" } else { "crew" },
            );
        }
    }
    if route.upstream_label == "9router" {
        upstream_req = upstream_req.header("x-hiverouter-request", &request_id);
    }
    let payload = local_inference.then(|| body.clone());
    if !body.is_empty() {
        upstream_req = upstream_req.body(body);
    }

    let active_captain = async || {
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(
                SELECT 1 FROM execution_processes e
                JOIN sessions s ON s.id=e.session_id
                JOIN workspaces w ON w.id=s.workspace_id
                WHERE e.id=? AND e.status='running' AND w.kind='orchestrator'
                  AND w.archived=0 AND w.captain_project_id IS NOT NULL
            )",
        )
        .bind(execution_id)
        .fetch_one(&deployment.db().pool)
        .await
        .unwrap_or(false)
    };
    let (upstream_resp, first) =
        match recovery::send(upstream_req, payload, &request_id, active_captain).await {
            Ok(resp) => resp,
            Err(err) => {
                tracing::warn!(%request_id, %execution_id, "LLM proxy upstream request failed");
                return (
                    StatusCode::BAD_GATEWAY,
                    format!("LLM proxy upstream error: {err}"),
                )
                    .into_response();
            }
        };

    if !upstream_resp.status().is_success() {
        tracing::warn!(%execution_id, %request_id, status = %upstream_resp.status(), "LLM proxy received error response");
    }
    let upstream_model_header = upstream_resp
        .headers()
        .get("x-9router-model")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let confirmed = upstream_resp
        .headers()
        .get("x-hiverouter-request")
        .and_then(|v| v.to_str().ok())
        == Some(request_id.as_str())
        && route.upstream_label == "9router";
    let prices = if confirmed {
        upstream_resp
            .headers()
            .get("x-hiverouter-prices")
            .filter(|v| v.len() < 2048)
            .and_then(|v| serde_json::from_slice(v.as_bytes()).ok())
    } else {
        None
    };
    let proxy_request = request_id.clone();
    let request_id = if confirmed {
        upstream_resp
            .headers()
            .get("x-hiverouter-meter-id")
            .and_then(|h| h.to_str().ok())
            .and_then(|s| Uuid::parse_str(s).ok())
            .map(|id| id.to_string())
            .unwrap_or(request_id)
    } else {
        request_id
    };
    if let Some((port, _, _)) = feedback
        && inference
        && !auxiliary
        && upstream_resp.status().is_success()
    {
        let receipt = upstream_resp
            .headers()
            .get("x-hiverouter-request-id")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| Uuid::parse_str(v).ok());
        let attributable = receipt.is_some()
            && upstream_model_header.is_some()
            && !upstream_resp
                .headers()
                .contains_key("x-hiverouter-fallback");
        // Retain an explicit blocker for successful non-Auto turns in a mixed run.
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO hive_receipts(execution,request,model,port,attributable) VALUES(?,?,?,?,?)",
        )
        .bind(execution_id)
        .bind(receipt.map(|id| id.to_string()).unwrap_or_else(||proxy_request.clone()))
        .bind(upstream_model_header.as_deref().unwrap_or_default())
        .bind(i64::from(port))
        .bind(attributable)
        .execute(&deployment.db().pool)
        .await;
    }
    let resolved = upstream_model_header.clone();
    let upstream_window_header = upstream_resp
        .headers()
        .get("x-9router-context-window")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u32>().ok())
        .filter(|&w| w > 0);
    if !auxiliary && upstream_resp.status().is_success() && route.upstream_label == "9router" {
        let fallback = upstream_resp
            .headers()
            .get("x-hiverouter-fallback")
            .and_then(|h| h.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        deployment.llm_inspector().record_upstream_model_headers(
            route.session_id,
            &proxy_request,
            upstream_model_header,
            upstream_window_header,
            fallback,
            upstream_resp
                .headers()
                .get("x-hiverouter-fallback-reason")
                .and_then(|h| h.to_str().ok())
                .filter(|s| {
                    matches!(
                        *s,
                        "credits_exhausted"
                            | "in_flight_budget_exhausted"
                            | "empty_stream"
                            | "payment_required"
                            | "rate_limit"
                            | "unavailable"
                            | "no_eligible_model"
                            | "pinned_model_unavailable"
                    )
                })
                .map(str::to_owned),
        );
    }

    let status =
        StatusCode::from_u16(upstream_resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);

    let mut resp_headers = HeaderMap::new();
    for (name, value) in upstream_resp.headers() {
        if is_hop_by_hop_response_header(name.as_str())
            || name.as_str().starts_with("x-hiverouter-")
        {
            continue;
        }
        if let (Ok(aname), Ok(aval)) = (
            HeaderName::from_bytes(name.as_str().as_bytes()),
            HeaderValue::from_bytes(value.as_bytes()),
        ) {
            resp_headers.insert(aname, aval);
        }
    }

    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(64);
    let inspector = deployment.llm_inspector().clone();
    let pool = deployment.db().pool.clone();
    let session_id = route.session_id;

    let is_9router_bad_request =
        !auxiliary && status == StatusCode::BAD_REQUEST && route.upstream_label == "9router";
    let mut err_peek = Vec::new();

    tokio::spawn(async move {
        let mut stream = futures_util::stream::iter(first).chain(upstream_resp.bytes_stream());
        let mut extractor = SseUsageExtractor::default();
        let mut interrupted = false;
        while let Some(item) = stream.next().await {
            match item {
                Ok(chunk) => {
                    if is_9router_bad_request && err_peek.len() < 4096 {
                        let take = (4096 - err_peek.len()).min(chunk.len());
                        err_peek.extend_from_slice(&chunk[..take]);
                    }
                    if chunk.is_empty() {
                        continue;
                    }
                    extractor.push_bytes(&chunk);
                    if tx.send(Ok(chunk)).await.is_err() {
                        interrupted = true;
                        break;
                    }
                }
                Err(err) => {
                    tracing::warn!(%proxy_request, %execution_id, "LLM stream interrupted after response committed, no replay");
                    interrupted = true;
                    let _ = tx.send(Err(std::io::Error::other(err.to_string()))).await;
                    break;
                }
            }
        }
        if is_9router_bad_request && !err_peek.is_empty() {
            let err_lower = String::from_utf8_lossy(&err_peek).to_ascii_lowercase();
            if err_lower.contains("context_length_exceeded")
                || err_lower.contains("maximum context length")
                || err_lower.contains("context window")
                || err_lower.contains("too many tokens")
            {
                inspector.mark_context_overflow(session_id);
            }
        }
        extractor.finish();
        use services::services::remediation::meter;
        let u = &extractor.snapshot;
        if status.is_success() && (u.has_usage || auxiliary) {
            let mut usage = meter::response(u);
            let mut provider_name = provider;
            if let Some((p, m)) = resolved.as_deref().and_then(|v| v.split_once('/')) {
                provider_name = p.to_owned();
                usage.model = Some(m.to_owned());
            }
            let route_name = if confirmed || resolved.is_some() {
                "router"
            } else if route.upstream_label == "upstream" {
                "direct"
            } else {
                "custom"
            };
            let reading = meter::Reading {
                usage,
                provider: Some(provider_name),
                route: route_name,
                auxiliary,
                prices,
                partial: interrupted
                    || !u.input_seen
                    || !u.output_seen
                    || (u.missing_usage() && u.cost_usd.is_none()),
                billed: u.billed_usd,
                reasoning: u.reasoning.into(),
                one_hour: u.one_hour.into(),
                ..Default::default()
            };
            if let Err(err) = meter::save(&pool, execution_id, &request_id, reading).await {
                tracing::warn!(%err,"Request usage unavailable");
            }
        }
        if !inference {
            return;
        }
        if auxiliary {
            if !status.is_success() {
                return;
            }
            inspector.record_auxiliary(
                session_id,
                route.helper_route.as_deref().unwrap_or_default(),
                resolved,
                &extractor.snapshot,
            );
        } else {
            inspector.record_response_usage(session_id, &proxy_request, extractor.snapshot);
        }
        if let Some(telemetry) = inspector.get_session_telemetry(session_id)
            && let Ok(payload) = serde_json::to_string(&telemetry)
            && let Err(err) =
                db::models::session::Session::upsert_context_breakdown(&pool, session_id, &payload)
                    .await
        {
            tracing::warn!("Failed to persist context breakdown for session {session_id}: {err}");
        }
    });

    let rx_stream = ReceiverStream::new(rx);
    let mut response = Response::new(Body::from_stream(rx_stream));
    *response.status_mut() = status;
    *response.headers_mut() = resp_headers;
    response
}
