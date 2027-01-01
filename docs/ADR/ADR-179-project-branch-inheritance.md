# ADR 179 — Inherit repository target branches in projects

Status — Accepted

Date — 2027-01-02

## Context

Projects used to copy each repository's default branch when linking or reordering repositories. Changing Repo Settings then left projects with stale copies. Registering an existing folder could also overwrite a default used by another project.

## Decision

Keep membership and primary order in `project_repos` as defined in ADR-171. Store only explicit project choices in `PROJECT_REPO_DEFAULTS`. The project repositories endpoint returns effective `branches` and explicit `overrides` separately. Selecting the same branch as the current default pins it. Choosing inheritance removes the pin.

For a new card workspace, an explicit branch takes priority over the project override, then Repo Settings. An unset repository default uses the current Git branch. Existing parent and split rules still apply. Offline Captain stages still require a configured branch under ADR-117. Existing workspaces retain their stored targets.

Use the same picker in Repo Settings, the project and the project folder chooser. A first registration sets the shared default. For a registered repo the chooser sets only a project override. Confirming a remote branch can create a local tracking branch immediately, including when you later cancel the dialog.

## Consequences

The old data cannot distinguish a copied default from a deliberate choice of the same branch. The one-time migration removes matching copies for linked repos and keeps distinct choices. You can pin a matching branch again after upgrading. A stale copy that already differs remains a pin until you choose inheritance.
