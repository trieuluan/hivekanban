# ADR-080 — Inspect local runtime before handing a reservation to Crew

**Status** Accepted
**Date** 2026-12-14

## Context

ADR-075 requires a setup check before dispatch. The Captain cannot use a shell and a normal Crew launch would consume the grant. Asking Captain to repeat a source review cannot verify a running service. The Owner should not have to gather technical identifiers or transcribe results.

## Decision

Use a separate server inspection worker for local observations. Keep the Captain's tool restrictions. The worker accepts a closed set of recipes and runs independently of the Crew dispatch budget. The worker never executes an agent prompt, arbitrary command or client SQL. It reuses the isolated Docker CLI configuration from ADR-079.

### Choosing a boundary

Captain submits a typed target proposal through `runtime_preflight` using verified project evidence. Unknown targets remain unresolved. The server validates the proposal, binds it to a new version and waits. In Execution requests, review the proposed target and scope. The approval contains only the finding code, version and duration. The server resolves the immutable target and checks the reservation again under a write lock. You can approve a single inspection, or remember it for a Crew session, card or project. The default is once. Only subsequent approvals with identical project, finding code and decision text can reuse the pinned targets. A session rule takes precedence over a card rule, then a project rule. You can revoke a rule in Captain settings under remediation. Revocation stops future claims. A running inspection can finish. A completed card expires its card rule.

- **Image** checks an immutable local digest and temporarily binds one to four unprivileged IPv4 loopback ports. It drops the sockets before returning. A later launch still needs to check availability.
- **Container** checks one running Docker container by full ID. Output includes the image ID, start time and counts of mounts and networks.
- **PostgreSQL** requires a trusted, pinned PostgreSQL container with the standard local psql binary and socket, a pinned source container, a database and a role. It requires a single common network with distinct private IPv4 addresses. It counts matching source connections in the selected database in a read-only transaction with short timeouts and rollback. It checks identities again afterwards. No credentials are accepted. A matching connection cannot prove exclusive ownership, account identity or application readiness.

Captain can use `runtime_preflight` for an eligible saved rule. It provides only the Crew session, code and version. The loop also checks eligible rules before asking the model for a plan. Both paths claim the same reservation under a write lock. Each decision gets at most one automated check. Missing tools, a failed probe or an interrupted worker leave the grant reserved. After 60 seconds a lost claim is visible as interrupted. Only an explicit new inspection or independent evidence can advance it.

A successful check wakes Captain to review observations. A `runtime-inspection` setup report requires the original checkout, a fresh observation (at most ten minutes), four concrete setup checks and the current version. Crew dispatch rechecks the receipt and uses the original atomic grant transaction. No inspection releases a trading halt, starts a service, starts Demo or authorizes network access.

Only the inspection worker records runtime observations. Existing evidence remains in the audit history. Pending historical reviews return to Captain review with their execution grant retired.

### Observing progress

Track the actual execution of each automatic notice. A running reservation without a process is shown as launching. A second notice after two minutes asks for a concrete transition. If that turn ends without a transition, show the missing outcome in the inbox. An explicit reminder never grants a new turn. Free-form chat alone is not evidence of dispatch or approval.

## Consequences

Projects can opt in incrementally. Existing grants have no inspection rules on upgrade. General-purpose Crew agents retain the normal preflight gate. Supporting another observation requires a reviewed recipe and tests. Local API access follows the single-owner trust model of ADR-079. The Owner routes are not exposed as Captain tools.
