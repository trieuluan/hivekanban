# ADR-156 Codex CLI replay

**Status** Accepted

**Date** 2026-12-26

## Context

[ADR-155](ADR-155-multi-file-agent-replay.md) limits the built-in agent to
small edits. Some tasks require shell tools, whole source files, new modules
and repeated tests in one working directory.

## Decision

In HiveMind → Benchmarks, choose a recorded execution, Node, Run agent
workflow, HiveRouter and Run a Codex CLI session. Select a model supporting
streaming Responses and the HiveRouter model identity header. Confirm each
run. The other replay modes have no dependency on this image or HiveRouter.

Run `scripts/build-replay-codex.sh` on the local Docker host. The script
uses npm and the Node image pinned in ADR-154. Give the printed
`HIVEDECK_CODEX_IMAGE` value to the HiveDeck server process. Configure the
Router port and, if necessary, a restricted `HIVEDECK_ROUTER_API_KEY`.
Rebuild and update the image ID when changing CLI versions.

The session runs Codex exec with a disposable home and no nested sandbox.
Docker provides the isolation boundary. The process has a read-only root,
no host mounts, no Docker socket, no external network, no capabilities and
no provider credentials. Its loopback adapter relays Responses through a
bounded standard I/O protocol. HiveDeck fixes the destination and model,
checks the reported model and limits each arm to 40 calls and 20 minutes.
A/B runs start independent sessions. Provider calls may incur charges.
An Auto policy may contact another provider before a change can be detected.

The CLI receives the task title, guidance, baseline status, up to eight
selected source files (1.5 MB total) and the reference test (500 KB).
It can execute shell commands and send source, test contents and command
output to the model. Select only files suitable for that provider. Include
dependencies required by the test. The CLI works on this subset of the
repository. Lifecycle scripts run separately against the full filtered
snapshot for baseline and final verification.

At completion the broker accepts text edits and up to eight additional
source files (256 KiB each, 2 MB combined changes). Reject hidden paths,
links, deletion, edits to the verification file and collisions with
unselected baseline paths. Rebuild a clean archive from Git objects and
verify against the original reference test. Never copy session state or
apply edits to the checkout. The report records model calls, changed and
created paths, and verification outcomes. Human review is still required.
