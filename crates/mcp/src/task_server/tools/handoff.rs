use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use super::{McpServer, ToolCallResult};
use api_types::remediation::{DecisionBrief, InspectionTarget, Report};
use db::models::session::Session;
use rmcp::{handler::server::wrapper::Parameters, schemars, tool, tool_router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct AwaitEvidence {
    /// Original Crew session from context_status.
    session_id: Uuid,
    code: String,
    review_version: i64,
    /// A measurable local preflight condition. Use checkout_deployed for revision mismatch or sub_issues after assigning required work to existing direct children. Never wait on a related or split verification card.
    dependency: Option<api_types::remediation::Dependency>,
    /// setup, isolation or dependency.
    cause: String,
    /// Concrete safe alternative, in the Owner's language.
    next_step: String,
    /// Observable condition for resumption, in the Owner's language.
    wake_when: String,
    /// Only for a distinct question answerable by reading one tracked local file. Omit for runtime, worker, database, broker or external evidence.
    offline_review: Option<api_types::remediation::OfflineReview>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Finding {
    /// The original Crew session from context_status.
    session_id: Uuid,
    #[serde(flatten)]
    report: Report,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct UpdateBrief {
    /// The Crew session for the waiting or paused finding, never the Captain session.
    session_id: Uuid,
    code: String,
    /// Exact finding version from context_status.
    version: i64,
    /// Use brief_locale. Include pause and any requested bounded alternative.
    brief: DecisionBrief,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct RuntimeInspection {
    /// Omit for auto_inspect. Submit a scoped resource. Only new authority opens an Owner request.
    proposal: Option<InspectionTarget>,
    /// Read local metadata only. No proposal or inspection when true.
    discover: Option<bool>,
    /// For standalone delegated work only. Use task_goal.id, code=task_goal.goal, version=0. No proposal or discovery.
    task_goal: Option<Uuid>,
    /// Only for a standalone schema goal. One to eight public tables.
    tables: Option<Vec<String>>,
    session_id: Uuid,
    code: String,
    version: i64,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct SessionRef {
    session_id: Uuid,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Focus {
    session_id: Uuid,
    focus: Option<String>,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Switch {
    /// Use phase for stage changes (default) or quota for confirmed quota exhaustion.
    reason: Option<String>,
    session_id: Uuid,
    target: String,
    focus: Option<String>,
}
#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Restore {
    session_id: Uuid,
    checkpoint: Uuid,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct Delta {
    session_id: Uuid,
    code: String,
}
// Captain HTTP creates a new MCP server for each call. Keep only the version
// actually observed by this Captain for this Crew session, never report contents.
// Do not fetch the latest version on a failed write: it may be another run.
#[derive(Default)]
struct ReviewSnapshots(HashMap<(Uuid, Uuid, String), (i64, Instant)>);

static REVIEWS: LazyLock<Mutex<ReviewSnapshots>> = LazyLock::new(Default::default);
const REVIEW_TTL: Duration = Duration::from_secs(5 * 60);

// Only deduplicate optional telemetry and routing hints. Always return the
// current authorization, environment, evidence, version and available actions.
#[derive(Default)]
struct StatusDigests(HashMap<(Uuid, Uuid), (u64, Instant)>);

static DIGESTS: LazyLock<Mutex<StatusDigests>> = LazyLock::new(Default::default);
impl StatusDigests {
    fn compact(&mut self, captain: Uuid, session: Uuid, status: &mut Value) {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        status.hash(&mut h);
        let digest = h.finish();
        self.0
            .retain(|_, (_, at)| at.elapsed() < Duration::from_secs(60));
        if self
            .0
            .get(&(captain, session))
            .is_some_and(|(previous, _)| *previous == digest)
        {
            if let Some(obj) = status.as_object_mut() {
                for key in ["captain_policy", "phase_targets", "checkpoints"] {
                    obj.remove(key);
                }
                obj.insert("unchanged".into(),json!("Routing and checkpoint details unchanged. Use context_policy or context_checkpoints for details."));
            }
            if let Some(obj) = status.get_mut("remediation").and_then(Value::as_object_mut) {
                for key in ["history", "crew_usage", "captain_usage"] {
                    obj.remove(key);
                }
            }
        } else if self.0.len() < 512 {
            self.0.insert((captain, session), (digest, Instant::now()));
        }
    }
}

impl ReviewSnapshots {
    fn observe(&mut self, captain: Uuid, session: Uuid, status: &Value) {
        self.0.retain(|(c, s, _), (_, at)| {
            (*c, *s) != (captain, session) && at.elapsed() < REVIEW_TTL
        });
        let Some(items) = status
            .pointer("/remediation/items")
            .and_then(Value::as_array)
        else {
            return;
        };
        for item in items {
            if self.0.len() >= 512 {
                break;
            }
            let preparing = item["phase"].is_null()
                && item["grant_once"] == true
                && matches!(
                    item["strategy"].as_str(),
                    Some("preflight" | "preflight_blocked")
                );
            if (preparing || (item["phase"] == "reviewing" && item["grant_once"] == false))
                && item["grant_session"]
                    .as_str()
                    .and_then(|id| Uuid::parse_str(id).ok())
                    == Some(session)
                && item["decision"]
                    .as_str()
                    .is_some_and(|d| d.starts_with("resume:"))
                && item["paused"] == false
                && item["local_remaining"].is_null()
                && item["recovery"] == false
                && let (Some(code), Some(version)) =
                    (item["code"].as_str(), item["version"].as_i64())
            {
                self.0.insert(
                    (captain, session, code.to_owned()),
                    (version, Instant::now()),
                );
            }
        }
    }

    fn complete_wait(&self, captain: Uuid, r: &mut Finding) {
        let session_id = r.session_id;
        let r = &mut r.report;
        if r.kind != "EXTERNAL_LIMIT" || r.brief.is_some() {
            return;
        }
        // Fill only non-executing reports using a recent read of this exact grant.
        let inferred = match &r.proof {
            Some(p)
                if p.result == "not_run" && p.checks.is_none() && !p.approach.trim().is_empty() =>
            {
                match p.error_code.as_deref() {
                    Some("EXTERNAL_DEPENDENCY") => "waiting_external",
                    Some(code) if !code.trim().is_empty() => "setup_incomplete",
                    _ => return,
                }
            }
            None if r.resolution.is_some() => "await_evidence",
            None => "waiting_external",
            _ => return,
        };
        if r.milestone.as_deref().is_some_and(|m| m != inferred) {
            return;
        }
        if let Some(&(version, at)) = self.0.get(&(captain, session_id, r.code.clone()))
            && at.elapsed() < REVIEW_TTL
            && r.review_version.is_none_or(|v| v == version)
        {
            r.review_version = Some(version);
            r.milestone = Some(inferred.into());
        }
    }
}

impl McpServer {
    async fn context_call(&self, id: Uuid, op: &str, options: Value) -> ToolCallResult {
        let session: Session = match self
            .send_json(self.client.get(self.url(&format!("/api/sessions/{id}"))))
            .await
        {
            Ok(session) => session,
            Err(e) => return Ok(Self::tool_error(e)),
        };
        if let Err(e) = self.scope_allows_workspace(session.workspace_id) {
            return Ok(Self::tool_error(e));
        }
        if self.orchestrator_session_id() == Some(id) && op.starts_with("captain-") {
            return Self::err("Cannot switch an active captain", None);
        }
        let url = if op == "inspect" {
            self.url(&format!("/api/sessions/{id}/remediation/inspect"))
        } else if op == "delta" {
            self.url(&format!("/api/sessions/{id}/remediation/delta"))
        } else if op == "proposal" {
            self.url(&format!("/api/sessions/{id}/remediation/proposal"))
        } else if op == "report" {
            self.url(&format!("/api/sessions/{id}/remediation"))
        } else {
            self.url(&format!("/api/sessions/{id}/context?op={op}"))
        };
        match self
            .send_json::<Value>(self.client.post(url).json(&options))
            .await
        {
            Ok(mut value) => {
                if op == "status"
                    && let Some(captain) = self.default_workspace_id
                {
                    REVIEWS
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .observe(captain, id, &value);
                    DIGESTS
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .compact(captain, id, &mut value);
                }
                Self::success_compact(&value)
            }
            Err(e) => Ok(Self::tool_error(e)),
        }
    }
}

#[tool_router(router=context_management_router,vis="pub")]
impl McpServer {
    #[tool(
        description = "Check context_status.remediation.items[].execution for the reserved session. Use discover=true alone to refresh a missing profile. Omit proposal for auto_inspect. Otherwise submit a missing scoped resource once. Use catalog with verified worker and database_container IDs and required table names for PostgreSQL schema. Server resolves connection identity, applies grants and records evidence. Never guess names, supply SQL or repeat failed checks."
    )]
    async fn runtime_preflight(
        &self,
        Parameters(r): Parameters<RuntimeInspection>,
    ) -> ToolCallResult {
        self.context_call(
            r.session_id,
            "inspect",
            json!({"code":r.code,"version":r.version,"proposal":r.proposal,"task_goal":r.task_goal,"tables":r.tables,"discover":r.discover.unwrap_or(false)}),
        )
        .await
    }
    #[tool(
        description = "Review one open finding against its pre-repair commit. Returns bounded untrusted diff and reported test excerpt. Missing evidence cannot establish PASS."
    )]
    async fn remediation_delta(&self, Parameters(r): Parameters<Delta>) -> ToolCallResult {
        self.context_call(r.session_id, "delta", json!({"code":r.code}))
            .await
    }
    #[tool(
        description = "For required child work assign a direct child first, then set cause=dependency and dependency=sub_issues once. Unstructured setup waits may be refined once. Save a final synthesis for preflight_blocked or investigation_blocked using existing evidence only. Does not run Crew, change permissions, or mark a task complete."
    )]
    async fn remediation_await_evidence(
        &self,
        Parameters(r): Parameters<AwaitEvidence>,
    ) -> ToolCallResult {
        self.context_call(
            r.session_id,
            "report",
            json!({
                "code":r.code,"kind":"EXTERNAL_LIMIT","review_version":r.review_version,
                "milestone":"await_evidence","evidence":r.wake_when,
                "resolution":{"dependency":r.dependency,"cause":r.cause,"next_step":r.next_step,"wake_when":r.wake_when,"offline_review":r.offline_review}
            }),
        )
        .await
    }
    #[tool(
        description = "Read context_status before reporting. For await_evidence prefer remediation_await_evidence. After local_stopped or external_blocked, if Owner-requested work requires a new boundary and can_propose_scope=true, propose it in this turn. Verify waiting=true. For a missing preflight tool use setup_incomplete with not_run proof and error_code TOOL_UNAVAILABLE once. Use the original grant_session. For scope_expansion include current review_version, new evidence and a brief with one new resume scope and pause. This requests Owner approval only. Service changes require resolution with cause service_change, next_step, wake_when and verified service rollback metadata. During preflight use EXTERNAL_LIMIT, review_version, milestone environment_ready and proof.checks (runtime, target, isolation, cleanup) before dispatch. For incomplete local investigation use setup_incomplete with not_run proof, approach and error_code. For a temporary external wait after resume send EXTERNAL_LIMIT, review_version and milestone waiting_external with not_run proof and error_code EXTERNAL_DEPENDENCY. Never retry a rejected payload unchanged. Report a finding or verified PASS. For a new in-scope technical uncertainty use CAPTAIN_REVIEW without brief, investigate read-only yourself and report a conclusion on the same code before dispatch. Never bypass owner holds or approved scope. Read context_status.brief_locale and use it for brief.locale and all text. Populate `brief` (plain-language title, severity, summary, and 2-3 options with action/pros/cons/risk/scope) when Owner judgment is needed. Returns card budget and owner holds. Only the owner can grant an extra attempt."
    )]
    async fn remediation_report(&self, Parameters(r): Parameters<Finding>) -> ToolCallResult {
        let mut r = r;
        if let Some(captain) = self.default_workspace_id {
            REVIEWS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .complete_wait(captain, &mut r);
        }
        self.context_call(r.session_id, "report", json!(r.report))
            .await
    }
    #[tool(
        description = "On direct Owner request to continue or revise, present options for a waiting or paused finding when can_update_brief=true. Read context_status first. Supply 2-3 choices including pause, explicit limits and risks in brief_locale. This updates Captain and Crew without granting any permission. The execution pause remains binding. Verify waiting=true. Never retry stale versions."
    )]
    async fn remediation_update_brief(
        &self,
        Parameters(r): Parameters<UpdateBrief>,
    ) -> ToolCallResult {
        self.context_call(
            r.session_id,
            "proposal",
            json!({"code":r.code,"version":r.version,"brief":r.brief}),
        )
        .await
    }
    #[tool(
        description = "Read remediation.items[].authority and execution, remediation.dependencies before dispatch or proposal, executor, measured context, busy state, latest checkpoint and environment (registered source vs checkout setup markers, no credentials)."
    )]
    async fn context_status(&self, Parameters(req): Parameters<SessionRef>) -> ToolCallResult {
        self.context_call(req.session_id, "status", json!({})).await
    }
    #[tool(description = "Read allowed executor targets and auto-compact settings.")]
    async fn context_policy(&self, Parameters(req): Parameters<SessionRef>) -> ToolCallResult {
        self.context_call(req.session_id, "policy", json!({})).await
    }
    #[tool(description = "Read recent handoff and compact summaries for this session.")]
    async fn context_checkpoints(&self, Parameters(req): Parameters<SessionRef>) -> ToolCallResult {
        self.context_call(req.session_id, "checkpoints", json!({}))
            .await
    }
    #[tool(description = "Preview a portable summary without changing the session.")]
    async fn context_preview(&self, Parameters(req): Parameters<Focus>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            "preview",
            json!({"focus":req.focus.unwrap_or_default()}),
        )
        .await
    }
    #[tool(description = "Compact now or defer until the running execution finishes.")]
    async fn context_compact(&self, Parameters(req): Parameters<Focus>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            "compact",
            json!({"focus":req.focus.unwrap_or_default()}),
        )
        .await
    }
    #[tool(
        description = "Stage a new Crew session with an allowed executor from context_policy. Send the next task via run_session_prompt using the returned session_id."
    )]
    async fn context_handoff(&self, Parameters(req): Parameters<Switch>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            match req.reason.as_deref().unwrap_or("phase") {
                "phase" => "captain-handoff",
                "quota" => "captain-quota",
                _ => return Self::err("Expected phase or quota", None),
            },
            json!({"focus":req.focus.unwrap_or_default(),"target":req.target}),
        )
        .await
    }
    #[tool(description = "Request owner confirmation to restore a checkpoint into a new session.")]
    async fn context_restore(&self, Parameters(req): Parameters<Restore>) -> ToolCallResult {
        self.context_call(
            req.session_id,
            "request-restore",
            json!({"checkpoint":req.checkpoint}),
        )
        .await
    }
}

