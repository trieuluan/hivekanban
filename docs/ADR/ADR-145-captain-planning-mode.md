# ADR-145 Captain planning and mockup review

**Status** Accepted

**Date** 2026-12-23

## Context

A design request previously enabled Plan-First on every new design card. Even a small mockup needed a plan and a plan review. The Captain HTTP service also runs without the session context used by older MCP clients.

## Decision

Settings → Captain stores a planning preference in `captain-policy.json`. Existing settings default to Auto. Captain supplies structured complexity flags at dispatch. Auto plans complex work, Always plans new work by default, and Manual waits for an explicit request. The dispatcher honours an explicit planning choice before applying profile defaults. Existing pending and approved plans retain their review state.

Captain can pass `plan_first: false` to request direct execution. Omitting the field leaves the decision to the policy. The MCP handler checks the selected planner before enabling the issue workflow. A native plan can use the default executor profile with the Plan permission policy.

For a direct design with mockup approval enabled, Crew receives an artefact-only brief. Captain presents the result in chat, uses the existing In Review state and waits for your approval before handing off implementation. This is a workflow instruction. It does not create a separate sandbox or a revision-bound plan. For planned designs the existing plan review covers the attached mockup.

## Consequences

Changing the preference affects future dispatches. It does not release a pending approval, restart an approved plan or change the permissions of managed offline stages. Approval to implement a design does not authorise a merge, push or release.
