# ADR-163 HiveMind managed routing

**Status** Accepted

**Date** 2026-12-27

## Context

HiveMind needs a stable client identity for verified results and a consistent model when comparing guidance. A developer can use an external router or run locally.

## Decision

For a managed HiveRouter with management enabled, HiveDeck checks ownership of the listening port and uses the local management API from ADR-027. An explicit connection, remote Full-auto grant or sharing action can create the installation's named key. The runtime stores an installation UUID. The server caches the credential in memory and refreshes it from the router. Background refresh cannot recreate a revoked key. A configured HIVEDECK_ROUTER_API_KEY takes precedence.

Sharing and replay have separate permissions. Enabling sharing can turn on router recording and acceptance of verified feedback after confirmation. Turning sharing off removes pending receipts and leaves router settings intact. Bulk grants target an explicit list of current projects in one database transaction. Each project retains independent budget and rollback state. New projects require separate consent.

Full-auto lists Auto policies advertised to the client by HiveRouter. The picker recommends auto/balanced when available. Each proposal uses a stable routing session across replay arms and retries. The existing resolved-model checks reject changes in identity. Local Ollama and explicit model selection remain available.

## Consequences

Verified feedback reuses existing evidence. Full-auto may incur additional charges for each selected project. A router restart or pin expiry can invalidate a comparison. The separate synthetic Python suite retains its own configuration.