#[cfg(test)]
mod review_tests {
    use super::*;

    #[test]
    fn repeated_status_keeps_authority_and_invalidates_on_change() {
        let mut d = StatusDigests::default();
        let a = Uuid::new_v4();
        let s = Uuid::new_v4();
        let mut v = json!({"captain_policy":{},"environment":["repo"],"remediation":{"history":[],"items":[{"version":3,"grant_once":false}]}});
        d.compact(a, s, &mut v);
        let mut dup = v.clone();
        d.compact(a, s, &mut dup);
        assert!(dup.get("captain_policy").is_none());
        assert_eq!(dup["remediation"]["items"], v["remediation"]["items"]);
        assert_eq!(dup["environment"], v["environment"]);
        d.compact(Uuid::new_v4(), s, &mut v);
        assert!(v.get("captain_policy").is_some());
        v["remediation"]["items"][0]["version"] = json!(4);
        d.compact(a, s, &mut v);
        assert!(v.get("captain_policy").is_some());
    }
    fn status(session: Uuid) -> Value {
        json!({"remediation":{"items":[{"phase":"reviewing","grant_session":session,
            "decision":"resume: check setup","paused":false,"grant_once":false,
            "local_remaining":null,"recovery":false,"code":"setup","version":69}]}})
    }
    fn report(session: Uuid) -> Finding {
        serde_json::from_value(
            json!({"session_id":session,"code":"setup","kind":"EXTERNAL_LIMIT",
            "evidence":"Missing isolated setup","brief":null}),
        )
        .unwrap()
    }

