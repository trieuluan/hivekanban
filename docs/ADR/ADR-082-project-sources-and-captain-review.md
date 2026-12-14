# ADR-082 Project sources and Captain review

**Status** Accepted
**Date** 2026-12-14

## Context

A project Captain runs outside Git. An index rooted in that directory can describe chat attachments. A dormant Captain can miss Crew completion or a dependency change. Restarting a session must preserve the approval ledger.

## Decision

Keep a private session directory. At launch, map the selected stdio codemap plugin to verified registered Git roots via child environment references. Separate servers handle up to twelve repositories. CodeMap owns local cache freshness. Captain checks identity and reads source directly when index evidence is incomplete. Global Captains retain per-card resolution.

Session status compares Git common directories, target tip, merge base, revisions and working changes. Review compares changed paths with up to four other active project workspaces per repository. Missing or partial data is inconclusive. Compare the latest verification report with its session and checkout before relying on it. No patch, filename inventory or test log is added to automatic notices. Runtime identity still requires ADR-080 and ADR-081.

Queue review events for Crew completion or failure and terminal children or blockers. The backend project loop checks current relationships, running work, pending wakeups and board state. Active findings keep their own remediation scheduler. A receipt prevents late delivery from consuming a newer event. Send at most one reminder after two minutes per event in normal operation. A crash between launch and recording delivery can repeat a notification. Each turn rechecks authority and current evidence.

## Consequences

A notice requests assessment. It cannot grant execution rights or imply successful completion. A terminal dependency may be cancelled. Existing verification, approval, merge and deployment rules remain in force. No historical executions are replayed on migration.
