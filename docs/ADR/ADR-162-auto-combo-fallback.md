# ADR-162 — Per-role Auto fallback

Status **Accepted**

Date 2026-12-27

## Context

Two roles can use the same Auto policy and have different previous combos. A global policy-to-combo mapping would lose that distinction.

## Decision

Keep the current assignments and their previous combo names separately in HiveDeck. The user can choose another live combo or explicitly disable backup for each Auto role. A policy change retains that choice, including an explicit opt-out. Assigning a direct combo or the agent default clears the backup. No provider credentials or combo members are copied.

At launch, use the advertised policy capability and the current combo catalog to construct a request such as `auto/balanced~coder`. A router that lacks the capability receives a plain policy. Explicit model selections keep precedence. The dashboard sends role navigation and refresh events through its embedding window. Only messages from the expected iframe and origin are accepted.

## Consequences

HiveRouter resolves the live combo once if the initial Auto pool is empty and the key permits both routes. Local, Free, a price cap, a 1M context marker and tool continuations prevent switching to an unconstrained combo. A request already sent to a provider does not trigger this path. Standalone clients can continue to send plain model, combo or policy names.
