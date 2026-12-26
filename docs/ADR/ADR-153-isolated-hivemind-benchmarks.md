# ADR-153 Isolated HiveMind benchmarks

**Status** Accepted

**Date** 2026-12-26

## Context

Observed card pass rates depend on task difficulty. Comparing a pending change
on the same inputs can expose regressions before the Owner adopts it. Running
a proposed shell command in a developer checkout could change real files.

## Decision

Compare pending Captain instructions, learned skills and extension overlays on
three synthetic Python expression tasks. The baseline is the saved prompt, no
new skill, or the original skill. The candidate uses the proposed replacement,
new skill text, or original plus overlay. Scripts are excluded. The harness
sends guidance as system text. It does not reproduce every CLI adapter.

Each pair uses separate conversations, temperature zero, 128 requested output
tokens and identical inputs. Alternate order AB, BA, AB. Abort on model changes,
stale sources, transport failures or missing infrastructure. The model receives
no test vectors or project files beyond the guidance. Never auto-approve.
Any lost pass is a regression even if another case improves. Three pairs are a
small diagnostic, insufficient to establish a general quality or speed gain.

The fixed grader accepts a limited Python expression grammar. It runs an
offline self-test, then starts a fresh Docker container for each answer. It
uses the immutable image below, a read-only filesystem, no host mounts, no
network, an unprivileged user, no capabilities and CPU, memory, PID and
wall-clock limits. Only answers travel over stdin. No host execution fallback.
HiveDeck records model, suite, task, arm, pass/fail and request time. The
provider and Router can have their own request logging and latency telemetry.
Benchmark results never count as card outcomes or verified Router feedback.

## Configuration

1. Use a local Docker daemon. Prepare the pinned image once.

   ```sh
   docker pull python@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e
   ```

2. Set the following in the environment of the HiveDeck backend and restart.
   For standalone Ollama use an installed chat model and its loopback port.

   ```sh
   export HIVEDECK_BENCHMARK_MODEL=qwen2.5-coder:1.5b
   export HIVEDECK_BENCHMARK_OLLAMA_PORT=11434
   ```

   For HiveRouter unset HIVEDECK_BENCHMARK_OLLAMA_PORT and set
   HIVEDECK_BENCHMARK_MODEL to a provider/model ID or an enabled auto policy.
   Set HIVEDECK_ROUTER_API_KEY if required. The server uses the configured
   Router port. Restrict the key to approved providers before enabling Auto.
   Instruction text can reach a cloud provider. Six requests may incur charges.

3. In HiveMind → Benchmarks, run one saved proposal or select a project,
   enable recording and opt in for future proposals. Automation binds to
   the model selector and loopback port. Re-enable after changing either.
   Existing pending items require a manual run.

## Consequences

One run at a time. Disabling recording or automatic trials cancels queued
jobs and stops future calls on running jobs after the current request.
Interrupted jobs require a manual retry. Approval remains independent.
Editing the proposal during approval invalidates its saved results.
No script execution, replay of private repositories or training of weights.

## Verification

Run the queue and UI tests using the normal workspace commands. The Docker
and live tests require explicit invocation. Use a disposable Router instance
with one connected provider, Auto, local recording and feedback enabled.
Set HIVEDECK_TEST_ROUTER_PORT and a dedicated HIVEDECK_ROUTER_API_KEY.
HIVEKANBAN_ASSET_DIR must be a new path inside the canonical temporary directory.

```sh
cargo test -p server --lib hivemind::benchmark -- --ignored --nocapture
```

Confirm the event UUID printed by the test matches the verdict and revision
in the isolated Router auto_attempts table. An empty outbox alone cannot
distinguish delivery from permanent rejection.
