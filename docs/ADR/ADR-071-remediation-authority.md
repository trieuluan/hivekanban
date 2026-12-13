# ADR-071 Responsibility for remediation decisions

**Status** Accepted
**Date** 2026-12-14

## Context

Asking the Owner to resolve ordinary technical uncertainty interrupts work. Automatically granting another Crew turn can exceed the approved scope. The existing five-minute review window could also return a completed run to the Owner before Captain assessed it.

## Decision

- **Crew** handles reproducible defects and targeted evidence checks within the existing card budget.
- **Captain** chooses implementation details and routes work under the existing policy. When evidence checks are enabled, Captain can open one `CAPTAIN_REVIEW` for a new root cause on a card without open findings. This records a pending evidence gap with the question and original Crew session. Captain analyses it in the current turn. The ledger blocks Crew launches and suppresses Owner prompts during this step.
- **Owner** decides changes in behaviour, permissions, scope or accepted risk, confirmed external limitations and unresolved holds. An explicit pause stays in effect until the Owner changes it.

Captain reports the conclusion through the same session and finding code. A verified pass, a concrete defect or a targeted evidence check requires changed evidence. A design decision or external limit can escalate immediately. Reopening the same question cannot reset a budget. Owner grants that specify a session can only be consumed there.

Captain receives separate review notices for pending questions and completed runs. These notices convey no execution authority. New completed runs stay in review until reported. Legacy runs retain their old expiry so the migration does not resurrect old decisions.

## Consequences

Classification, the quality of evidence and Captain's read-only research instructions depend on the agent. The shared backend enforces the hold, version, session and Crew budget. No additional Crew attempt is issued by opening a question. If Captain is offline, restart it to continue review. Existing Owner decisions remain in force.

## Local scope continuation (2026-12-14)

An Owner may explicitly approve up to three offline turns for one edit scope, including its first turn. The default remains one turn. Existing grants and read-only decisions never inherit this budget. Only the original Crew session can consume it. The server constructs the local task from the saved decision and evidence on each launch.

After each completed reservation, Captain supplies the current review version and concrete evidence. The ledger accepts strictly increasing milestones (environment ready, change ready, test advanced). A repeated stage, unchanged evidence, exhausted budget or blocked step parks the card without requesting another approval. A verified pass closes it. A new scope requires an explicit expansion report with a decision brief. Paused work still blocks Review and Done.

The ledger enforces session, version, stage and turn count. Evidence quality and semantic scope are assessed by Captain. Offline instructions complement existing executor controls and do not provide OS-level isolation.
