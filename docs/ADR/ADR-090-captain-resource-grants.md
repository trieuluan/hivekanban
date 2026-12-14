# ADR-090 Captain resource grants and runtime evidence

**Status** Accepted

**Date** 2026-12-15

## Context

A local inspection could stall when a new decision omitted a service name or when the tool needed a database role that discovery deliberately withheld. Repeating a chat instruction could neither establish identity nor authorize a resource.

## Decision

Keep the existing MCP entry points for status, runtime preflight, owner requests, dispatch and reporting. Define inspection resources once in api-types. The server resolves local targets, claims a version under a transaction and records observations. Only the server runs the constrained adapter. Never accept executable SQL or a command from the caller.

Use the same execution projection in the Captain inbox and session status. Investigation can proceed before implementation. The dispatch gate still requires plan, budget and fresh evidence. An Owner pause invalidates the claim for completion. A failed or interrupted inspection cannot automatically replay on the same target.

You can include public table names in a local read option. The confirmation must match the option and version exactly. Bind this grant to the decision and its first verified local container pair. Recheck identity around the read. Reuse only subsets of the table list. The adapter compares the worker address and database role with active connections and returns bounded catalog metadata and an optional Alembic revision. No business rows are part of this permission.

New saved inspection grants expire after 24 hours and can be revoked in Captain settings. Once remains the default for individual inspections. Existing exact rules keep their original matching requirements and lifetime. Existing prose conveys no additional resource rights. Historical observations never transfer authority.

A recent unique project service ID can resolve a missing name only after validating the deployment again. Watch runtime identification, database pairing or deployment of the checkout through the existing discovery lease. A typed event reopens preflight once per version and condition. A different deployed revision can support diagnosis only.

## Consequences

A new inspection within the supported resource types needs no new MCP method. A different kind of effect still needs a trusted adapter. This contract does not sandbox arbitrary Crew processes. The project retains its existing executor restrictions and Owner gates for deployment and external operations.
