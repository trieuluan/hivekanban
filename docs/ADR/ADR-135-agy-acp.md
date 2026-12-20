# ADR-135 — AGY sessions over ACP

**Status** Accepted
**Date** 2026-12-20

## Context

AGY print mode cannot wait for a HiveDeck permission decision. Existing workspaces have both stored print events and native AGY conversation IDs.

## Decision

Use `agy acp --stdio` for Captain and Crew. Send the selected MCP servers on both session creation and load. Apply model, effort and mode before prompting. Supervised selects AGY default mode and disables permission skipping for that run. Auto and Plan follow the configured profile.

Decode the AGY JSON-RPC envelope separately to support usage and configuration notifications. Use the common ACP client for permission decisions and the common log renderer for content. Captain can approve an individual coordination call on the validated internal server. Other requests go to the approval service.

## History and recovery

Keep the print decoder for historical executions. Discard replay notifications while loading an existing session. HiveDeck clients reconnect to the stored execution stream independently of the native CLI. If AGY rejects a session load, surface the failure and keep the stored transcript. Retrying a prompt automatically could repeat a tool action.
