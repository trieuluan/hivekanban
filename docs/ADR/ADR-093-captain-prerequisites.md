# ADR-093 Captain prerequisites and execution scopes

**Status** Accepted

**Date** 2026-12-15

## Context

An authorized inspection can establish that the running service differs from the requested revision. Repeating that inspection or treating a related card as a dependency can stall verification indefinitely. Authorization to inspect the current environment does not cover preparing a new one.

## Decision

The backend derives remediation.plan alongside each finding's execution state. Pending decisions, holds and work in flight take priority. The plan gives Captain the current version, reserved session, direct children and evidence leads. The execution guard remains authoritative. A split verification task can consult its source and the source's children without inheriting their grants or their merge obligations.

Use existing issue tools to inspect direct children and assign required work in a dedicated workspace. Record a sub_issues dependency through remediation_await_evidence only after assignment. The backend captures the exact child IDs within the project. Reassess after every captured child is Done and the set still matches. A cancellation, deletion or reparenting requires review. Related cards never satisfy this check. Projects with custom terminal labels require review unless the terminal label is Done. A wake permits preflight review only.

A task goal maps to a resource and effect before execution. The existing local pair supports schema metadata. Registered staging and demo targets retain the fixed program and restrictions in ADR-091. A disposable container supports one execution of the offline-v1 contract in ADR-079. A worktree, child card or chat summary cannot grant a new effect.

For a single reviewed local rehearsal, an operator can register an offline_setup map in the existing project object in task-test-targets.json. Each key is a full card key. Its value has exactly two fields, revision (full lowercase Git SHA) and image (immutable local sha256 ID). The image must meet ADR-079 and match the clean checkout. Registration alone grants nothing. The direct Owner must assign the one-time offline operation through ADR-092. No arbitrary commands, image tags, host mounts, credentials or network access are accepted.

A blocked setup or isolation finding can consume this assignment while retaining its existing schema scope. Verify the current ticket, task, session, target and reservation again during the atomic claim. The existing offline runner owns cleanup, bounded output, expiry and settlement. A failed or interrupted claim stays spent. A successful fixture cannot establish deployment identity, broker ownership or acceptance.

## Consequences

Task delegation requires a configured verifier that can return structured JSON. If unavailable or ambiguous, leave authorization unchanged. Keep the existing Owner controls. No task-specific exception or automatic migration on the current database is introduced. The trust boundary remains the local backend, approved images and registered programs. This feature does not sandbox arbitrary shell sessions.