    #[test]
    fn captain_wait_uses_observed_version_and_preserves_explicit_values() {
        let (captain, session) = (Uuid::new_v4(), Uuid::new_v4());
        let mut snapshots = ReviewSnapshots::default();
        snapshots.observe(captain, session, &status(session));
        for (v, m) in [
            (None, None),
            (Some(69), None),
            (None, Some("waiting_external")),
        ] {
            let mut r = report(session);
            r.report.review_version = v;
            r.report.milestone = m.map(String::from);
            snapshots.complete_wait(captain, &mut r);
            assert_eq!(r.report.review_version, Some(69));
            assert_eq!(r.report.milestone.as_deref(), Some("waiting_external"));
        }
        let mut stopped = report(session);
        stopped.report.resolution=Some(serde_json::from_value(json!({"cause":"setup","next_step":"Use new source","wake_when":"Checkout restored"})).unwrap());
        snapshots.complete_wait(captain, &mut stopped);
        assert_eq!(stopped.report.review_version, Some(69));
        assert_eq!(stopped.report.milestone.as_deref(), Some("await_evidence"));
        let mut stale = report(session);
        stale.report.review_version = Some(68);
        snapshots.complete_wait(captain, &mut stale);
        assert_eq!(stale.report.review_version, Some(68));
        assert!(stale.report.milestone.is_none());
    }

