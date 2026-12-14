# ADR-086 — Task origins and independent verification

Status — Accepted
Date — 2026-12-14

## Context

ADR-085 owns required work. Making a deferred acceptance test a child would block its source. A related edge alone does not identify a repository or a reviewed revision.

## Decision

Use the existing parent link for required code. Merge a stacked child into its parent before Done. A root prerequisite remains independently based but still gates the parent. Ambiguous automatic choices require an explicit selection. Starting a task never updates project defaults.

Independent splits carry immutable task_origin metadata. Bind one source issue, workspace, repository and full commit in the same project. Include those references in a fresh Crew prompt. Use the destination description for remaining criteria and artifact references. Do not copy transcripts, grants or runtime authority.

- Verification pins a local branch under hivedeck/verify at creation. The application blocks Git promotion and retargeting. Fixes belong on a separate code issue.
- Follow-up work uses the configured project base once the source revision is reachable or a recorded direct squash with the identical tree is reachable. Ambiguous rebases require review.
- Neither mode adds a completion dependency on the source. Plain related links remain informational.

## Consequences

Pins keep revisions reachable across squash and workspace cleanup. They persist until explicitly retired. Git promotion guards apply to HiveDeck operations. They do not sandbox a developer shell. Historical remediation runs are retained for audit and budget enforcement. A previous issue's execution cannot choose a new Crew session.
