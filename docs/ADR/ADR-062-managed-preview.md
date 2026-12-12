# ADR-062 — Workbench Preview session and sign-in handoff

**Status** Accepted

**Date** 2026-12-13

## Context

A desktop MCP open could arrive before the Preview component existed.
A workspace-wide lookup could then select an unrelated manual tab or
fall back to a hidden window.

## Decision

Listen for agent opens at workspace scope. Mount one blank target per
workspace and project, then let the Electron host select its exact tab
and navigate via CDP. Keep a live target mounted when the owner hides
the panel. Leave the hidden fallback available for unattended workspaces.

Share the existing project partition between interactive Preview tabs.
Keep isolated QA on its own ephemeral partition. While the owner signs
in, reject interactive Preview commands until explicit handback.
Returning control allows subsequent commands and never replays a request.

## Consequences

Hiding the panel retains browser memory until the turn finishes or the
owner releases control. Leaving the workspace destroys its webviews.
Cookies and local storage follow project and origin rules. Tab-local
state does not transfer across workspaces.
