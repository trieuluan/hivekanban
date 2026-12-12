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
    /// Save this synthetic plan and its passing baselines locally for replay. Never record secrets.
    #[serde(default)]
    pub record: bool,
    /// Replay an existing recording in this workspace instead of sending cases.
    pub replay_id: Option<Uuid>,
    /// On replay, compare final screenshots. Fail above this percentage of changed pixels (0-100). Omit for functional replay.
    pub max_diff_percent: Option<f64>,
    /// Run a single case at each of 1-3 viewport sizes. Omit case dimensions when using this.
    pub viewports: Option<Vec<QaViewport>>,
    /// One to three independent cases. Omit when using replay_id.
    #[serde(default)]
    pub cases: Vec<QaCase>,
    /// Optional non-sensitive goal for a separate HiveRouter reviewer. Only use with owner consent.
    pub review_goal: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct QaViewport {
    pub width: u32,
    pub height: u32,
    pub mobile: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct QaCase {
    pub name: String,
    /// Dedicated loopback QA URL, disconnected from live services.
    pub url: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub mobile: Option<bool>,
    /// Real Electron page zoom, 50-300 percent, desktop cases only. Verifies the CSS viewport before and after. Omit for normal zoom.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_zoom_percent: Option<u32>,
    /// Optional synthetic GET responses keyed by exact /api/... paths.
    pub routes: Option<BTreeMap<String, Value>>,
    /// Up to 20 actions. End with a check. Use CSS selectors.
    pub steps: Vec<QaStep>,
}

#[derive(Debug, Clone, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum QaStep {
    Select {
        target: String,
        value: String,
    },
    SetChecked {
        target: String,
        checked: bool,
    },
    Dialog {
        accept: bool,
        prompt: Option<String>,
    },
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

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
pub struct PreviewControl {
    #[serde(skip_serializing)]
    pub workspace_id: Option<Uuid>,
    pub operation: BrowserOperation,
}

#[derive(Debug, Clone, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum BrowserOperation {
    Select {
        target: String,
        value: String,
    },
    SetChecked {
        target: String,
        checked: bool,
    },
    /// Attach a small synthetic text file on a loopback app.
    Upload {
        target: String,
        name: String,
        text: String,
    },
    /// Save a same-origin loopback link (up to 1 MiB) as a binary artifact.
    Download {
        target: String,
    },
    /// Arm the next native alert/confirm/prompt for 10 seconds before clicking.
    Dialog {
        accept: bool,
        prompt: Option<String>,
    },
    Metrics,
    Accessibility,
    /// Inspect key names or set/delete one qa_ prefixed key on a loopback app.
    Storage {
        area: StorageArea,
        key: Option<String>,
        value: Option<String>,
        remove: Option<bool>,
    },
    Tabs,
    NewTab {
        url: String,
    },
    SwitchTab {
        tab_id: String,
    },
    CloseTab {
        tab_id: String,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum StorageArea {
    Local,
    Session,
    Cookie,
}
