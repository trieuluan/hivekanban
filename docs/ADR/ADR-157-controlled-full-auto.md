# ADR-157 Controlled Full-auto

**Status** Accepted

**Date** 2026-12-26

## Context

The recording, proposal and replay mechanisms in ADR-152 through ADR-156
can evaluate changes without altering an installed extension. Requiring an
owner decision on each generated review tip makes unattended learning slow.
Unrestricted promotion of arbitrary instructions would let replay content
influence future tool use.

## Decision

Select a project in **HiveMind → Overview**, enable recording and choose a
replay engine. Confirm background access once per project. Local Ollama
works independently of HiveRouter. Router runs require a selected model.
The Codex option also requires the pinned image from ADR-156 and a model
supporting Responses. Provider costs and data retention may apply. Use only
projects suitable for the chosen provider. The provider can see task titles,
guidance, selected source context and, for Codex, local dependencies, test files and
shell output. Re-enable existing Codex grants after the preflight migration
to opt in to the expanded context.
Router outcome sharing and synthetic benchmarks remain separate options.

The worker handles pending learned skills and pinned overlays with the exact
built-in review template from two independent failures of a known check.
Owner approval remains mandatory for arbitrary instructions including prompt
edits, scripts, custom skills and changed templates. Never automatically
approve repository edits, installed extension changes or permissions.

- Inspect up to 100 recent completed executions, preferring the same check.
  Try up to twelve changed Node tests or Python unittests per execution
  with up to eight modified source files. Skip tests already passing on the
  original commit and tests failing on the reference. Keep searching until
  one qualifies. Codex sessions require Node. Cargo checks have no eligible
  replay runtime yet. Ineligible proposals stay pending.
- For automatic Codex sessions, follow static relative imports and local
  file references from the selected files and test. Only the test comes
  from the reference commit. Read approved source extensions from tracked
  regular blobs in the original tree. Reject changes to support files.
  Bound this workspace to 40 files and 2 MB. Compare the failing test
  summary on the subset with the original before inference. Dynamic paths
  and external packages may be unavailable. A mismatch skips that test.
- Reserve one of five pairs per project per rolling 24 hours at the first
  inference request. Local preflight skips consume no model slots. An
  attempted request counts even if its response fails. Keep reservations
  across restarts and mode changes. A pair
  permits ten bounded agent calls or eighty CLI calls. Starting a new grant
  clears the scoring window. Manual trials and synthetic scores never vote.
- Check that the reference passes and the original fails with exit code 1.
  Use fresh offline containers for both arms without lifecycle scripts.
  Require five distinct issues and result commits under one grant, one
  resolved model, at least one improvement and no regression. A lost pass
  rejects immediately. ADR-158 also allows measurable efficiency gains across equally passing pairs. Recheck the
  target, proposal, grant and supporting failures before activation.
- Record which guidance was materialized for each supported execution.
  Roll back only an auto-activated version if its latest two verified runs
  of the same check fail on different issues. This is a conservative stop
  rule. It does not establish that the guidance caused either failure.
  Manual reactivation creates a new version outside the automatic guard.

## Consequences

The Overview shows the daily budget, selected tests, skips and failure
stages. Diagnostics omit source, model answers and raw test logs. History & Rollback
records decisions and the replay list retains test results. A stop revokes
automatic replay and monitoring. It preserves active guidance. An in-flight
provider request may complete. A future run can use the previous behavior
by disabling or rolling back the guidance. Project repository files and
provider settings remain untouched.
