# ADR-154 Project replay and isolated lifecycle checks

**Status** Accepted

**Date** 2026-12-26

## Context

The synthetic suite in [ADR-153](ADR-153-isolated-hivemind-benchmarks.md) measures
small coding tasks. A project regression needs an actual test, a recorded pair
of commits and a way to try scripts without modifying an active workspace.

## Decision

Open **HiveMind → Benchmarks**, choose a project, then use **Project replay &
lifecycle**. This is an explicit run. Enabling automatic synthetic trials
does not grant access to project code for model requests.

Use a local Docker daemon on a Unix socket and pull the required image first.
The server never pulls an image during a run.

```sh
docker pull node@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
docker pull python@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e
```

| Selection | A | B |
| --- | --- | --- |
| Recorded execution | Original commit | Final commit |
| Pending Captain prompt, skill or overlay | One edit with existing guidance | One edit with proposed guidance on the same original commit |
| Pending setup, dev or cleanup | Saved scripts | Substitute only the proposal on the same final commit or HEAD |
| Current HEAD without a proposal | Current lifecycle | No second run |

Only completed, retained coding executions with an issue, linked repository and
two distinct recorded commit IDs are candidates. The selector lists up to 500
recent records across projects. Each run targets one repo and one execution.
A missing commit must be restored locally. The runner never fetches it.

Select an individual tracked test file from the final commit. The server uses
the same file for both arms and checks its digest immediately before running
`node --test` or `python -m unittest`. Choose self-contained tests. Imported
helpers come from each arm's own tree. A failed test may reflect a missing
dependency. Inspect the stage and reproduce locally before accepting a proposal.

Guidance replay requires HIVEDECK_BENCHMARK_OLLAMA_PORT and an installed
HIVEDECK_BENCHMARK_MODEL. Use a trusted local Ollama service with cloud access
disabled. The server sends two requests to its loopback chat endpoint with the
card title, guidance and at most 60 lines of the selected original file around
the first changed line. Location is derived from the known solution. The model
must produce one literal replacement inside that excerpt. Invalid edits block
verification. This diagnostic cannot measure full multi-file agent execution.

## Isolation and consequences

The server reads Git blobs directly, ignoring checkout edits, symlinks,
submodules, filters and common credential paths. This is not a secrets scanner.
Review tracked contents and instructions before running. Each arm gets a
separate non-root container with read-only root, no capabilities, no network,
no published ports, no host mounts and temporary filesystems. Limits include
192 MiB and 30,000 regular files per source tree, 768 MiB memory, 96 processes,
one CPU, 25 seconds per shell stage and a 180-second container lifetime.
There is no execution fallback on the host.

Scripts use Alpine sh from the repository root. Setup runs first. The dev
server must survive three seconds or accept a connection on the requested
loopback port. Verification depends on both. Cleanup and archive are attempted
even after ordinary command failures. Running archive here exercises the
configured script only. It does not archive the real workspace. Scripts requiring
Git metadata, host services, package downloads or macOS APIs may fail.

Reports store commit IDs, image, selected paths, proposal fingerprint when
present, stage results and timings. Source, generated edits and script output
are excluded. Reports do not update card outcomes, provider feedback or
approval state. Editing the proposal during approval invalidates linked reports.

## Verification

```sh
cargo test -p server --lib hivemind::replay -- --include-ignored
cd packages/web-core
node_modules/.bin/vitest run src/pages/hivemind/model.test.ts
```

The ignored integration test requires Docker and the pinned Node image.