    #[test]
    fn infer_only_non_executing_structured_reports() {
        let (captain, session) = (Uuid::new_v4(), Uuid::new_v4());
        let mut snapshots = ReviewSnapshots::default();
        snapshots.observe(captain, session, &status(session));
        for (code, expected) in [
            ("UNVERIFIED_RUNTIME", "setup_incomplete"),
            ("EXTERNAL_DEPENDENCY", "waiting_external"),
        ] {
            let mut r = report(session);
            r.report.proof = Some(api_types::remediation::Proof {
                checks: None,
                result: "not_run".into(),
                test: "runtime".into(),
                approach: "inspect metadata".into(),
                error_code: Some(code.into()),
            });
            snapshots.complete_wait(captain, &mut r);
            assert_eq!(r.report.review_version, Some(69));
            assert_eq!(r.report.milestone.as_deref(), Some(expected));
            r.report.review_version = None;
            r.report.milestone = Some("environment_ready".into());
            snapshots.complete_wait(captain, &mut r);
            assert!(r.report.review_version.is_none());
        }
    }

    #[test]
    fn wait_never_infers_authority_or_crosses_sessions() {
        let (captain, session) = (Uuid::new_v4(), Uuid::new_v4());
        let mut snapshots = ReviewSnapshots::default();
        snapshots.observe(captain, session, &status(session));
        let mut r = report(session);
        snapshots.complete_wait(Uuid::new_v4(), &mut r);
        assert!(r.report.review_version.is_none());
        let mut other = report(Uuid::new_v4());
        snapshots.complete_wait(captain, &mut other);
        assert!(other.report.review_version.is_none());
        for kind in ["PASS", "DESIGN_DECISION", "FIXABLE_BUG", "EVIDENCE_GAP"] {
            let mut r = report(session);
            r.report.kind = kind.into();
            snapshots.complete_wait(captain, &mut r);
            assert!(r.report.review_version.is_none() && r.report.milestone.is_none());
        }
        r.report.brief = Some(
            serde_json::from_value(json!({"locale":"en","title":"Access","options":[]})).unwrap(),
        );
        snapshots.complete_wait(captain, &mut r);
        assert!(r.report.review_version.is_none());
        r.report.brief = None;
        r.report.milestone = Some("scope_expansion".into());
        snapshots.complete_wait(captain, &mut r);
        assert!(r.report.review_version.is_none());
        let mut r = report(session);
        snapshots.0.values_mut().next().unwrap().1 -= REVIEW_TTL;
        snapshots.complete_wait(captain, &mut r);
        assert!(r.report.review_version.is_none());
        for (key, value) in [
            ("paused", json!(true)),
            ("grant_once", json!(true)),
            ("local_remaining", json!(1)),
            ("phase", json!("running")),
            ("decision", json!("design: review")),
            ("grant_session", json!(Uuid::new_v4())),
        ] {
            snapshots.observe(captain, session, &status(session));
            let mut invalid = status(session);
            invalid["remediation"]["items"][0][key] = value;
            snapshots.observe(captain, session, &invalid);
            snapshots.complete_wait(captain, &mut r);
            assert!(r.report.review_version.is_none());
        }
    }

