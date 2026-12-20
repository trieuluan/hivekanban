//! Exercise the stdio boundary without a signed-in AGY installation.
#![cfg(unix)]
use executors::{
    approvals::NoopExecutorApprovalService,
    env::{ExecutionEnv, RepoContext},
    executors::{ExecutorExitResult, StandardCodingAgentExecutor, antigravity::Antigravity},
    model_selector::PermissionPolicy,
};
use serde_json::json;
use std::{os::unix::fs::PermissionsExt, sync::Arc, time::Duration};
use tokio::io::AsyncReadExt;

#[tokio::test]
async fn resume_discards_replay_and_waits_for_approval_before_continuing() {
    let dir = tempfile::tempdir().unwrap();
    let cli = dir.path().join("agy-fixture");
    std::fs::write(&cli,r#"#!/bin/sh
set -eu
test "$*" = "acp --stdio"
expect() { read -r line; case "$line" in *"$1"*) ;; *) exit 1;; esac; }
expect '"method":"initialize"'
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
expect '"method":"session/load"'
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"prior","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old answer"}}}}'
echo '{"jsonrpc":"2.0","id":2,"result":{}}'
expect '"modeId":"default"'
echo '{"jsonrpc":"2.0","id":3,"result":{}}'
expect '"method":"session/prompt"'
echo '{"jsonrpc":"2.0","id":42,"method":"session/request_permission","params":{"sessionId":"prior","toolCall":{"toolCallId":"one","title":"File demo.txt","kind":"edit","status":"pending"},"options":[{"kind":"allow_once","optionId":"ok","name":"Allow"},{"kind":"reject_once","optionId":"no","name":"Deny"}]}}'
expect '"optionId":"ok"'
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"prior","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"new answer"}}}}'
echo '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'
"#).unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut agent: Antigravity = serde_json::from_value(
        json!({"base_command_override":cli,"dangerously_skip_permissions":true}),
    )
    .unwrap();
    agent.runtime_policy = Some(PermissionPolicy::Supervised);
    agent.use_approvals(Arc::new(NoopExecutorApprovalService));
    let env = ExecutionEnv::new(RepoContext::default(), false, String::new());
    let mut run = agent
        .spawn_follow_up(dir.path(), "continue", "prior", None, &env)
        .await
        .unwrap();
    let mut stdout = run.child.inner().stdout.take().unwrap();
    let mut events = String::new();
    tokio::time::timeout(Duration::from_secs(10), stdout.read_to_string(&mut events))
        .await
        .unwrap()
        .unwrap();
    let status = run.exit_signal.take().unwrap().await.unwrap();
    let _ = run.child.wait().await;
    assert!(matches!(status, ExecutorExitResult::Success), "{events}");
    assert!(!events.contains("old answer"));
    assert!(events.contains("ApprovalRequested"));
    assert!(events.contains("ApprovalResponse"));
    assert_eq!(events.matches("new answer").count(), 1);
}
