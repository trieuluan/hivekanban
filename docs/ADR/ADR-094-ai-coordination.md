# ADR-094 Captain planning and bounded execution

**Status** Accepted
**Date** 2026-12-15

## Context

A blocked inspection can leave independent prerequisite work undiscovered. An execution hold and the ability to review evidence have different lifetimes. The procedural instructions of ADR-093 and the review exclusions of ADR-082 interfered with each other.

## Decision

Captain owns decomposition, planning and evidence review. Crew chooses technical methods within its own verified scope. Context publishes facts, direct children and evidence leads. A change of plan has no authority. Backend checks the concrete resource, effect, session, version, budget and holds at execution. Existing approval, plan, verification and Git constraints remain binding. A child never copies a parent reservation.

Reuse durable review receipts for blocked setup and child results. Claim with a short lease before dispatch. A changed receipt survives stale delivery. Suppress unchanged reviews, running work, sleeps and pauses. A dependency result is a reason to inspect evidence, never an automatic retry. Keep the existing ledger for audit and pending decisions.

## Consequences

This supersedes the action selector in ADR-093. Clients should read dependencies and execution facts. Existing grants and decisions remain valid within their original bounds. Pending setup rows are reconciled on migration. Restarting a Captain does not grant access or replay an effect.
