# ADR-072 Shared execution requests

Status: Accepted
Date: 2026-12-14

## Context

Owner instructions can change while Crew is waiting for a decision. A separate chat approval queue would let stale options diverge from the card ledger.

## Decision

Project Captain and Crew share one finding, version, localized brief and Owner dialog. The inbox resolves the target Crew session from the ledger and checks project membership. The MCP tool remediation_update_brief only revises pending options. It preserves evidence and budget, records revisions and invalidates old forms.

Direct composer shortcuts open a numbered choice for explicit confirmation. Ambiguous commands retain the draft. Model output and ticks cannot trigger the shortcut. The server checks version, action and scope on option selection. Edited instructions are recorded as manual decisions. A grant authorizes one bounded turn. A reminder only resets exhausted notification attempts.

## Consequences

Both views refresh on events and periodically reconcile missed updates. An inactive Captain must be started to dispatch. Existing grants survive restarts. The app remains local and single-user. UI origin metadata supports auditing and does not authenticate a caller.
