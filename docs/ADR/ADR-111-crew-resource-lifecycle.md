# ADR-111 Crew resource lifecycle

Status — Accepted, supersedes the Resource Manager paragraph of ADR-109

Workspace archival retains source and potentially large tool output. A finished
card alone conveys no ownership of files, containers or system processes.

Separate cache pruning from workspace deletion. Record cache boundaries at the
start and end of Crew runs. Older caches require explicit review. Scope candidates
to registered linked Git checkouts, generated directories with tool-specific
evidence and Git ignore checks. Exclude shared and tracked data. Revalidate
inventory and activity at commit time. A failed Docker probe requires explicit
acknowledgement for manual cache pruning and prevents automated pruning.
Keep workspace removal under its existing independent usage checks.

Default automatic pruning to off. Per-project settings override machine defaults.
Keep audit records independent of workspace deletion. Scratch and process groups
remain under executor ownership. Browser login profiles, logs, attachments,
external services and shared caches must not be deleted based on size or age alone.
