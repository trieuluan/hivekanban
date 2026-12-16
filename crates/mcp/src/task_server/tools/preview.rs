use rmcp::{model::CallToolResult, schemars, tool, tool_router};
use serde::Deserialize;
use uuid::Uuid;

use super::{McpServer, ToolCallResult};

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct PreviewCapabilities {
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewOpenRequest {
    #[schemars(
        description = "URL to open in the HiveKanban Preview Browser (e.g. http://localhost:5173, https://github.com/..., or artifact://mockup.html for an HTML mockup in $HIVEKANBAN_ARTIFACTS_DIR)"
    )]
    url: String,
    #[schemars(
        description = "Optional workspace ID (defaults to the active workspace bound to this MCP session)"
    )]
    #[serde(default)]
    workspace_id: Option<Uuid>,
    #[schemars(description = "When true, resize viewport to 390x844 mobile emulation")]
    #[serde(default)]
    mobile: Option<bool>,
    #[schemars(
        description = "Optional custom viewport width in pixels (e.g. 1440 desktop, 768 tablet, 390 mobile)"
    )]
    #[serde(default)]
    width: Option<u32>,
    #[schemars(
        description = "Optional custom viewport height in pixels (e.g. 900 desktop, 1024 tablet, 844 mobile)"
    )]
    #[serde(default)]
    height: Option<u32>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewZoomRequest {
    workspace_id: Option<Uuid>,
    /// Native page zoom percentage from 50 to 300. Use 100 to reset.
    percent: u32,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewResizeRequest {
    /// Emulate desktop layout zoom by scaling CSS viewport and pixel ratio (100-300). Supply width and height.
    zoom_percent: Option<u32>,
    #[schemars(
        description = "Target viewport width in pixels (e.g. 1440 desktop, 768 tablet, 390 mobile)"
    )]
    #[serde(default)]
    width: Option<u32>,
    #[schemars(
        description = "Target viewport height in pixels (e.g. 900 desktop, 1024 tablet, 844 mobile)"
    )]
    #[serde(default)]
    height: Option<u32>,
    #[schemars(
        description = "Toggle 390x844 mobile emulation when explicit width/height are omitted"
    )]
    #[serde(default)]
    mobile: Option<bool>,
    #[schemars(
        description = "Set true to reset viewport metrics override back to the visible pane size"
    )]
    #[serde(default)]
    reset: Option<bool>,
    #[schemars(
        description = "Optional workspace ID (defaults to the active workspace bound to this MCP session)"
    )]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewWorkspaceRequest {
    #[schemars(
        description = "Optional workspace ID (defaults to the active workspace bound to this MCP session)"
    )]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewTargetRequest {
    #[schemars(
        description = "Element ref from preview_snapshot (e.g. 'e4') or CSS, role=button|Save, label=Email, text=Save, iframe >>> button, my-host >>> button"
    )]
    target: String,
    #[schemars(description = "Optional workspace ID")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewTypeRequest {
    #[schemars(description = "Element ref from preview_snapshot (e.g. 'e2') or CSS selector")]
    target: String,
    #[schemars(description = "Text to type into the focused element")]
    text: String,
    #[schemars(description = "Press Enter after typing")]
    #[serde(default)]
    submit: Option<bool>,
    #[schemars(description = "Optional workspace ID")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewKeyRequest {
    #[schemars(
        description = "Key name to press (e.g. 'Enter', 'Escape', 'Tab', 'Backspace', 'ArrowDown', 'ArrowUp')"
    )]
    key: String,
    /// press (default), down or up.
    phase: Option<String>,
    #[schemars(description = "Optional workspace ID")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewScrollRequest {
    #[schemars(description = "Vertical scroll delta in pixels (positive = down, negative = up)")]
    delta_y: f64,
    #[schemars(description = "Horizontal scroll delta in pixels")]
    #[serde(default)]
    delta_x: Option<f64>,
    #[schemars(description = "Optional element ref or CSS selector to scroll over")]
    #[serde(default)]
    target: Option<String>,
    #[schemars(description = "Optional workspace ID")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewLogsRequest {
    #[schemars(description = "Clear buffered entries after reading")]
    #[serde(default)]
    clear: Option<bool>,
    #[schemars(description = "Optional workspace ID")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewEvalRequest {
    #[schemars(description = "JavaScript expression to evaluate in the preview page context")]
    expression: String,
    #[schemars(description = "Optional workspace ID")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct McpPreviewScreenshotRequest {
    #[schemars(
        description = "Optional PNG filename to save under the workspace artifacts directory (e.g. 'login-after.png')"
    )]
    #[serde(default)]
    filename: Option<String>,
    #[schemars(
        description = "Capture the full scrollable page instead of only the visible viewport"
    )]
    #[serde(default)]
    full_page: Option<bool>,
    #[schemars(description = "Optional workspace ID")]
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewGesture {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
    kind: String,
    x: f64,
    y: f64,
    end_x: Option<f64>,
    end_y: Option<f64>,
    duration_ms: Option<u64>,
    scale: Option<f64>,
}
#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewInspect {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
    target: String,
}
#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewWaitFor {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
    condition: String,
    target: Option<String>,
    expected: Option<String>,
    timeout_ms: Option<u64>,
}
#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewAssert {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
    condition: String,
    target: Option<String>,
    expected: Option<String>,
}
#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewRequests {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
    request_id: Option<String>,
    clear: Option<bool>,
}
#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewMockRoutes {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
    origin: String,
    /// From about:blank, install mocks BEFORE navigating to this same-origin path (e.g. /chart). Omit reload.
    start_path: Option<String>,
    routes: std::collections::BTreeMap<String, serde_json::Value>,
    reload: Option<bool>,
}
#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewResetRoutes {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
}
#[derive(Debug, Deserialize, serde::Serialize, schemars::JsonSchema)]
struct PreviewNetworkMode {
    #[serde(skip_serializing)]
    workspace_id: Option<Uuid>,
    mode: String,
}

