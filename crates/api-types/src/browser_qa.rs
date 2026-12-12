use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum QaMode {
    #[default]
    Auto,
    Visible,
    Headless,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct BrowserQa {
    #[serde(skip_serializing)]
    pub workspace_id: Option<Uuid>,
    /// auto follows the open desktop workspace for single cases. visible shows the live monitor across workspaces. headless never displays it.
    #[serde(default)]
    pub mode: QaMode,
    /// One to three independent cases, each with fresh browser storage.
    pub cases: Vec<QaCase>,
    /// Optional non-sensitive goal for a separate HiveRouter reviewer. Only use with owner consent.
    pub review_goal: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct QaCase {
    pub name: String,
    /// Dedicated loopback QA URL, disconnected from live services.
    pub url: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub mobile: Option<bool>,
    /// Optional synthetic GET responses keyed by exact /api/... paths.
    pub routes: Option<BTreeMap<String, Value>>,
    /// Up to 20 actions. End with a check. Use CSS selectors.
    pub steps: Vec<QaStep>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum QaStep {
    Click {
        target: String,
    },
    Hover {
        target: String,
    },
    Type {
        target: String,
        text: String,
    },
    PressKey {
        key: String,
    },
    Scroll {
        target: Option<String>,
        delta_x: f64,
        delta_y: f64,
    },
    Gesture {
        kind: String,
        x: f64,
        y: f64,
        end_x: Option<f64>,
        end_y: Option<f64>,
        duration_ms: Option<u64>,
        scale: Option<f64>,
    },
    /// Wait for visible, hidden, attached, detached, focused, enabled, disabled, checked, text, value, url or request. Last four need expected.
    WaitFor {
        target: Option<String>,
        condition: String,
        expected: Option<String>,
        timeout_ms: Option<u64>,
    },
}
