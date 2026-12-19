# Finished workspace cleanup

Status — Accepted

The explicit cleanup action for Done and Cancelled cards can stop development servers that HiveDeck still manages. This narrows the service retention rule in ADR-077 for this action only. Background pruning, ordinary deletion and Docker services keep their existing protections.

The dashboard confirms a snapshot of eligible IDs. Kanban submits the IDs in its selected project or column. The server rechecks links, status, pins, dependent workspaces and process ownership. Archive state is independent of eligibility.

On Unix, a live dev server handle from the execution store identifies its process group. The preview permits holders in those groups. Only the execution service stops a managed server. An lsof result, an executable name, a working directory or an orphaned process alone cannot authorize termination. Docker mounts, other holders, running agent turns and incomplete checks retain the workspace. The final usage check exempts no processes.