impl McpServer {
    async fn call_preview_rpc(
        &self,
        workspace_id: Option<Uuid>,
        payload: serde_json::Value,
    ) -> ToolCallResult {
        self.call_browser(workspace_id, "rpc", payload).await
    }
    async fn call_browser(
        &self,
        workspace_id: Option<Uuid>,
        endpoint: &str,
        payload: serde_json::Value,
    ) -> ToolCallResult {
        let ws_id = match self.resolve_preview_workspace_id(workspace_id) {
            Ok(id) => id,
            Err(e) => return Ok(McpServer::tool_error(e)),
        };
        let url = self.url(&format!("/api/workspaces/{ws_id}/browser/{endpoint}"));
        let val: serde_json::Value =
            match self.send_json(self.client.post(&url).json(&payload)).await {
                Ok(v) => v,
                Err(e) => return Ok(McpServer::tool_error(e)),
            };
        Ok(CallToolResult::success(vec![rmcp::model::Content::text(
            serde_json::to_string_pretty(&val)
                .unwrap_or_else(|_| "Failed to serialize preview response".to_string()),
        )]))
    }
}

#[tool_router(router = preview_tools_router, vis = "pub(super)")]
impl McpServer {
    #[tool(
        description = "Discover the current browser route and supported controls without launching a browser. Availability does not imply authentication or authorization. For iframe resize use preview_open with explicit viewport dimensions."
    )]
    async fn preview_capabilities(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewCapabilities,
        >,
    ) -> ToolCallResult {
        self.call_browser(req.workspace_id, "capabilities", serde_json::json!({}))
            .await
    }

    #[tool(
        description = "Native Preview forms, dialog, files, metrics, accessibility, storage and desktop tabs. Targets accept CSS, role=button|Save, text=Save, label=Email and iframe or open shadow paths like iframe >>> my-form >>> label=Email. Use dialog before triggering. Storage writes only qa_ keys on loopback. Never provide secrets."
    )]
    async fn preview_control(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            api_types::browser_qa::PreviewControl,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({"action":"control","operation":req.operation}),
        )
        .await
    }

    #[tool(
        description = "Run isolated browser QA in disposable Chromium tabs on synthetic loopback apps. Use mode auto for a single interactive case, visible for live debugging on desktop, headless for unattended QA. For real desktop zoom set native_zoom_percent:200 on a case. Electron creates the isolated page automatically. End each case with wait_for. Use viewports for a single case at up to three sizes. Set record=true only for non-sensitive synthetic data. Pass replay_id with optional max_diff_percent to rerun. Returns status, HTML report and PNG evidence. Never use on live data. Omit review_goal unless owner authorized HiveRouter review."
    )]
    async fn preview_qa(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            api_types::browser_qa::BrowserQa,
        >,
    ) -> ToolCallResult {
        self.call_browser(req.workspace_id, "qa", serde_json::json!(req))
            .await
    }

    #[tool(
        description = "Open the requested live URL or artifact:// mockup in this workspace. Desktop reuses an exact matching Workbench tab or opens a dedicated target. Check returned URL, connection and tab_id. For an existing signed-in page at another path, list tabs with preview_control and switch_tab instead of reloading."
    )]
    async fn preview_open(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewOpenRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "open",
                "url": req.url,
                "mobile": req.mobile,
                "width": req.width,
                "height": req.height,
            }),
        )
        .await
    }

    #[tool(
        description = "Set native page zoom on the current desktop Electron Preview after preview_open. Use percent=200 for 200%, 100 to reset. Returns measured browser zoom and CSS viewport before and after. For isolated preview_qa use case.native_zoom_percent."
    )]
    async fn preview_zoom(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewZoomRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({"action":"zoom","percent":req.percent}),
        )
        .await
    }

    #[tool(
        description = "Read Electron native zoom, Chromium zoom, CSS viewport and pinch scale of the current desktop Preview without changing the page."
    )]
    async fn preview_zoom_status(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewWorkspaceRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({"action":"zoom_status"}),
        )
        .await
    }

    #[tool(
        description = "Resize or reset the Preview Browser viewport dimensions (e.g. 1440x900 desktop, 768x1024 tablet, 390x844 mobile, or reset=true) without reloading the current page."
    )]
    async fn preview_resize(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewResizeRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "resize",
                "zoom_percent":req.zoom_percent,
                "width": req.width,
                "height": req.height,
                "mobile": req.mobile,
                "reset": req.reset.unwrap_or(false),
            }),
        )
        .await
    }

    #[tool(
        description = "Capture the bound Preview tab with compact element refs. Verify URL and tab_id before actions. If detached, list workspace tabs and switch to the exact target, or call preview_open with the requested URL. Never interact with an unrelated page."
    )]
    async fn preview_snapshot(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewWorkspaceRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({ "action": "snapshot" }),
        )
        .await
    }

    #[tool(
        description = "Click an interactive element in the Preview Browser using its ref (e.g. 'e4') or a CSS selector."
    )]
    async fn preview_click(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewTargetRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({ "action": "click", "target": req.target }),
        )
        .await
    }

    #[tool(
        description = "Hover over an element in the Preview Browser using its ref (e.g. 'e4') or a CSS selector."
    )]
    async fn preview_hover(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewTargetRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({ "action": "hover", "target": req.target }),
        )
        .await
    }

    #[tool(
        description = "Focus an input/textarea by ref or CSS selector and type text via CDP Input.insertText."
    )]
    async fn preview_type(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewTypeRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "type",
                "target": req.target,
                "text": req.text,
                "submit": req.submit.unwrap_or(false),
            }),
        )
        .await
    }

    #[tool(
        description = "Send native key or shortcut (Escape, Shift+Tab, Ctrl+Enter, Cmd+a). Use preview_assert to verify the effect."
    )]
    async fn preview_press_key(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewKeyRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({ "action": "press_key", "key": req.key, "phase":req.phase }),
        )
        .await
    }

    #[tool(description = "Scroll the Preview Browser viewport or a target element.")]
    async fn preview_scroll(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewScrollRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "scroll",
                "delta_x": req.delta_x.unwrap_or(0.0),
                "delta_y": req.delta_y,
                "target": req.target,
            }),
        )
        .await
    }

    #[tool(
        description = "Read buffered browser console logs and runtime exceptions from the Preview Browser."
    )]
    async fn preview_console(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewLogsRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "console",
                "clear": req.clear.unwrap_or(false),
            }),
        )
        .await
    }

    #[tool(
        description = "Read failed network requests and HTTP 4xx/5xx responses observed in the Preview Browser."
    )]
    async fn preview_network(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewLogsRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "network",
                "clear": req.clear.unwrap_or(false),
            }),
        )
        .await
    }

    #[tool(description = "Evaluate a JavaScript expression in the Preview Browser page context.")]
    async fn preview_eval(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewEvalRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "eval",
                "expression": req.expression,
            }),
        )
        .await
    }

    #[tool(
        description = "Capture a real PNG screenshot of the Preview Browser into $HIVEKANBAN_ARTIFACTS_DIR and return its absolute `path` so you can visually inspect it with your file-reading tool."
    )]
    async fn preview_screenshot(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            McpPreviewScreenshotRequest,
        >,
    ) -> ToolCallResult {
        self.call_preview_rpc(
            req.workspace_id,
            serde_json::json!({
                "action": "screenshot",
                "filename": req.filename,
                "full_page": req.full_page.unwrap_or(false),
            }),
        )
        .await
    }
    #[tool(
        description = "Native CDP gesture at viewport CSS coordinates. kind: click, double_click, right_click, move, down, up, drag, tap, long_press, swipe or pinch. Drag/swipe require end_x/end_y. Touch requires mobile=true. Duration up to 3000ms. Pinch scale 0.25-4."
    )]
    async fn preview_gesture(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewGesture,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("gesture");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
    #[tool(
        description = "Inspect a CSS selector or snapshot ref, geometry, focus, styles, hit target and overflow."
    )]
    async fn preview_inspect(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewInspect,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("inspect");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
    #[tool(
        description = "Wait up to timeout_ms (default 4000, max 10000) for a CSS selector/ref condition: attached, detached, visible, hidden, focused, enabled, disabled, checked, text (contains expected), value (equals expected). Without target: url or request (completed resource on this page) containing expected."
    )]
    async fn preview_wait_for(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewWaitFor,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("wait_for");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
    #[tool(
        description = "Assert immediately using the same conditions as preview_wait_for. Fails on mismatch."
    )]
    async fn preview_assert(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewAssert,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("assert");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
    #[tool(
        description = "List recent CDP requests including successes, status, timing and WebSocket frame metadata. Pass request_id for same-origin local JSON request/response details, or socket_id as request_id for recent redacted local JSON frames. clear resets history."
    )]
    async fn preview_requests(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewRequests,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("requests");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
    #[tool(
        description = "Replace temporary local QA mocks for this tab. origin must be loopback. For first-load mocking use preview_open(about:blank) then start_path. Otherwise origin must match the current page. routes maps exact /api/... paths to JSON response bodies for GET. Unmatched HTTP API calls, cross-origin HTTP and non-GET requests are blocked. Does not isolate WebSockets. Expires in 5 minutes or on preview_open, takeover or turn end. Set reload=true to load fixtures. Reset with preview_reset_routes. Only use isolated synthetic apps."
    )]
    async fn preview_mock_routes(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewMockRoutes,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("mock_routes");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
    #[tool(
        description = "Disable preview interception and network emulation on the current tab. Always reset after QA."
    )]
    async fn preview_reset_routes(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewResetRoutes,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("reset_routes");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
    #[tool(
        description = "Set temporary (5 min) network mode for a local QA tab: offline, slow or online. Reset with preview_reset_routes."
    )]
    async fn preview_network_mode(
        &self,
        rmcp::handler::server::wrapper::Parameters(req): rmcp::handler::server::wrapper::Parameters<
            PreviewNetworkMode,
        >,
    ) -> ToolCallResult {
        let mut payload = serde_json::json!(req);
        payload["action"] = serde_json::json!("network_mode");
        self.call_preview_rpc(req.workspace_id, payload).await
    }
}
