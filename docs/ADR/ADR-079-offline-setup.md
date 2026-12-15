# ADR 079 — One offline check per external reservation

Status — Image registration and runner superseded by [ADR-096](ADR-096-isolated-plan-execution.md) on 2026-12-16. The following describes the historical implementation.

## Context

Captain can inspect local evidence during preflight. A missing runtime rehearsal may require temporary storage and process execution before the reserved Crew turn is available. Repeating source inspection cannot supply that evidence.

## Decision

Offer a dedicated offline check in the owner decision dialog for a reserved external turn. The owner chooses a trusted, credential-free image by immutable local ID. No model, general-purpose shell command, MCP launch tool or automatic retry is involved. Only an active, clean, single-repository Git worktree is supported. Existing reservations stay idle on upgrade.

The server verifies the image contract before claiming a slot. The claim atomically advances the finding version and stops polling. A completed check must still match that version, original session, active grant and checkout. Pausing or replacing the decision invalidates the result. A failed or interrupted attempt stays stopped. The original grant remains subject to the existing approval and dispatch checks.

Success wakes Captain for preflight review. Captain must evaluate the approved scope, report the four setup observations with test identifier `offline-v1`, and read the current state before dispatch. Keep the original ten-minute expiry. An expired probe requires fresh independent evidence. Offline success alone cannot establish external account identity, ownership, connectivity, or acceptance.

## Image contract

1. In a clean checkout, build a reviewed Linux image with the application and a fixed executable at `/hivedeck-offline-check`. Exclude credentials, local data, and environment files from all layers. Use no declared volumes. Set labels `io.hivedeck.offline=v1` and `org.opencontainers.image.revision` equal to the full Git commit. The owner is responsible for verifying image provenance and test implementation.
2. The executable receives one argument, the expected full commit. Compare it with an independently embedded build revision. Exercise the actual runtime, isolated temporary storage, destination restrictions using offline fixtures and cleanup. Exit nonzero on uncertainty. Write only one JSON object to stdout within 1024 bytes. The revision must be the full observed commit. All four flags must reflect actual checks.

```json
{
  "revision": "<observed full commit>",
  "runtime": true,
  "temporary_storage": true,
  "target_restricted": true,
  "cleanup": true
}
```

3. Obtain the local ID with `docker image inspect --format '{{.Id}}' IMAGE`. In the reserved finding's decision dialog open **One-time offline check**, paste the full ID and approve. A missing image or unavailable local Docker fails before starting a container.
4. Docker uses the local Unix socket, an empty CLI configuration, no pulls, no network, no host binds, a read-only root, uid/gid 65534, dropped capabilities, no new privileges and a 64 MiB temporary filesystem at `/tmp`. The check has 60 seconds, one CPU, 512 MiB memory and 64 processes. HiveDeck validates container configuration, exit status and output, then removes the container. Review the result in the same dialog.

## Consequences

The image reports the application observations. HiveDeck verifies the execution boundary independently. Running prebuilt code requires trusting the selected image and local Docker daemon. A server crash may leave a container named `hivedeck-check-…`. Inspect its identity and cleanup before supplying independent evidence. A claimed slot is never automatically replayed. Projects without a compatible image can still provide independently verified setup evidence through the original workflow.
