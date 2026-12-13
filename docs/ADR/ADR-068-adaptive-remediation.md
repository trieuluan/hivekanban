# ADR-068 Adaptive remediation

Status: Accepted
Date: 2026-12-13

## Context

Repeated review turns can revisit the same missing evidence or owner decision after a change of executor. Each new session previously lost the distinction between a reproducible defect and an unavailable guarantee.

## Decision

Captain reports a stable finding code per root cause through `remediation_report`, optionally attaching a structured `DecisionBrief` (plain-language title, severity, summary, and 1–4 owner options each bound to `pause`, `design`, or `resume` with pros, cons, risk, and scope, sanitized through `context_handoff::clean`) so the Owner can approve a concrete option in one click while falling back to raw mode selection when absent. The card and code identify the retry budget across sessions and worktrees. Default automatic limits allow two corrective turns for a defect, one for missing evidence and zero for external limits or design decisions. Repeated unchanged evidence after a run pauses the finding. Open findings prevent Review and Done. A recorded owner grant permits one next turn, without starting a worker. Saving a decision to project memory is optional.

The common launch path reserves attempts transactionally. At the configured context threshold it starts a fresh conversation on the same checkout. Captain can call `remediation_delta` before changing the baseline to inspect a bounded single-repository diff and a reported test excerpt. Missing proof requires further review. Scope, reviewer count and targeted test selection are prompt guidance. Required verification still runs independently.

## Consequences

A report needs a linked card. The quality of classification and evidence depends on the reporting agent. Design-only mode requests plan permissions on supported adapters. The local owner interface is a workflow boundary in this single-user app. Usage covers measured proxy calls and costs supplied by providers. No savings are assumed.

### Turn activity

A reservation consumes its grant immediately. During startup and execution, the finding shows progress and rejects owner decisions and premature reports. After successful completion, Captain has up to five minutes to report against the reserved finding version. A new report advances that version and ends the wait immediately. Failed or stopped runs return to normal policy without a review delay. The timeout restores normal policy if Captain is offline and never renews a spent grant.

### Owner pause

An explicit owner pause suppresses further decision prompts while keeping execution, escalation and completion blocked. The owner can inspect the stored reason and change the decision using the current finding version. Automatic holds caused by repeated evidence still require attention.
