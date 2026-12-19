# ADR-128 Captain launch and escalation profiles

**Status** Accepted
**Date** 2026-12-20

## Context

The manual workspace default also supplied the technical escalation agent.
The Captain launcher selected an executor and always used its base profile.
Owners need to choose these independently while maintaining models in Agent.

## Decision

Store optional launch and escalation profile references in captain-policy.json.
Agent owns model and permission settings. The launch selection applies even
when adaptive Crew routing is off. A dialog override applies to one launch.
A running Captain keeps its existing session. A restored watcher reads its
recorded profile and follows subsequent chat changes as in ADR-100.

Older policies keep the prior executor selection until the owner saves a
launch profile. Without an escalation profile, technical escalation and
the strong tier use the system executor with DEFAULT. Explicit escalation
still respects the existing hold, planning and handoff checks.

## Consequences

Changing a profile affects every consumer of that profile. Missing named
profiles require reselection. An explicit DEFAULT on resume prevents the
previous model and variant from carrying over. AGY Captain still requires
Auto as described in ADR-126. Legacy watcher records containing only the
executor name remain readable.
