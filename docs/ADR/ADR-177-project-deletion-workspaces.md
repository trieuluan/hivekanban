# ADR-177: Project deletion with opt-in workspace cleanup

Status: Accepted
Date: 2027-01-01

## Context
Deleting a project drops its card–workspace links and left crews running.

## Decision
`/v1/projects/{id}/deletion`: GET previews, POST deletes. The client sends the exact confirmed
workspace IDs and the server re-checks each. The project record goes first; then crews stop and
each workspace is cleaned synchronously (record kept on failure). `project_deleted: false`
guarantees nothing was touched.

## Consequences
Retry authorisation lives in memory: after a server restart leftovers are cleaned from Spaces.
