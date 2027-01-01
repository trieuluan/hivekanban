use std::sync::Arc;

use dashmap::DashMap;
use executors::logs::{ContextBreakdown, ContextCategoryMetric};
use serde_json::Value;
use uuid::Uuid;

/// Upstream target registered for a single agent execution & provider slot.
#[derive(Debug, Clone)]
pub struct LlmProxyRoute {
    pub session_id: Uuid,
    pub upstream_base_url: String,
    pub upstream_label: String,
    pub helper_route: Option<String>,
}

/// Usage metrics extracted from an upstream LLM response (JSON or SSE).
#[derive(Debug, Default, Clone)]
pub struct ResponseUsageSnapshot {
    pub model: Option<String>,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub cache_read_tokens: u32,
    pub cache_in_input: bool,
    pub cache_creation_tokens: u32,
    pub has_usage: bool,
    pub input_seen: bool,
    pub output_seen: bool,
    pub cost_usd: Option<f64>,
    pub billed_usd: Option<f64>,
    pub reasoning: u32,
    pub one_hour: u32,
}

impl ResponseUsageSnapshot {
    // OpenAI and Gemini include cache in input. Anthropic reports it separately.
    pub(crate) fn uncached_input(&self) -> u32 {
        if self.cache_in_input {
            self.input_tokens
                .saturating_sub(self.cache_read_tokens)
                .saturating_sub(self.cache_creation_tokens)
        } else {
            self.input_tokens
        }
    }

    pub fn missing_usage(&self) -> bool {
        !self.has_usage || (self.prompt_tokens() == 0 && self.output_tokens == 0)
    }

    fn prompt_tokens(&self) -> u32 {
        if self.cache_in_input {
            self.input_tokens
        } else {
            self.input_tokens
                .saturating_add(self.cache_read_tokens)
                .saturating_add(self.cache_creation_tokens)
        }
    }
}

/// Stateful incremental extractor for SSE / JSON responses across Anthropic,
/// OpenAI (Chat Completions & Responses), and Gemini formats.
#[derive(Debug, Default)]
pub struct SseUsageExtractor {
    line_buf: String,
    pub snapshot: ResponseUsageSnapshot,
}

impl SseUsageExtractor {
    pub fn push_bytes(&mut self, chunk: &[u8]) {
        let text = String::from_utf8_lossy(chunk);
        self.line_buf.push_str(&text);
        while let Some(pos) = self.line_buf.find('\n') {
            let line = self.line_buf[..pos].trim().to_string();
            self.line_buf.drain(..=pos);
            self.process_line(&line);
        }
    }

    pub fn finish(&mut self) {
        let rest = self.line_buf.trim().to_string();
        self.line_buf.clear();
        if !rest.is_empty() {
            self.process_line(&rest);
        }
    }

    fn process_line(&mut self, line: &str) {
        if line.is_empty() || line.starts_with(':') || line.starts_with("event:") {
            return;
        }
        let json_str = line.strip_prefix("data:").map(str::trim).unwrap_or(line);
        if json_str == "[DONE]" || !json_str.starts_with('{') {
            return;
        }
        let Ok(val) = serde_json::from_str::<Value>(json_str) else {
            return;
        };
        self.extract_from_json(&val);
    }

