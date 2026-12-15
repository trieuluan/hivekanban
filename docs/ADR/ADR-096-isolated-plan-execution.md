# ADR-096 One-time execution of an isolated project plan

**Status** Accepted
**Date** 2026-12-16

## Context

An approved design can specify several operations on one disposable environment. Asking for each step separately obscures the scope. Treating a planning turn as a successful test also obscures the result.

## Decision

You can authorise one integrated job from an idle Crew session by reviewing the exact checkout, source paths, image, migration and package digest. The confirmation lasts three minutes. Approval and reservation commit together. Ordinary plan approvals retain their existing scope. Running planners must finish before a job starts.

You can also explicitly delegate this goal to Captain through a direct Owner turn. The existing independent verifier must agree on the parent and effect. The server selects the unique approved direct child with exactly one active Crew session. The child receives no persistent grant. An existing schema reservation remains read-only. Context, links, prompts, ticks and historical approvals confer no new authority.

The backend identifies an eligible child from the pinned verification parent and checks the repository, commit and session at execution. The child must have a clean linked checkout. A direct confirmation can approve a pending plan and run it in one transaction. A Captain delegation requires an already approved plan.

## Local environment

The current adapter handles Python projects with a backend, pinned requirements and numbered Alembic migrations. It reads the existing local release manifest under `~/ops/<repo>-local/`, verifies the release commit and checks that the Dockerfile and dependency file match. It uses the local backend image by ID for dependencies only. The test source comes from a bounded Git archive of the pinned commit. The backend checks the local official PostgreSQL 17 Alpine image and pins both image IDs and the runner digest in the scope. Missing dependencies stop the run before reservation. No per-card image registry, pull or Docker build is required.

The offline rehearsal checks dependencies, isolation and source syntax without a database. The integrated job starts an empty PostgreSQL instance on private loopback. A second container shares only that network namespace. The backend runner applies the migration, checks the sole migration head, then compares model columns and primary keys with PostgreSQL. The local release images and verified checkout are trusted inputs. The isolated run cannot establish external acceptance or authorise a deployment or broker call.

## Cleanup and evidence

Both containers run non-root with read-only root filesystems, bounded temporary storage, resource limits, no host mounts and no published ports. The server records a cleanup obligation before creating resources, checks the run label, exact generated name and full container ID, and confirms removal before returning success. The daemon also removes containers on exit. After interruption the server retries outstanding cleanup after seven minutes, including on restart. It never prunes unrelated resources or retries execution. A receipt wakes the parent for reassessment without changing its authority.
