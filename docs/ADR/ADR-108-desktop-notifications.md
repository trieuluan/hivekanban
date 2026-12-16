# ADR-108 Desktop notifications and Captain attention

Status — Accepted

Date — 2026-12-16

## Context

A workspace can finish a turn while Captain is still coordinating retries. A system notification for every process can duplicate a review request. An operating system script cannot reliably route a click to an Electron workspace.

## Decision

One backend worker projects the same committed card state as ADR-107. It also checks active tool requests, Git confirmations and final execution results. It uses execution and session identifiers for routing. Tool arguments, answers and plan contents stay out of desktop messages.

The initial snapshot is silent. A transition can alert once per identity per minute. During five seconds at most three alerts can fire, of which at most two can be completions or suggestions. Decisions take priority within a batch. Sound has a separate three-second interval. The quiet switch suppresses both channels. Muted and excess alerts never build a backlog. Needs you continues to show outstanding work.

Electron receives snapshots from one local WebSocket. It retracts absent notices and waits for a ready renderer to acknowledge navigation. The renderer builds internal routes from identifiers and verifies the current plan before opening a workbench artifact. The backend handles system notifications directly in web-only mode.

Each live batch carries at most one sound cue. The initial frame on any connection omits the cue. Electron assigns the selected WAV to one native macOS banner and keeps other banners silent. Development and packaged macOS bundles include the same WAVs in Contents/Resources. For sound-only events, missing native resources and other desktop platforms, the preload plays the Settings WAV through Chromium. Only a standalone backend without a connected desktop plays audio directly.

## Consequences

The desktop process can restore a hidden or minimized window. Quitting Electron ends click handling. The backend keeps no notification history across restarts. The macOS smoke test uses a temporary Electron profile, a loopback fixture and a simulated click on a real native notification.
