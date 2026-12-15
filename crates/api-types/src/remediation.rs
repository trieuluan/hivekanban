//! Single wire contract for MCP tools and the session report endpoint.

#[derive(Debug, schemars::JsonSchema, Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Dependency {
    Runtime,
    DatabasePair,
    CheckoutDeployed,
    /// Wait for the current set of required child issues to finish.
    SubIssues,
}
use serde::{Deserialize, Serialize};

// Legacy tool clients send null for omitted optional strings.
fn nullable_string<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_default())
}

/// Structured effect of a proposed action. Omission on older clients never grants authority.
#[derive(Debug, schemars::JsonSchema, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Effect {
    Worktree,
    LocalRead,
    DatabaseWrite,
    Deployment,
    External,
    Demo,
    LiveTrade,
    Destructive,
    PolicyOverride,
}

#[derive(Debug, schemars::JsonSchema, Clone, Serialize, Deserialize, PartialEq)]
pub struct DecisionOption {
    /// Optional public table names for a local schema-only preflight. Only with resume + local_read.
    /// Owner confirmation covers Alembic and these tables on the first verified database pair.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub schema_tables: Vec<String>,
    /// Stable option slug. Omit for server numbering.
    #[serde(default, deserialize_with = "nullable_string")]
    pub id: String,
    pub label: String,
    /// Declare the strongest effect. Live trading, destructive actions and policy overrides are forbidden.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<Effect>,
    /// resume (one bounded turn), design (read-only), or pause.
    pub action: String,
    #[serde(default)]
    pub recommended: bool,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub pros: String,
    #[serde(default)]
    pub cons: String,
    #[serde(default)]
    pub risk: String,
    #[serde(default)]
    /// Exact instructions and limits. Required for resume.
    pub scope: String,
}

#[derive(Debug, schemars::JsonSchema, Clone, Serialize, Deserialize, PartialEq)]
pub struct DecisionBrief {
    #[serde(default)]
    /// Use context_status.brief_locale (en or vi).
    pub locale: Option<String>,
    pub title: String,
    #[serde(default = "default_severity")]
    pub severity: String,
    #[serde(default)]
    pub summary: String,
    /// Give 2-3 choices including pause, with pros, cons and risk.
    pub options: Vec<DecisionOption>,
}

fn default_severity() -> String {
    "medium".into()
}

#[derive(Debug, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetupChecks {
    pub runtime: String,
    pub isolation: String,
    pub target: String,
    pub cleanup: String,
}

#[derive(Debug, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Proof {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checks: Option<SetupChecks>,
    pub test: String,
    /// pass, fail or not_run. Never infer a successful check.
    pub result: String,
    pub approach: String,
    pub error_code: Option<String>,
}
#[derive(Debug, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    /// Optional on a stalled local recovery review. Use fresh for a clean context,
    /// clean_workspace for an approved broken checkout, or a permitted executor ID.
    /// Omit to preserve the current session. Never grants authority.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_target: Option<String>,
    /// Strongest proposed effect. Omit on historical observations. Local claims cannot override a hold.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<Effect>,
    /// await_evidence needs setup, isolation or dependency. For scope_expansion use permission or service_change. Service changes require verified service metadata and rollback.
    pub resolution: Option<Resolution>,
    pub proof: Option<Proof>,
    /// Exact version from context_status for this session and finding.
    pub review_version: Option<i64>,
    /// setup_incomplete, waiting_external, await_evidence, environment_ready, scope_expansion or a local recovery milestone. Omit for PASS.
    pub milestone: Option<String>,
    pub code: String,
    /// EXTERNAL_LIMIT, DESIGN_DECISION, FIXABLE_BUG, EVIDENCE_GAP, CAPTAIN_REVIEW or PASS.
    pub kind: String,
    /// Changed, redacted facts. Never send credentials.
    pub evidence: String,
    #[serde(default, deserialize_with = "nullable_string")]
    pub baseline: String,
    #[serde(default)]
    pub brief: Option<DecisionBrief>,
}

#[derive(Debug, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OfflineReview {
    /// Tracked source or fixture path relative to the Crew repository.
    pub path: String,
    /// A distinct question answerable from this file alone.
    pub question: String,
    /// Assigned by the server. Omit on input.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob: Option<String>,
}

#[derive(Debug, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Resolution {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dependency: Option<Dependency>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offline_review: Option<OfflineReview>,
    pub cause: String,
    pub next_step: String,
    pub wake_when: String,
    pub service: Option<Restore>,
}

#[derive(Debug, schemars::JsonSchema, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Restore {
    pub container_id: String,
    pub image: String,
    pub started_at: String,
    pub revision: String,
    pub impact: String,
    pub restore: String,
    pub verify: String,
}

#[derive(schemars::JsonSchema, Debug, Deserialize, Serialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum InspectionTarget {
    Image {
        image: String,
        ports: Vec<u16>,
    },
    Container {
        container: String,
    },
    /// Read only the migration revision and catalog for selected public tables.
    /// Use the two IDs from runtime_profile. No role, connection string or SQL.
    Catalog {
        container: String,
        database_container: String,
        tables: Vec<String>,
    },
    Postgres {
        container: String,
        database_container: String,
        database: String,
        role: String,
    },
}

#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskGoal {
    Schema,
    StagingTest,
    DemoTest,
    /// One registered offline-v1 image. Disposable local storage, no network.
    OfflineSetup,
    /// One registered local integration run on the approved direct child. Fresh private DB only.
    IsolatedTest,
    Revoke,
}
