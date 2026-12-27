# ADR-164 — Captain transport recovery

Status **Accepted**

Date 2026-12-27

## Context

A connection to the embedded router can close before it receives the request. Router fallback cannot recover a request it never sees. Replaying a whole Captain process can repeat an external action.

## Decision

The proxy may retry one inference once on a fresh user turn. It rechecks that the project Captain execution is running after a short delay. It preserves the request ID, endpoint, credentials, payload and routing policy. Eligibility ends at the first stream chunk. Tool exchanges, remote tools, stateful continuations, unknown payloads and explicit retry refusals stay out of recovery. Finished streams tolerate subsequent polls.

## Consequences

A retry can consume extra tokens if the first generation reached a provider. The proxy never restarts a process or invokes a tool. When a stream breaks after delivery, the caller must inspect existing effects before resuming. HiveRouter logs correlate routing decisions with the proxy request ID.
