# ADR-155 Multi-file agent replay

**Status** Accepted

**Date** 2026-12-26

## Context

The single-edit comparison in [ADR-154](ADR-154-project-task-replay.md)
cannot measure repairs spanning several files. A project script must never
receive credentials or a network connection to perform model inference.

## Decision

In **HiveMind → Benchmarks**, choose a recorded execution and a test file,
then select **Run agent workflow**. Select an optional pending prompt, skill
or overlay for paired trials. Both arms begin with the original commit.
Leave the comparison on recorded commits for one agent run without a proposal.
Script proposals continue to use the fixed lifecycle comparison.

The server needs both the pinned Python image for the agent and the selected
test runtime from ADR-154. The controller is a built-in Python agent running
in a separate offline container. It communicates via JSON lines on standard
input and output. Its available actions are plan, propose edits, test and
review. It cannot request a shell command, arbitrary URL or extra host path.
HiveDeck brokers inference and constructs a new offline test environment from
Git blobs for each valid candidate. No host workspace or Docker socket is
mounted. The controller receives no credentials.

1. Select one to eight tracked text source files, one per line. Exclude the
   selected test. Small files are read in full. For files over 8 KiB the
   original excerpt spans up to 60 lines around the first recorded change
   and must be unique. Combined initial context is limited to 32 KiB.
2. Run the original verification once and pass its status to the planner.
   Enable lifecycle scripts to include setup, dev server, cleanup and archive.
3. Apply at most 16 ordered literal replacements as an atomic batch.
   Invalid batches leave the last candidate intact. The next attempt can
   use line numbers. Rebuild from the original snapshot with accumulated
   edits and run the same test. Report failures for up to two repair attempts.
4. Review the last tested result. A review cannot turn a failure into a pass
   or approve a HiveMind proposal. No candidate is applied to the checkout.
   The agent has a ten-minute budget per arm and up to five inferences per arm.

## Routing and data exposure

- For direct Ollama, set HIVEDECK_BENCHMARK_OLLAMA_PORT and
  HIVEDECK_BENCHMARK_MODEL. Use a local installation with cloud access disabled.
- For HiveRouter, set its loopback port in HiveDeck and configure
  HIVEDECK_ROUTER_API_KEY if required. Prefer a dedicated restricted key.
  Choose an ID advertised by /v1/models, including an enabled Auto policy.
  The same key lists models and performs chat requests. Models must support
  non-streaming chat and structured replies. A change of reported model
  aborts the comparison. Auto can contact a different provider before the
  response is checked. Restrict allowed destinations at the Router.
- The title, selected source context, guidance, plans and execution outcomes
  are model inputs. Sending failed verification output is optional and capped
  at 2 KiB per attempt. It may include private information. Router runs
  require explicit selection and per-run confirmation. Provider logging and
  retention are independent of HiveDeck.
- The replay report records route, model, calls, files changed, stage status,
  timings and review verdict. It omits source, edit text, prompts and raw logs.
  Only the last tested candidate supplies the final stage rows. A successful
  selected test is limited evidence and does not establish full task completion.

## Verification

Run the Rust replay tests in ADR-154 and the agent protocol tests with
`python3 -B crates/server/src/routes/hivemind/replay/test_agent.py`.
For live checks use a disposable database, a dedicated local Router and a
local model. Check the original test fails, both files change, the same test
passes, cleanup completes and the checkout remains unchanged.
