# ADR-117 Orbit Mode

Status — Proposed

Date — 2026-12-18

Orbit is an optional full-window operations route. The shared navigation rail opens Galaxy or the active project station. Classic links back to the existing board. The route lazy-loads its artwork and presentation logic.

Galaxy reads the Mission Control projection (ADR-109). A station joins the project’s issues, local workspace links, workspace stream, Captain status and plan reviews. A character represents a workspace. Movement illustrates the state, and cannot authorize work. Approval requests take precedence over running indicators. Orbit A+ draws 11 connected modules with six annexes for larger crews or assignments. Each room pages crowded desks independently. Following a workspace brings its desk into view. Closed workspaces leave the scene and completed cards remain available through Archive.

## Department routing

Pending permissions, review, planning, blocked execution and terminal state take precedence. Next come configured board status IDs, workspace pins and card pins. Resting workspaces return to Lounge. Active work and unstaffed cards use structured assignment hints followed by project tag IDs in stable ID order. Running work defaults to Engineering. Unassigned backlog has no actor. Routing never parses titles, chat or command output.

Captain can supply optional department, phase and specialization fields in the create_issue handoff. The projection reads these from delegation_notes. The deployment adapter strips these presentation fields before rendering notes into a Crew prompt. Stable module IDs are listed under Phòng ban. Custom names, status/tag mappings and manual positions are local to a project on the current browser origin. A drop changes display preferences only.


Only explicit chat selection mounts the standard workspace composer. Automatic suggestion plugins are disabled there. Existing session permissions, plan approval and card actions remain in their original surfaces. The rehearsal uses a local sequence with no session or mutation API.

The scene uses a static SVG background, CSS poses and finite Web Animations on destination changes. No per-frame React updates or model requests are required. Reduced motion and background visibility suppress movement. Scene state is disposable.

## Galaxy and flight

Galaxy renders up to seven planets per page using Mission Control project IDs and open cards joined to active workspace events. A worker generates surface textures and a single high-resolution destination. Motion is capped around 30 frames per second in the overview. The renderer suspends when hidden or docked. Station caches its static SVG layers in a canvas while live actors remain independent.

A shared timeline drives arrival and departure. Clouds begin only after the destination covers the viewport. Navigation keeps the project provider keyed by project and the Galaxy camera mounted across the route change. Escape, reduced motion and a readiness timeout allow immediate navigation. The flight is local presentation and does not dispatch agent work.

### Valley Works

Orbit opens the Valley Works station by default and retains A+ as an optional view.
The station consumes the existing Captain and workspace actors. Stable workspace IDs
determine lot ordering within a district of up to 30 Crew. Room assignments select
the interior. A trip illustrates work starting or returning for review or attention.
It neither confirms delivery nor dispatches work. Playback controls only affect the
local scene. The rehearsal route supplies simulated actors separately.

Each mounted station owns one canvas clock, cached terrain and a road graph shared
by local traffic and deliveries. Only the current interior advances. Hidden scenes
suspend rendering. Reduced motion and pause preserve manual camera controls.

### Graphics preferences

Galaxy, atmospheric flight, the A+ motion loop and Valley Works share a local
frame budget. Balanced targets 30 draws per second for overviews and 60 for
camera motion and active interiors. Smooth also targets 60 for overviews.
Economy caps animation at 30 and limits the main Galaxy and Valley canvases to
one backing pixel per CSS pixel. After 30 seconds without input, quiet views
target 15 draws per second. Hidden pages suspend drawing. Input timestamps stay
outside React state, and the preference is local to the browser profile.

### City actions

The live inspector mounts the existing linked workspace composer on demand. Orbit reserves one draft scratch key per issue. Only the standard submit path starts a workspace. Plan and permission decisions open the existing card or session controls.

A handoff appends a source reference to an editable destination draft within the same card. Files and permissions stay in their original workspaces. A successful foreground send with that reference can start a city trip when both buildings share a district. Animation has no execution authority. Completion feedback compares consecutive known board states, excluding cancelled cards and the initial snapshot. No additional polling or agent calls are needed for feedback.

### Live Valley Works HUD

Mission cards, the Captain menu, building actions and slash commands share
the project projection. A drop or command only proposes a destination.
The inspector checks the workspace identity, linked issue and current
availability again before exposing a draft. The standard composer retains
responsibility for submission and permissions. The renderer exposes hit
testing and local camera controls only. Drag previews use a DOM ref and
canvas invalidation, without a second animation loop or data subscription.