    #[test]
    fn remediation_report_exposes_flat_shared_contract() {
        let tool = McpServer::global_mode_router()
            .list_all()
            .into_iter()
            .find(|t| t.name == "remediation_report")
            .unwrap();
        let schema = json!(tool.input_schema);
        for key in [
            "session_id",
            "code",
            "kind",
            "review_version",
            "milestone",
            "proof",
            "brief",
            "resolution",
            "baseline",
            "evidence",
        ] {
            assert!(schema["properties"][key].is_object(), "missing {key}");
        }
        assert!(schema["properties"]["report"].is_null());
    }

    #[tokio::test]
    async fn stateless_captain_calls_forward_a_bound_wait() {
        use axum::{
            Json, Router,
            routing::{get, post},
        };
        let (captain, session) = (Uuid::new_v4(), Uuid::new_v4());
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let path = format!("/api/sessions/{session}");
        let app = Router::new()
            .route(
                &path,
                get(move || async move {
                    Json(
                        json!({"success":true,"data":{"id":session,"workspace_id":Uuid::new_v4(),
                 "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}}),
                    )
                }),
            )
            .route(
                &format!("{path}/context"),
                post(move || async move { Json(json!({"success":true,"data":status(session)})) }),
            )
            .route(
                &format!("{path}/remediation"),
                post(move |Json(body): Json<Value>| {
                    let tx = tx.clone();
                    async move {
                        tx.send(body).await.unwrap();
                        Json(json!({"success":true,"data":{}}))
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = || McpServer::new_global_for_workspace(&url, Some(captain), true);
        let read = client()
            .context_status(Parameters(SessionRef {
                session_id: session,
            }))
            .await
            .unwrap();
        assert_ne!(read.is_error, Some(true), "{read:?}");
        let result = client()
            .remediation_report(Parameters(report(session)))
            .await
            .unwrap();
        assert_ne!(result.is_error, Some(true), "{result:?}");
        let body = rx.try_recv().unwrap();
        assert_eq!(body["review_version"], 69);
        assert_eq!(body["milestone"], "waiting_external");
        assert!(body["brief"].is_null());
        assert!(rx.try_recv().is_err());
        let saved = client()
            .remediation_await_evidence(Parameters(AwaitEvidence {
                dependency: None,
                session_id: session,
                code: "setup".into(),
                review_version: 69,
                cause: "isolation".into(),
                next_step: "Check independent ownership".into(),
                wake_when: "Ownership is established".into(),
                offline_review: None,
            }))
            .await
            .unwrap();
        assert_ne!(saved.is_error, Some(true));
        let body = rx.try_recv().unwrap();
        assert_eq!(body["resolution"]["cause"], "isolation");
        assert_eq!(body["resolution"]["wake_when"], "Ownership is established");
        assert_eq!(body["milestone"], "await_evidence");
        assert_eq!(body["review_version"], 69);
        assert!(body["brief"].is_null());
        let mut args = json!({"session_id":session,"code":"fixture","review_version":69,"kind":"DESIGN_DECISION","milestone":"scope_expansion","evidence":"New isolated local fixture","baseline":null,"brief":{"locale":"vi","title":"Môi trường riêng","options":[{"id":null,"label":"Tạo bản thử","action":"resume","scope":"Chỉ dùng DB tạm"},{"action":"pause","label":"Tạm dừng"}]}});
        for explicit in [false, true] {
            if explicit {
                args["resolution"] = json!({"cause":"permission","next_step":"Create an isolated fixture","wake_when":"Owner approves local scope"});
            }
            let input: Finding = serde_json::from_value(args.clone()).unwrap();
            let reply = client()
                .remediation_report(Parameters(input))
                .await
                .unwrap();
            assert_ne!(reply.is_error, Some(true));
            let posted = rx.try_recv().unwrap();
            assert_eq!(posted["brief"]["options"][0]["scope"], "Chỉ dùng DB tạm");
            assert_eq!(posted["resolution"]["cause"], args["resolution"]["cause"]);
            assert_eq!(posted["review_version"], 69);
            assert!(posted.get("session_id").is_none());
        }
        args["resolution"]["unexpected"] = json!(true);
        assert!(serde_json::from_value::<Finding>(args).is_err());
        server.abort();
    }
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct DelegateTask {
    session_id: Uuid,
    turn_id: Uuid,
    /// Canonical task key resolved from the Owner's natural-language instruction and current context.
    card: String,
    goal: api_types::remediation::TaskGoal,
}

#[tool_router(router=delegation_router,vis="pub")]
impl McpServer {
    #[tool(
        description = "Only during a direct Owner assignment with an owner-turn marker. Interpret the message in context and propose one narrow task goal for independent verification. Never use quotes, attachments, ticks, questions, denials, ambiguous, mixed or higher-risk requests. Re-read context_status after success. Never retry a refused turn."
    )]
    async fn delegate_task(&self, Parameters(p): Parameters<DelegateTask>) -> ToolCallResult {
        let Some(workspace) = self.default_workspace_id else {
            return Self::err("Project Captain required", None);
        };
        let url = self.url(&format!(
            "/api/sessions/{}/remediation/delegate",
            p.session_id
        ));
        match self
            .send_json::<Value>(self.client.post(url).json(
                &json!({"workspace":workspace,"turn_id":p.turn_id,"card":p.card,"goal":p.goal}),
            ))
            .await
        {
            Ok(v) => Self::success_compact(&v),
            Err(e) => Ok(Self::tool_error(e)),
        }
    }
}