    fn extract_from_json(&mut self, val: &Value) {
        if let Some(cost) = val
            .pointer("/usage/cost_usd")
            .or_else(|| val.get("cost_usd"))
            .or_else(|| val.pointer("/response/usage/cost_usd"))
            .and_then(Value::as_f64)
            .filter(|n| *n >= 0.0)
        {
            self.snapshot.cost_usd = Some(cost);
        }
        // An explicitly billed amount is distinct from a provider list estimate.
        let usage = val
            .pointer("/response/usage")
            .or_else(|| val.get("usage"))
            .or_else(|| val.pointer("/message/usage"));
        if let Some(u) = usage {
            if let Some(n) = u
                .get("billed_cost_usd")
                .and_then(Value::as_f64)
                .filter(|v| *v >= 0.)
            {
                self.snapshot.billed_usd = Some(n);
            }
            if let Some(n) = u
                .pointer("/completion_tokens_details/reasoning_tokens")
                .or_else(|| u.pointer("/output_tokens_details/reasoning_tokens"))
                .and_then(Value::as_u64)
            {
                self.snapshot.reasoning = n as u32;
            }
            if let Some(n) = u
                .pointer("/cache_creation/ephemeral_1h_input_tokens")
                .or_else(|| u.get("cache_creation_1h_input_tokens"))
                .and_then(Value::as_u64)
            {
                self.snapshot.one_hour = n as u32;
            }
            if let Some(n) = u
                .pointer("/prompt_tokens_details/cache_creation_tokens")
                .and_then(Value::as_u64)
            {
                self.snapshot.cache_creation_tokens = n as u32;
                self.snapshot.cache_in_input = true;
            }
        }
        if val["done"] == true
            && let (Some(input), Some(output)) = (
                val["prompt_eval_count"].as_u64(),
                val["eval_count"].as_u64(),
            )
        {
            self.snapshot.input_seen = true;
            self.snapshot.output_seen = true;
            self.snapshot.has_usage = true;
            self.snapshot.input_tokens = input as u32;
            self.snapshot.output_tokens = output as u32;
            self.snapshot.cache_read_tokens =
                val["prompt_eval_cached_count"].as_u64().unwrap_or(0) as u32;
            self.snapshot.cache_in_input = true;
        }
        // Model name (top-level, message.model, response.model, or modelVersion)
        if self.snapshot.model.is_none() {
            let model = val
                .get("model")
                .or_else(|| val.pointer("/message/model"))
                .or_else(|| val.pointer("/response/model"))
                .or_else(|| val.get("modelVersion"))
                .or_else(|| val.pointer("/response/modelVersion"))
                .and_then(|v| v.as_str())
                .map(str::to_string);
            if model.is_some() {
                self.snapshot.model = model;
            }
        }

        // 1. Anthropic `message_start` (`message.usage`) or non-streaming `usage`
        if let Some(usage) = val
            .pointer("/message/usage")
            .or_else(|| val.get("usage"))
            .filter(|u| u.get("input_tokens").is_some() || u.get("prompt_tokens").is_some())
        {
            if let Some(n) = usage
                .get("input_tokens")
                .or_else(|| usage.get("prompt_tokens"))
                .and_then(|v| v.as_u64())
            {
                self.snapshot.input_seen = true;
                self.snapshot.input_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
            if let Some(n) = usage
                .get("output_tokens")
                .or_else(|| usage.get("completion_tokens"))
                .and_then(|v| v.as_u64())
            {
                self.snapshot.output_seen = true;
                self.snapshot.output_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
            if let Some(n) = usage
                .get("cache_read_input_tokens")
                .or_else(|| usage.pointer("/prompt_tokens_details/cached_tokens"))
                .or_else(|| usage.pointer("/input_tokens_details/cached_tokens"))
                .and_then(|v| v.as_u64())
            {
                self.snapshot.cache_in_input = usage.get("cache_read_input_tokens").is_none();
                self.snapshot.cache_read_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
            if let Some(n) = usage
                .get("cache_creation_input_tokens")
                .and_then(|v| v.as_u64())
            {
                self.snapshot.cache_creation_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
        }

        // 2. Anthropic `message_delta` (only `usage.output_tokens`)
        if val.get("type").and_then(|v| v.as_str()) == Some("message_delta")
            && let Some(out) = val.pointer("/usage/output_tokens").and_then(|v| v.as_u64())
        {
            self.snapshot.output_seen = true;
            self.snapshot.output_tokens = out as u32;
            self.snapshot.has_usage = true;
        }

        // 3. OpenAI Responses API (`response.completed` -> `response.usage`)
        if let Some(usage) = val.pointer("/response/usage") {
            if let Some(n) = usage.get("input_tokens").and_then(|v| v.as_u64()) {
                self.snapshot.input_seen = true;
                self.snapshot.input_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
            if let Some(n) = usage.get("output_tokens").and_then(|v| v.as_u64()) {
                self.snapshot.output_seen = true;
                self.snapshot.output_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
            if let Some(n) = usage
                .pointer("/input_tokens_details/cached_tokens")
                .and_then(|v| v.as_u64())
            {
                self.snapshot.cache_in_input = true;
                self.snapshot.cache_read_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
        }

        // 4. Google Gemini (`usageMetadata`)
        if let Some(meta) = val
            .get("usageMetadata")
            .or_else(|| val.pointer("/response/usageMetadata"))
        {
            if let Some(n) = meta.get("promptTokenCount").and_then(|v| v.as_u64()) {
                self.snapshot.input_seen = true;
                self.snapshot.input_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
            if let Some(n) = meta.get("candidatesTokenCount").and_then(|v| v.as_u64()) {
                self.snapshot.reasoning =
                    meta["thoughtsTokenCount"].as_u64().unwrap_or_default() as u32;
                self.snapshot.output_seen = true;
                self.snapshot.output_tokens = (n as u32).saturating_add(self.snapshot.reasoning);
                self.snapshot.has_usage = true;
            }
            if let Some(n) = meta.get("cachedContentTokenCount").and_then(|v| v.as_u64()) {
                self.snapshot.cache_in_input = true;
                self.snapshot.cache_read_tokens = n as u32;
                self.snapshot.has_usage = true;
            }
        }
    }
}

/// Routing decision for a live execution, independent of later settings edits.
#[derive(Debug, Clone, Default)]
pub struct LaunchRoute {
    pub build_hints: Arc<std::sync::OnceLock<executors::env::BuildHints>>,
    /// Resolved once at launch, independent of the selected model or combo.
    pub crew_task: Option<&'static str>,
    pub hive_router: bool,
    pub combo: Option<String>,
    pub configured_model: Option<String>,
}

impl LaunchRoute {
    pub fn set_crew_task(&mut self, planning: bool, review: bool, phase: Option<&str>) {
        self.crew_task = match (planning, review, phase) {
            (true, _, _) => Some("planning"),
            (_, true, _) | (_, _, Some("qa")) => Some("review"),
            (_, _, Some("implementation")) => Some("coding"),
            _ => None,
        };
    }

    pub fn routed(model: Option<String>, catalog: Option<&[String]>) -> Self {
        let mut route = Self {
            hive_router: true,
            ..Self::default()
        };
        if let (Some(name), Some(names)) = (model, catalog) {
            if names.contains(&name) {
                route.combo = Some(name);
            } else {
                route.configured_model = Some(name);
            }
        }
        route
    }
}

#[test]
fn live_route_prefers_execution_mode_over_phase() {
    let mut route = LaunchRoute::default();
    for (planning, review, phase, expected) in [
        (true, false, Some("implementation"), Some("planning")),
        (false, true, None, Some("review")),
        (false, false, Some("qa"), Some("review")),
        (false, false, Some("implementation"), Some("coding")),
        (false, false, None, None),
    ] {
        route.set_crew_task(planning, review, phase);
        assert_eq!(route.crew_task, expected);
    }
}

#[test]
fn live_route_uses_only_catalog_combos() {
    let catalog = vec!["custom".to_string()];
    assert!(!LaunchRoute::default().hive_router);
    assert!(
        LaunchRoute::routed(Some("custom".into()), Some(&catalog))
            .configured_model
            .is_none()
    );
    assert_eq!(
        LaunchRoute::routed(Some("native".into()), Some(&catalog))
            .configured_model
            .as_deref(),
        Some("native")
    );
    assert_eq!(
        LaunchRoute::routed(Some("custom".into()), Some(&catalog))
            .combo
            .as_deref(),
        Some("custom")
    );
    assert!(
        LaunchRoute::routed(Some("reviewer".into()), Some(&catalog))
            .combo
            .is_none()
    );
    assert!(
        LaunchRoute::routed(Some("custom".into()), None)
            .combo
            .is_none()
    );
}

/// Shared registry for live LLM proxy routing and per-session context breakdown telemetry.
#[derive(Debug, Default, Clone)]
pub struct LlmInspector {
    requests: Arc<DashMap<Uuid, (Uuid, Inference)>>,
    pub live_launches: Arc<DashMap<Uuid, LaunchRoute>>,
    /// Key: (execution_id, provider_slot) where provider_slot is "anthropic" | "openai" | "gemini"
    routes: Arc<DashMap<(Uuid, String), LlmProxyRoute>>,
    /// Key: session_id
    telemetry: Arc<DashMap<Uuid, ContextBreakdown>>,
    /// Key: session_id -> upstream 9router returned 400 context_length_exceeded
    overflow_sessions: Arc<DashMap<Uuid, bool>>,
    /// Key: session_id -> last time HiveKanban triggered auto-compact (cooldown guard)
    last_auto_compact: Arc<DashMap<Uuid, std::time::Instant>>,
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct Inference {
    pub since: chrono::DateTime<chrono::Utc>,
    pub receiving: bool,
}

/// One guard per primary request, including the response stream. Drop also
/// runs on cancellation, failed upstream connections and consumer disconnect.
pub struct ActiveInference {
    inspector: LlmInspector,
    request: Uuid,
}
impl ActiveInference {
    pub fn first_chunk(&self) {
        if let Some(mut item) = self.inspector.requests.get_mut(&self.request) {
            item.value_mut().1.receiving = true;
        }
    }
}
impl Drop for ActiveInference {
    fn drop(&mut self) {
        self.inspector.requests.remove(&self.request);
    }
}

impl LlmInspector {
    pub fn start_inference(&self, execution: Uuid) -> ActiveInference {
        let request = Uuid::new_v4();
        self.requests.insert(
            request,
            (
                execution,
                Inference {
                    since: chrono::Utc::now(),
                    receiving: false,
                },
            ),
        );
        ActiveInference {
            inspector: self.clone(),
            request,
        }
    }

    pub fn current_inference(&self, execution: Uuid) -> Option<Inference> {
        self.requests
            .iter()
            .filter_map(|r| (r.value().0 == execution).then_some(r.value().1))
            .min_by_key(|a| a.since)
    }

    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_route(
        &self,
        execution_id: Uuid,
        provider_slot: impl Into<String>,
        session_id: Uuid,
        upstream_base_url: impl Into<String>,
        upstream_label: impl Into<String>,
    ) {
        self.routes.insert(
            (execution_id, provider_slot.into()),
            LlmProxyRoute {
                session_id,
                upstream_base_url: upstream_base_url.into(),
                upstream_label: upstream_label.into(),
                helper_route: None,
            },
        );
    }

    /// Snapshot Claude's actual helper alias before spawning the process.
    /// A shared policy is ambiguous and must remain eligible as primary.
    pub fn set_helper_route(&self, execution: Uuid, slot: &str, primary: &str, helper: &str) {
        if let Some(mut route) = self.routes.get_mut(&(execution, slot.to_owned())) {
            let policy = |s: &str| s.split('~').next().unwrap_or_default().to_owned();
            route.helper_route = (route.upstream_label == "9router"
                && !primary.is_empty()
                && !helper.is_empty()
                && policy(primary) != policy(helper))
            .then(|| helper.to_owned());
        }
    }

    pub fn unregister_execution(&self, execution_id: Uuid) {
        self.routes
            .retain(|(exec_id, _), _| *exec_id != execution_id);
    }

    pub fn get_route(&self, execution_id: Uuid, provider_slot: &str) -> Option<LlmProxyRoute> {
        self.routes
            .get(&(execution_id, provider_slot.to_string()))
            .map(|entry| entry.value().clone())
    }

    pub fn get_session_telemetry(&self, session_id: Uuid) -> Option<ContextBreakdown> {
        self.telemetry
            .get(&session_id)
            .map(|entry| entry.value().clone())
    }

    /// Seed the in-memory telemetry cache from persisted storage if not already loaded.
    pub fn seed_session_telemetry(&self, session_id: Uuid, breakdown: ContextBreakdown) {
        self.telemetry.entry(session_id).or_insert(breakdown);
    }

    pub fn mark_context_overflow(&self, session_id: Uuid) {
        self.overflow_sessions.insert(session_id, true);
    }

    pub fn record_cli_usage(&self, id: Uuid, usage: executors::logs::TokenUsageInfo) {
        if usage.model_context_window == 0 || usage.total_tokens == 0 {
            return;
        }
        let cli = ContextBreakdown {
            auxiliary: None,
            proxy_request: None,
            requested_model: None,
            fallback_combo: None,
            fallback_reason: None,
            previous_model: None,
            source: "cli".into(),
            categories: vec![],
            payload_tokens: usage.total_tokens,
            model: usage.model,
            upstream: None,
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            cache_read_tokens: usage.cache_read_tokens,
            cache_creation_tokens: usage.cache_creation_tokens,
            model_context_window: Some(usage.model_context_window),
        };
        self.telemetry
            .entry(id)
            .and_modify(|entry| {
                if entry.upstream.as_deref() != Some("9router") {
                    *entry = cli.clone();
                }
            })
            .or_insert(cli);
    }

    /// Returns `Some(reason)` when a measured session has hit the configured threshold of its
    /// effective context window or returned a 400 context-overflow error, subject to
    /// a 60s cooldown so auto-compact cannot loop.
    pub fn take_auto_compact_reason(&self, session_id: Uuid) -> Option<String> {
        self.take_auto_compact_reason_at(
            session_id,
            super::captain_policy::Policy::current().threshold,
        )
    }
    pub(super) fn take_auto_compact_reason_at(
        &self,
        session_id: Uuid,
        threshold: u8,
    ) -> Option<String> {
        if let Some(last) = self.last_auto_compact.get(&session_id)
            && last.value().elapsed() < std::time::Duration::from_secs(60)
        {
            return None;
        }
        if self.overflow_sessions.remove(&session_id).is_some() {
            self.last_auto_compact
                .insert(session_id, std::time::Instant::now());
            return Some("400".to_string());
        }
        let telemetry = self.telemetry.get(&session_id)?;
        if telemetry.source != "cli" && telemetry.upstream.as_deref() != Some("9router") {
            return None;
        }
        let window = telemetry.model_context_window?;
        if window == 0 || telemetry.payload_tokens == 0 {
            return None;
        }
        let pct = (telemetry.payload_tokens as u64 * 100) / (window as u64);
        if pct >= u64::from(threshold) {
            self.last_auto_compact
                .insert(session_id, std::time::Instant::now());
            return Some(format!("{pct}%"));
        }
        None
    }

    /// Record the resolved upstream model and/or context window from response
    /// headers (e.g. `x-9router-model`, `x-9router-context-window`) so combo
    /// fallbacks update telemetry immediately.
    pub fn record_upstream_model_headers(
        &self,
        session_id: Uuid,
        request: &str,
        model: Option<String>,
        context_window: Option<u32>,
        fallback: Option<String>,
        fallback_reason: Option<String>,
    ) {
        if let Some(mut current) = self.telemetry.get_mut(&session_id)
            && current.proxy_request.as_deref() == Some(request)
            && current.upstream.as_deref() == Some("9router")
        {
            // A response owns the whole tuple. Never carry limits across models.
            if model != current.model {
                current.previous_model = current.model.take();
                current.payload_tokens = 0;
            }
            current.model = model;
            current.model_context_window = context_window.filter(|&w| w > 0);
            current.fallback_combo = fallback;
            current.fallback_reason = fallback_reason;
        }
    }

    /// Analyze an outgoing LLM request JSON body and update the session's context breakdown.
    pub fn inspect_request_payload(
        &self,
        session_id: Uuid,
        path: &str,
        body: &[u8],
        upstream_label: &str,
        request: &str,
        helper_route: Option<&str>,
    ) -> bool {
        let Ok(json) = serde_json::from_slice::<Value>(body) else {
            return false;
        };
        if upstream_label == "9router"
            && let Some(helper) = helper_route
            && json.get("model").and_then(Value::as_str).is_some_and(|id| {
                id == helper
                    || helper
                        .split_once('~')
                        .is_some_and(|(policy, _)| id == policy)
            })
        {
            return true;
        }
        let mut breakdown = analyze_payload(path, &json);
        // Never use rough character-based estimates for context %; wait for real upstream usage.
        breakdown.payload_tokens = 0;
        breakdown.upstream = Some(upstream_label.to_string());
        let routed = upstream_label == "9router";
        if routed {
            breakdown.requested_model = breakdown.model.take();
            breakdown.proxy_request = Some(request.to_owned());
        } else {
            breakdown.model_context_window = breakdown.model.as_deref().map(infer_context_window);
        }
        self.telemetry
            .entry(session_id)
            .and_modify(|existing| {
                breakdown.auxiliary = existing.auxiliary.take();
                breakdown.input_tokens = existing.input_tokens;
                breakdown.output_tokens = existing.output_tokens;
                breakdown.cache_read_tokens = existing.cache_read_tokens;
                breakdown.cache_creation_tokens = existing.cache_creation_tokens;
                if !routed || existing.requested_model == breakdown.requested_model {
                    breakdown.payload_tokens = existing.payload_tokens;
                }
                // Keep the last confirmed selection while the same route is pending.
                if routed
                    && existing.requested_model.is_some()
                    && existing.requested_model == breakdown.requested_model
                {
                    breakdown.model.clone_from(&existing.model);
                    breakdown
                        .previous_model
                        .clone_from(&existing.previous_model);
                    breakdown
                        .fallback_combo
                        .clone_from(&existing.fallback_combo);
                    breakdown
                        .fallback_reason
                        .clone_from(&existing.fallback_reason);
                    breakdown.model_context_window = existing.model_context_window;
                }
                *existing = breakdown.clone();
            })
            .or_insert(breakdown);
        false
    }

    /// Aggregate completed helpers separately, even if a stream spans multiple primary turns.
    pub fn record_auxiliary(
        &self,
        id: Uuid,
        requested: &str,
        model: Option<String>,
        usage: &ResponseUsageSnapshot,
    ) {
        let mut current = self.telemetry.entry(id).or_insert_with(|| {
            let mut empty = analyze_payload("", &Value::Null);
            empty.upstream = Some("9router".into());
            empty
        });
        let aux = current
            .auxiliary
            .get_or_insert_with(|| executors::logs::AuxiliaryUsage {
                requested_model: String::new(),
                model: None,
                requests: 0,
                missing_usage: 0,
                input_tokens: 0,
                output_tokens: 0,
            });
        aux.requested_model = requested.to_owned();
        aux.model = model;
        aux.requests = aux.requests.saturating_add(1);
        if usage.missing_usage() {
            aux.missing_usage = aux.missing_usage.saturating_add(1);
        }
        aux.input_tokens = aux.input_tokens.saturating_add(usage.prompt_tokens());
        aux.output_tokens = aux.output_tokens.saturating_add(usage.output_tokens);
    }

    /// Accumulate response usage metrics (tokens & model) for the session.
    pub fn record_response_usage(
        &self,
        session_id: Uuid,
        request: &str,
        usage: ResponseUsageSnapshot,
    ) {
        if !usage.has_usage && usage.model.is_none() {
            return;
        }
        let uncached = usage.uncached_input();
        self.telemetry
            .entry(session_id)
            .and_modify(|existing| {
                let routed = existing.upstream.as_deref() == Some("9router");
                let current = !routed || existing.proxy_request.as_deref() == Some(request);
                // SSE may echo an alias or strip the provider prefix.
                if !routed && let Some(ref model) = usage.model {
                    existing.model = Some(model.clone());
                    existing.model_context_window = Some(infer_context_window(model));
                }
                if usage.has_usage {
                    let prompt_tokens = usage.prompt_tokens();
                    if current && prompt_tokens > 0 {
                        existing.payload_tokens = prompt_tokens;
                    }
                    existing.input_tokens =
                        Some(existing.input_tokens.unwrap_or(0).saturating_add(uncached));
                    existing.output_tokens = Some(
                        existing
                            .output_tokens
                            .unwrap_or(0)
                            .saturating_add(usage.output_tokens),
                    );
                    existing.cache_read_tokens = Some(
                        existing
                            .cache_read_tokens
                            .unwrap_or(0)
                            .saturating_add(usage.cache_read_tokens),
                    );
                    if usage.cache_creation_tokens > 0 {
                        existing.cache_creation_tokens = Some(
                            existing
                                .cache_creation_tokens
                                .unwrap_or(0)
                                .saturating_add(usage.cache_creation_tokens),
                        );
                    }
                }
            })
            .or_insert_with(|| ContextBreakdown {
                auxiliary: None,
                proxy_request: None,
                requested_model: None,
                fallback_combo: None,
                fallback_reason: None,
                previous_model: None,
                source: "proxy".to_string(),
                categories: Vec::new(),
                payload_tokens: if usage.has_usage {
                    usage.prompt_tokens()
                } else {
                    0
                },
                model_context_window: usage.model.as_deref().map(infer_context_window),
                model: usage.model,
                upstream: None,
                input_tokens: usage.has_usage.then_some(uncached),
                output_tokens: usage.has_usage.then_some(usage.output_tokens),
                cache_read_tokens: usage.has_usage.then_some(usage.cache_read_tokens),
                cache_creation_tokens: (usage.has_usage && usage.cache_creation_tokens > 0)
                    .then_some(usage.cache_creation_tokens),
            });
    }
}

#[derive(Default)]
struct CategoryAccumulator {
    messages: u32,
    mcp_tools: u32,
    mcp_tools_count: u32,
    system_tools: u32,
    system_tools_count: u32,
    deferred_tools_count: u32,
    system_prompt: u32,
    skills: u32,
    skills_count: u32,
    memory_files: u32,
    memory_files_count: u32,
    mcp_instructions: u32,
    custom_agents: u32,
    custom_agents_count: u32,
}

impl CategoryAccumulator {
    fn into_categories(self) -> (Vec<ContextCategoryMetric>, u32) {
        let mut out = Vec::new();
        let mut push = |key: &str, tokens: u32, count: Option<u32>| {
            if tokens > 0 || count.is_some_and(|c| c > 0) {
                out.push(ContextCategoryMetric {
                    key: key.to_string(),
                    tokens,
                    count,
                });
            }
        };

        push("messages", self.messages, None);
        push(
            "mcp_tools",
            self.mcp_tools,
            (self.mcp_tools_count > 0).then_some(self.mcp_tools_count),
        );
        push(
            "system_tools",
            self.system_tools,
            (self.system_tools_count > 0).then_some(self.system_tools_count),
        );
        push("system_prompt", self.system_prompt, None);
        push(
            "skills",
            self.skills,
            (self.skills_count > 0).then_some(self.skills_count),
        );
        push(
            "memory_files",
            self.memory_files,
            (self.memory_files_count > 0).then_some(self.memory_files_count),
        );
        push("mcp_instructions", self.mcp_instructions, None);
        push(
            "custom_agents",
            self.custom_agents,
            (self.custom_agents_count > 0).then_some(self.custom_agents_count),
        );
        if self.deferred_tools_count > 0 {
            push("deferred_tools", 0, Some(self.deferred_tools_count));
        }

        let total = out.iter().map(|c| c.tokens).sum();
        (out, total)
    }

    fn classify_system_text(&mut self, text: &str) {
        if text.trim().is_empty() {
            return;
        }
        // Scan well-known embedded blocks first (<available_skills>, <claudeMd>, etc.)
        let mut remaining_tokens = estimate_text_tokens(text);

        if let Some((skills_toks, skills_cnt)) = extract_skills_block(text) {
            self.skills = self.skills.saturating_add(skills_toks);
            self.skills_count = self.skills_count.saturating_add(skills_cnt);
            remaining_tokens = remaining_tokens.saturating_sub(skills_toks);
        }
        if let Some((mem_toks, mem_cnt)) = extract_memory_block(text) {
            self.memory_files = self.memory_files.saturating_add(mem_toks);
            self.memory_files_count = self.memory_files_count.saturating_add(mem_cnt);
            remaining_tokens = remaining_tokens.saturating_sub(mem_toks);
        }
        if let Some(mcp_inst_toks) = extract_mcp_instructions_block(text) {
            self.mcp_instructions = self.mcp_instructions.saturating_add(mcp_inst_toks);
            remaining_tokens = remaining_tokens.saturating_sub(mcp_inst_toks);
        }
        if let Some((agents_toks, agents_cnt)) = extract_agents_block(text) {
            self.custom_agents = self.custom_agents.saturating_add(agents_toks);
            self.custom_agents_count = self.custom_agents_count.saturating_add(agents_cnt);
            remaining_tokens = remaining_tokens.saturating_sub(agents_toks);
        }

        self.system_prompt = self.system_prompt.saturating_add(remaining_tokens);
    }

    fn classify_message_value(&mut self, msg: &Value) {
        let total = estimate_json_tokens(msg);
        // Claude Code / Codex often inject <claudeMd>, <available_skills>, or <system-reminder>
        // inside early user messages. Extract memory/skills tokens from text fields if present.
        let mut extracted = 0u32;
        if let Some(text) = collect_text_preview(msg) {
            if let Some((mem_toks, mem_cnt)) = extract_memory_block(&text) {
                self.memory_files = self.memory_files.saturating_add(mem_toks);
                self.memory_files_count = self.memory_files_count.saturating_add(mem_cnt);
                extracted = extracted.saturating_add(mem_toks);
            }
            if let Some((skills_toks, skills_cnt)) = extract_skills_block(&text) {
                self.skills = self.skills.saturating_add(skills_toks);
                self.skills_count = self.skills_count.saturating_add(skills_cnt);
                extracted = extracted.saturating_add(skills_toks);
            }
        }
        self.messages = self
            .messages
            .saturating_add(total.saturating_sub(extracted));
    }

    fn classify_tool(&mut self, tool: &Value) {
        let name = tool
            .get("name")
            .or_else(|| tool.pointer("/function/name"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let deferred = tool
            .get("defer_loading")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if deferred {
            self.deferred_tools_count = self.deferred_tools_count.saturating_add(1);
            return;
        }
        let tokens = estimate_json_tokens(tool);
        let is_mcp =
            name.starts_with("mcp__") || tool.get("type").and_then(|v| v.as_str()) == Some("mcp");
        if is_mcp {
            self.mcp_tools = self.mcp_tools.saturating_add(tokens);
            self.mcp_tools_count = self.mcp_tools_count.saturating_add(1);
        } else {
            self.system_tools = self.system_tools.saturating_add(tokens);
            self.system_tools_count = self.system_tools_count.saturating_add(1);
        }
    }
}

/// Analyze an outgoing LLM API JSON payload (Anthropic, OpenAI Chat/Responses, or Gemini).
pub fn analyze_payload(path: &str, json: &Value) -> ContextBreakdown {
    let mut acc = CategoryAccumulator::default();
    let model = json
        .get("model")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    // 1. Tools array (Anthropic, OpenAI Chat, OpenAI Responses, Gemini functionDeclarations)
    if let Some(tools) = json.get("tools").and_then(|v| v.as_array()) {
        for tool in tools {
            if let Some(decls) = tool.get("functionDeclarations").and_then(|v| v.as_array()) {
                for decl in decls {
                    acc.classify_tool(decl);
                }
            } else {
                acc.classify_tool(tool);
            }
        }
    }

    // 2. System / Instructions
    if let Some(system) = json.get("system") {
        classify_system_value(&mut acc, system);
    }
    if let Some(instructions) = json.get("instructions") {
        classify_system_value(&mut acc, instructions);
    }
    if let Some(sys_inst) = json
        .get("systemInstruction")
        .or_else(|| json.get("system_instruction"))
    {
        classify_system_value(&mut acc, sys_inst);
    }

    // 3. Messages / Input / Contents
    if let Some(messages) = json.get("messages").and_then(|v| v.as_array()) {
        for msg in messages {
            let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("");
            if role == "system" || role == "developer" {
                classify_system_value(&mut acc, msg.get("content").unwrap_or(msg));
            } else {
                acc.classify_message_value(msg);
            }
        }
    }
    if let Some(input) = json.get("input") {
        if let Some(arr) = input.as_array() {
            for item in arr {
                let role = item.get("role").and_then(|v| v.as_str()).unwrap_or("");
                if role == "system" || role == "developer" {
                    classify_system_value(&mut acc, item.get("content").unwrap_or(item));
                } else {
                    acc.classify_message_value(item);
                }
            }
        } else {
            acc.classify_message_value(input);
        }
    }
    if let Some(contents) = json.get("contents").and_then(|v| v.as_array()) {
        for item in contents {
            acc.classify_message_value(item);
        }
    }

    let (categories, payload_tokens) = acc.into_categories();
    let _ = path;

    ContextBreakdown {
        auxiliary: None,
        proxy_request: None,
        requested_model: None,
        fallback_combo: None,
        fallback_reason: None,
        previous_model: None,
        source: "proxy".to_string(),
        categories,
        payload_tokens,
        model,
        upstream: None,
        input_tokens: None,
        output_tokens: None,
        cache_read_tokens: None,
        cache_creation_tokens: None,
        model_context_window: None,
    }
}

fn classify_system_value(acc: &mut CategoryAccumulator, val: &Value) {
    match val {
        Value::String(s) => acc.classify_system_text(s),
        Value::Array(items) => {
            for item in items {
                if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                    acc.classify_system_text(text);
                } else {
                    acc.classify_system_text(&item.to_string());
                }
            }
        }
        Value::Object(map) => {
            if let Some(parts) = map.get("parts").and_then(|v| v.as_array()) {
                for part in parts {
                    if let Some(text) = part.get("text").and_then(|v| v.as_str()) {
                        acc.classify_system_text(text);
                    } else {
                        acc.classify_system_text(&part.to_string());
                    }
                }
            } else if let Some(text) = map.get("text").and_then(|v| v.as_str()) {
                acc.classify_system_text(text);
            } else {
                acc.classify_system_text(&val.to_string());
            }
        }
        _ => {}
    }
}

fn collect_text_preview(val: &Value) -> Option<String> {
    let mut out = String::new();
    collect_text_recursive(val, &mut out);
    (!out.is_empty()).then_some(out)
}

fn collect_text_recursive(val: &Value, out: &mut String) {
    match val {
        Value::String(s) => {
            if s.len() < 200_000 {
                out.push_str(s);
                out.push('\n');
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_text_recursive(item, out);
            }
        }
        Value::Object(map) => {
            // Skip base64 image payloads
            if map.get("type").and_then(|v| v.as_str()) == Some("base64")
                || map.contains_key("inlineData")
            {
                return;
            }
            for (k, v) in map {
                if k == "data" && v.as_str().is_some_and(|s| s.len() > 2048) {
                    continue;
                }
                collect_text_recursive(v, out);
            }
        }
        _ => {}
    }
}

fn extract_tag_or_section<'a>(text: &'a str, open_tag: &str, close_tag: &str) -> Option<&'a str> {
    let start = text.find(open_tag)?;
    let rest = &text[start..];
    if let Some(end) = rest.find(close_tag) {
        Some(&rest[..end + close_tag.len()])
    } else {
        Some(rest)
    }
}

fn extract_skills_block(text: &str) -> Option<(u32, u32)> {
    if let Some(slice) = extract_tag_or_section(text, "<available_skills>", "</available_skills>")
        .or_else(|| extract_tag_or_section(text, "<skills>", "</skills>"))
    {
        let count = slice
            .matches("<skill>")
            .count()
            .max(
                slice
                    .lines()
                    .filter(|l| l.trim_start().starts_with("- "))
                    .count(),
            )
            .max(1) as u32;
        return Some((estimate_text_tokens(slice), count));
    }
    if text.contains("Available skills:") || text.contains("The following skills are available") {
        let count = text
            .lines()
            .filter(|l| {
                let t = l.trim_start();
                t.starts_with("- ") && t.contains(':')
            })
            .count()
            .max(1) as u32;
        // Attribute lines starting with "- <name>:"
        let skill_chars: usize = text
            .lines()
            .filter(|l| {
                let t = l.trim_start();
                t.starts_with("- ") && t.contains(':')
            })
            .map(|l| l.len() + 1)
            .sum();
        if skill_chars > 0 {
            return Some(((skill_chars as f32 / 3.7).ceil() as u32, count));
        }
    }
    None
}

fn extract_memory_block(text: &str) -> Option<(u32, u32)> {
    if let Some(slice) = extract_tag_or_section(text, "<claudeMd>", "</claudeMd>") {
        let file_count = slice
            .matches("Contents of ")
            .count()
            .max(slice.matches("CLAUDE.md").count())
            .max(1) as u32;
        return Some((estimate_text_tokens(slice), file_count));
    }
    if text.contains("CLAUDE.md") || text.contains("AGENTS.md") || text.contains("<user_rules>") {
        let mut count = 0u32;
        count += text.matches("Contents of ").count() as u32;
        if count == 0 {
            if text.contains("CLAUDE.md") {
                count += 1;
            }
            if text.contains("AGENTS.md") {
                count += 1;
            }
        }
        if let Some(slice) = extract_tag_or_section(text, "<user_rules>", "</user_rules>") {
            return Some((estimate_text_tokens(slice), count.max(1)));
        }
        if text.contains("# Project Instructions") || text.contains("Contents of ") {
            return Some((estimate_text_tokens(text), count.max(1)));
        }
    }
    None
}

fn extract_mcp_instructions_block(text: &str) -> Option<u32> {
    if let Some(slice) = extract_tag_or_section(text, "<mcp_instructions>", "</mcp_instructions>")
        .or_else(|| {
            extract_tag_or_section(
                text,
                "<mcp_server_instructions>",
                "</mcp_server_instructions>",
            )
        })
    {
        return Some(estimate_text_tokens(slice));
    }
    if text.contains("# MCP Server Instructions") || text.contains("MCP server instructions:") {
        return Some(estimate_text_tokens(text));
    }
    None
}

fn extract_agents_block(text: &str) -> Option<(u32, u32)> {
    if let Some(slice) = extract_tag_or_section(text, "<agents>", "</agents>")
        .or_else(|| extract_tag_or_section(text, "<subagents>", "</subagents>"))
    {
        let count = slice
            .matches("<agent")
            .count()
            .max(
                slice
                    .lines()
                    .filter(|l| l.trim_start().starts_with("- "))
                    .count(),
            )
            .max(1) as u32;
        return Some((estimate_text_tokens(slice), count));
    }
    None
}

/// Fast BPE-calibrated token estimator (~3.7 chars/token for English, ~1.5 for multi-byte UTF-8).
pub fn estimate_text_tokens(text: &str) -> u32 {
    if text.is_empty() {
        return 0;
    }
    let mut ascii_bytes = 0usize;
    let mut non_ascii_chars = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii_bytes += 1;
        } else {
            non_ascii_chars += 1;
        }
    }
    let ascii_tokens = (ascii_bytes as f64) / 3.7;
    let non_ascii_tokens = (non_ascii_chars as f64) / 1.5;
    (ascii_tokens + non_ascii_tokens).ceil() as u32
}

/// Estimate tokens for a JSON value, treating base64 image blobs as fixed ~1,600 tokens.
pub fn estimate_json_tokens(val: &Value) -> u32 {
    match val {
        Value::Null => 1,
        Value::Bool(_) => 1,
        Value::Number(n) => estimate_text_tokens(&n.to_string()),
        Value::String(s) => {
            if s.starts_with("data:image/") && s.len() > 1024 {
                1600
            } else {
                estimate_text_tokens(s)
            }
        }
        Value::Array(arr) => {
            let inner: u32 = arr.iter().map(estimate_json_tokens).sum();
            inner.saturating_add(arr.len() as u32)
        }
        Value::Object(map) => {
            // Anthropic / Gemini base64 image block
            if map.get("type").and_then(|v| v.as_str()) == Some("base64")
                && map
                    .get("data")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| s.len() > 1024)
            {
                return 1600;
            }
            if map.contains_key("inlineData") {
                return 1600;
            }
            let mut sum = 2u32;
            for (k, v) in map {
                sum = sum
                    .saturating_add(estimate_text_tokens(k))
                    .saturating_add(estimate_json_tokens(v))
                    .saturating_add(2);
            }
            sum
        }
    }
}

/// Infer context window size from a model identifier when the CLI doesn't emit one.
pub fn infer_context_window(model: &str) -> u32 {
    let m = model.to_ascii_lowercase();
    if m.contains("[1m]") || m.contains("-1m") || m.contains("deepseek-v4") {
        return 1_000_000;
    }
    if m.contains("gemini-2") || m.contains("gemini-3") || m.contains("gemini-1.5") {
        return 1_000_000;
    }
    if m.contains("gpt-4.1") {
        return 1_000_000;
    }
    if m.contains("claude-") || m.contains("sonnet") || m.contains("opus") || m.contains("haiku") {
        return 200_000;
    }
    if m.contains("gpt-5") || m.contains("codex") {
        return 272_000;
    }
    if m.contains("o3") || m.contains("o4") {
        return 200_000;
    }
    if m.contains("gpt-4o") {
        return 128_000;
    }
    if m.contains("qwen") || m.contains("deepseek") {
        return 131_072;
    }
    200_000
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn analyzes_anthropic_payload_categories() {
        let payload = json!({
            "model": "claude-sonnet-4-5",
            "system": [
                { "type": "text", "text": "You are Claude Code, an interactive CLI agent." },
                { "type": "text", "text": "<available_skills><skill>a</skill><skill>b</skill></available_skills>" },
                { "type": "text", "text": "<claudeMd>Contents of /repo/CLAUDE.md\nAlways run tests.</claudeMd>" }
            ],
            "tools": [
                { "name": "Bash", "description": "Run shell commands", "input_schema": { "type": "object" } },
                { "name": "mcp__zalo__send", "description": "Send message", "input_schema": { "type": "object" } },
                { "name": "mcp__zalo__read", "description": "Read", "input_schema": { "type": "object" }, "defer_loading": true }
            ],
            "messages": [
                { "role": "user", "content": "Hello world, please inspect the codebase." },
                { "role": "assistant", "content": "Sure, checking now." }
            ]
        });

        let breakdown = analyze_payload("/v1/messages", &payload);
        assert_eq!(breakdown.model.as_deref(), Some("claude-sonnet-4-5"));
        let get = |k: &str| breakdown.categories.iter().find(|c| c.key == k);
        assert!(get("system_prompt").is_some_and(|c| c.tokens > 0));
        assert_eq!(get("skills").and_then(|c| c.count), Some(2));
        assert_eq!(get("memory_files").and_then(|c| c.count), Some(1));
        assert_eq!(get("system_tools").and_then(|c| c.count), Some(1));
        assert_eq!(get("mcp_tools").and_then(|c| c.count), Some(1));
        assert_eq!(get("deferred_tools").and_then(|c| c.count), Some(1));
        assert!(get("messages").is_some_and(|c| c.tokens > 0));
    }

    #[test]
    fn analyzes_openai_responses_payload() {
        let payload = json!({
            "model": "gpt-5-codex",
            "instructions": "Be concise and accurate.",
            "tools": [
                { "type": "function", "name": "shell", "parameters": {} },
                { "type": "function", "name": "mcp__github__list_prs", "parameters": {} }
            ],
            "input": [
                { "role": "user", "content": "Fix the bug in main.rs" }
            ]
        });

        let breakdown = analyze_payload("/responses", &payload);
        let get = |k: &str| breakdown.categories.iter().find(|c| c.key == k);
        assert_eq!(get("system_tools").and_then(|c| c.count), Some(1));
        assert_eq!(get("mcp_tools").and_then(|c| c.count), Some(1));
        assert!(get("system_prompt").is_some_and(|c| c.tokens > 0));
        assert!(get("messages").is_some_and(|c| c.tokens > 0));
    }

    #[test]
    fn helper_does_not_replace_main_context_or_counters() {
        let inspector = LlmInspector::new();
        let id = Uuid::new_v4();
        inspector.register_route(id, "slot", id, "url", "9router");
        inspector.set_helper_route(id, "slot", "auto/x~first", "auto/x~second");
        assert!(
            inspector
                .get_route(id, "slot")
                .unwrap()
                .helper_route
                .is_none()
        );
        inspector.set_helper_route(id, "slot", "auto/x", "auto/y~backup");
        let route = inspector.get_route(id, "slot").unwrap();
        let start = |key: &str, body: &[u8]| {
            inspector.inspect_request_payload(
                id,
                "messages",
                body,
                "9router",
                key,
                route.helper_route.as_deref(),
            )
        };
        let usage = ResponseUsageSnapshot {
            input_tokens: 91,
            output_tokens: 12,
            has_usage: true,
            ..Default::default()
        };
        assert!(start("early", br#"{"model":"auto/y~backup"}"#));
        inspector.record_auxiliary(id, "auto/y~backup", None, &usage);
        assert!(!start("main", br#"{"model":"auto/x"}"#));
        assert!(start("late", br#"{"model":"auto/y"}"#));
        inspector.record_upstream_model_headers(
            id,
            "main",
            Some("provider/main".into()),
            Some(1000),
            None,
            None,
        );
        inspector.record_response_usage(id, "main", usage.clone());
        inspector.record_auxiliary(id, "auto/y", Some("provider/helper".into()), &usage);
        let state = inspector.get_session_telemetry(id).unwrap();
        assert_eq!(state.model.as_deref(), Some("provider/main"));
        assert_eq!(state.model_context_window, Some(1000));
        assert_eq!(state.input_tokens, Some(91));
        assert_eq!(state.payload_tokens, 91);
        inspector.record_auxiliary(
            id,
            "auto/y",
            None,
            &ResponseUsageSnapshot {
                has_usage: true,
                ..Default::default()
            },
        );
        assert_eq!(
            inspector
                .get_session_telemetry(id)
                .unwrap()
                .auxiliary
                .unwrap()
                .missing_usage,
            1
        );
        let aux = state.auxiliary.unwrap();
        assert_eq!(
            (aux.requests, aux.input_tokens, aux.output_tokens),
            (2, 182, 24)
        );
    }

    #[test]
    fn router_tracks_selection_per_request_even_with_late_streams() {
        let inspector = LlmInspector::new();
        let id = Uuid::new_v4();
        let route = "auto/best~night-shift";
        let start = |key: &str| {
            inspector.inspect_request_payload(
                id,
                "/messages",
                br#"{"model":"auto/best~night-shift"}"#,
                "9router",
                key,
                None,
            )
        };
        let read = || inspector.get_session_telemetry(id).unwrap();
        start("a");
        assert_eq!(read().model, None);
        inspector.record_upstream_model_headers(
            id,
            "a",
            Some("edge/vendor/one".into()),
            Some(411111),
            None,
            None,
        );
        start("b");
        assert_eq!(read().model.as_deref(), Some("edge/vendor/one"));
        inspector.record_upstream_model_headers(
            id,
            "b",
            Some("other/two".into()),
            Some(322222),
            Some("night-shift".into()),
            Some("credits_exhausted".into()),
        );
        inspector.record_upstream_model_headers(
            id,
            "a",
            Some("late/one".into()),
            Some(555555),
            None,
            None,
        );
        for (request, input) in [("b", 50), ("a", 100)] {
            inspector.record_response_usage(
                id,
                request,
                ResponseUsageSnapshot {
                    model: Some(route.into()),
                    has_usage: true,
                    input_tokens: input,
                    ..Default::default()
                },
            );
        }
        inspector.record_cli_usage(
            id,
            serde_json::from_value(serde_json::json!({
                "model":route, "total_tokens":90,"model_context_window":999999
            }))
            .unwrap(),
        );
        let data = read();
        assert_eq!(data.requested_model.as_deref(), Some(route));
        assert_eq!(data.model.as_deref(), Some("other/two"));
        assert_eq!(data.previous_model.as_deref(), Some("edge/vendor/one"));
        assert_eq!(data.fallback_reason.as_deref(), Some("credits_exhausted"));
        assert_eq!(data.fallback_combo.as_deref(), Some("night-shift"));
        assert_eq!(data.model_context_window, Some(322222));
        assert_eq!(data.payload_tokens, 50);
        assert_eq!(data.input_tokens, Some(150));
        let encoded = serde_json::to_value(&data).unwrap();
        assert!(encoded.get("proxy_request").is_none());
        start("c");
        inspector.record_upstream_model_headers(
            id,
            "c",
            Some("other/three".into()),
            None,
            None,
            None,
        );
        assert_eq!(read().model_context_window, None);
        assert_eq!(read().fallback_reason, None);
        assert_eq!(read().fallback_combo, None);
        inspector.inspect_request_payload(
            id,
            "/messages",
            br#"{"model":"my-custom-pool"}"#,
            "9router",
            "d",
            None,
        );
        assert_eq!(read().model, None);
        assert_eq!(read().requested_model.as_deref(), Some("my-custom-pool"));
    }

    #[test]
    fn cache_is_counted_once_for_both_input_conventions() {
        let inspector = LlmInspector::new();
        let id = Uuid::new_v4();
        // Read counts are smaller than input for both conventions.
        for (inclusive, input, expected_new) in [(true, 100, 70), (false, 70, 140)] {
            inspector.record_response_usage(
                id,
                "test",
                ResponseUsageSnapshot {
                    input_tokens: input,
                    cache_read_tokens: 30,
                    cache_in_input: inclusive,
                    has_usage: true,
                    ..Default::default()
                },
            );
            let data = inspector.get_session_telemetry(id).unwrap();
            assert_eq!(data.payload_tokens, 100);
            assert_eq!(data.input_tokens, Some(expected_new));
            assert_eq!(
                data.cache_read_tokens,
                Some(if inclusive { 30 } else { 60 })
            );
        }
    }

    #[test]
    fn extracts_anthropic_sse_usage() {
        let mut ext = SseUsageExtractor::default();
        ext.push_bytes(
            b"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-sonnet-4-5\",\"usage\":{\"input_tokens\":1200,\"cache_read_input_tokens\":8500,\"cache_creation_input_tokens\":300,\"output_tokens\":4}}}\n\n",
        );
        ext.push_bytes(
            b"event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":250}}\n\n",
        );
        ext.finish();

        assert!(ext.snapshot.has_usage);
        assert_eq!(ext.snapshot.model.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(ext.snapshot.input_tokens, 1200);
        assert_eq!(ext.snapshot.cache_read_tokens, 8500);
        assert_eq!(ext.snapshot.cache_creation_tokens, 300);
        assert_eq!(ext.snapshot.output_tokens, 250);
    }

    #[test]
    fn take_auto_compact_reason_triggers_on_85_percent_and_400_with_cooldown() {
        let make_breakdown = |payload_tokens: u32, window: u32, upstream: &str| ContextBreakdown {
            auxiliary: None,
            proxy_request: None,
            requested_model: None,
            fallback_combo: None,
            fallback_reason: None,
            previous_model: None,
            source: "proxy".to_string(),
            categories: Vec::new(),
            payload_tokens,
            model: None,
            upstream: Some(upstream.to_string()),
            input_tokens: None,
            output_tokens: None,
            cache_read_tokens: None,
            cache_creation_tokens: None,
            model_context_window: Some(window),
        };

        let inspector = LlmInspector::new();
        let session_id = Uuid::new_v4();

        // Direct upstream (not 9router) never triggers HiveKanban auto-compact.
        inspector.seed_session_telemetry(session_id, make_breakdown(180_000, 200_000, "anthropic"));
        assert_eq!(inspector.take_auto_compact_reason_at(session_id, 85), None);

        // Switch to 9router at 84% -> still below threshold.
        inspector
            .telemetry
            .insert(session_id, make_breakdown(168_000, 200_000, "9router"));
        assert_eq!(inspector.take_auto_compact_reason_at(session_id, 85), None);

        // Hit 85% -> triggers once, then cooldown suppresses immediate repeat.
        inspector
            .telemetry
            .insert(session_id, make_breakdown(170_000, 200_000, "9router"));
        assert_eq!(
            inspector.take_auto_compact_reason_at(session_id, 85),
            Some("85%".to_string())
        );
        assert_eq!(inspector.take_auto_compact_reason_at(session_id, 85), None);

        // Fresh session with 400 overflow triggers immediately even below 85%.
        let overflow_session = Uuid::new_v4();
        inspector.seed_session_telemetry(
            overflow_session,
            make_breakdown(100_000, 200_000, "9router"),
        );
        inspector.mark_context_overflow(overflow_session);
        assert_eq!(
            inspector.take_auto_compact_reason_at(overflow_session, 85),
            Some("400".to_string())
        );
        assert_eq!(
            inspector.take_auto_compact_reason_at(overflow_session, 85),
            None
        );
    }
}

#[test]
fn concurrent_inference_tracks_independent_lifetimes() {
    let inspector = LlmInspector::default();
    let run = Uuid::new_v4();
    let a = inspector.start_inference(run);
    let b = inspector.start_inference(run);
    assert!(inspector.current_inference(run).is_some());
    assert!(inspector.current_inference(Uuid::new_v4()).is_none());
    drop(a);
    assert!(!inspector.current_inference(run).unwrap().receiving);
    b.first_chunk();
    assert!(inspector.current_inference(run).unwrap().receiving);
    drop(b);
    assert!(inspector.current_inference(run).is_none());
}