## Captain review deliveries

Codex uses per-tool approvals on the injected loopback Captain endpoint outside Plan mode. The allowlist covers status reads, a constrained review handoff and acknowledgement of a current review receipt. The acknowledgement tool rejects read-only acceptance. Free-form prompts, session queue edits, approvals and git actions remain outside this list.

A handoff identifies the open card, completed source execution and idle destination session. The server checks project ownership, current sessions, holds and plan gates, transfers at most 4,000 characters of the stored summary and requests supervised review. Arbitrary agent instructions and executor overrides are not accepted. The source execution marker prevents retries from dispatching the same result to the same workspace again.

For 30 seconds the existing project plan snapshot can carry the coordinates of an accepted handoff. At most 64 events are retained in memory. Orbit deduplicates by receiving execution ID and resolves both visible endpoints by workspace ID. The animation represents transport, not acceptance or QA success. Generic follow-ups do not identify a source and cannot reliably produce a direct trip.

## Local Captain stages

For a new, explicitly requested offline Design → implementation → QA task, the Captain can use `begin_card_flow` and `advance_card_flow`. The first operation creates an In Progress card with Design. Each advance accepts just the completed source execution ID. The server derives the next stage, reads the stored summary and source checkout path, and emits a direct trip after startup. QA is the last stage. Acceptance, Git operations and Plan-First remain separate.

This capability requires one project repository with a configured branch and no setup, cleanup or copy hooks. Use supervised Codex with an explicit read-only or workspace-write DEFAULT sandbox. Implementation requires workspace-write on CAPTAIN_DEV or DEFAULT. Design and QA run read-only. Optionally configure CAPTAIN_QA with read-only sandbox and on-request approvals to let QA inspect local artifacts without changing DEFAULT. Offline Crew receive no injected plugin credentials or Preview tools. Normal workspaces keep their usual configuration.

The captain_stages table records the workspace policy independently of mutable card text and links. Its unique indexes prevent reusing a source execution or allocating the same stage twice on a card. Both the commit reminder and the server commit fallback consult that policy. QA reads the Dev checkout directly, so the owner can inspect uncommitted changes before deciding whether to commit.

## Workspace reuse and municipal services

Default to one active workspace per card. Captain starts through MCP check the
existing assignment under the issue launch lock. Resume an existing session
subject to the usual approvals. Independent work requires an explicit separate
workspace choice. The offline staged workflow requires separate_workspaces=true.
Existing multi-workspace cards retain their worktrees and handoff history.

Library searches, browser QA requests, verification and changed artifact files
produce short-lived markers on the existing project snapshot. Only ids and
facility types are sent. The in-memory queue holds at most 96 markers for 30
seconds and collapses repeated visits within five seconds. The renderer uses
fixed docks outside the Crew slots. The approval center follows workspace or
card decisions. Transport is illustrative and never triggers agent actions.

## Foundry Loft

A live Crew workspace keeps the same interior across activity changes. The
Valley renderer owns one visible room, reuses its canvas and frame clock, and
releases the room listeners on exit. The Captain and rehearsal retain their
own interiors.

The room projects workspace status, plan review and recent facility visits
onto five animated helpers. Helpers illustrate a single workspace and never
start processes. Time advances poses and camera movement only. The mission
HUD remains responsible for decisions, including owner approval.

### Hybrid workspace HUD

The Orbit page supplies the Crew window to the live Valley scene. Its progress
and activity views read the selected session through the same entries provider
as the composer. They show recorded tasks and plan milestones without deriving
a completion percentage from animation time. Artifact previews are scoped to
the current workspace and use the Kanban lightbox.

Canvas hit testing only selects a panel. Plan decisions go through the shared
PlanReview dialog with its revision and checkout checks. Tool approvals stay
in the session. Hiding the HUD keeps the session and camera mounted and hides
the interaction markers.

### Crew activity in Foundry Loft

One workspace keeps one session. Honey, Pixel, Check and Forge visualize
independent tool events from the visible session processes. Captain uses the
workspace's review state and the project's Captain presence. An animation
never grants permission or starts an executor. Clicking a robot opens its
evidence panel while following it with the existing camera.

The HUD inspects at most 256 recent entries and shows up to six examples per
role. Command classification is best effort. Unrecognized actions stay in
the session transcript. Only running processes can drive tool animation.
Brief successful actions remain visible for up to five seconds. The scene
receives changed assignments, not streaming text, and reuses each unchanged
route. No additional event stream, polling loop or model request is required.
