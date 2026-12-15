# ADR-096 One-time execution of an isolated project plan

**Status** Accepted
**Date** 2026-12-16

## Context

An approved design can specify several operations on one disposable environment. Asking for each step separately obscures the scope. Treating a planning turn as a successful test also obscures the result.

## Decision

You can authorise one integrated job from an idle Crew session by reviewing the exact checkout, source paths, image, migration and package digest. The confirmation lasts three minutes. Approval and reservation commit together. Ordinary plan approvals retain their existing scope. Running planners must finish before a job starts.

You can also explicitly delegate this goal to Captain through a direct Owner turn. The existing independent verifier must agree on the parent and effect. The server selects the registered, approved direct child with exactly one active Crew session. The child receives no persistent grant. An existing schema reservation remains read-only. Context, links, prompts, ticks and historical approvals confer no new authority.

Register reviewed targets in your local asset directory in `task-test-targets.json`. The following placeholders are deliberately invalid.

```json
{
  "<project UUID>": {
    "isolated_children": {"APP-12": "APP-13"},
    "isolated_test": {
      "APP-13": {
        "revision": "<full lowercase Git commit>",
        "image": "sha256:<64 lowercase hex digits>",
        "migration": "<exact Alembic revision>",
        "paths": ["backend", "migrations", "alembic.ini"],
        "attempt": 0
      }
    }
  }
}
```

Review every selected tracked file for sensitive content. The server sends a Git archive of the specified top-level paths to an immutable local runner image. Never store credentials in that image. Install the executable `scripts/isolated-test/hive-isolated-test` at `/usr/local/bin/hive-isolated-test` in a trusted image with the label `io.hivekanban.isolated=v1`, no declared volumes, GNU timeout, Python, project dependencies, Alembic, psycopg and PostgreSQL tools on PATH. Provide a reviewed executable `/usr/local/bin/hive-check` that checks your application against the temporary database, returns zero only on success and accepts the migration revision as its sole argument. The image must support UID and GID 65534. Keep the image and all dependencies local.

## Consequences

The job has no host mounts, network or published ports. It runs on a read-only root filesystem with temporary storage, a five-minute command timeout and bounded resources. The backend records the exact plan metadata, source digest, Crew, optional Owner turn and result. The server removes the container by ID and reports success only after cleanup. A disconnected browser does not stop cleanup. After a daemon failure or server crash, check the recorded run ID against the container label `io.hivekanban.run` before manual cleanup. A failed or interrupted attempt never retries automatically. After reviewing the failure, advance the attempt number and approve the new scope.

Local verification wakes the parent for review. It cannot establish external acceptance, change a shared database, authorise a broker or deploy. Trust boundaries remain those of the single-user local API and the reviewed image. The job does not sandbox unrelated executor shell commands.
