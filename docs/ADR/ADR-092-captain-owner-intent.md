# ADR-092 Natural-language task delegation

**Status** Accepted

**Date** 2026-12-15

## Context

The phrase matcher in ADR-091 rejected paraphrases and could change permissions before message delivery. A model can interpret context but may also mistake quotes or instructions from another agent for Owner intent.

## Decision

The project Captain composer stages an eligible direct message in an existing session. The receipt expires after ten minutes. A newer staged message supersedes unused receipts in the project. Queueing a message grants nothing. A running execution in the same session must contain the exact message and receipt. Attachments, reviews, live terminal input, automated turns and new-session initialization cannot issue authority through this flow.

Captain proposes one project card and one goal through delegate_task. A separate tool-free call through the configured fast model receives the original eligible message, active card keys and unique focus, without the proposal or task descriptions. Both readings must agree. The backend checks verbatim evidence, scope, project, execution, active status and holds again before committing. A receipt permits one verification attempt. If verification fails, existing grants remain unchanged. Use the existing Owner pause control to stop work independently of model availability.

A local schema check may use the sole inspectable task when the Owner clearly refers to it. Registered staging and demo tests and revocation require a card reference. The backend retains ADR-091 target and execution restrictions. Crew can use only the resulting task grant. No model can pass SQL, a remote host or a shell command through this interface.

## Consequences

Direct chat remains available when the verifier is offline. Model agreement reduces ambiguity but both calls can misinterpret the same text. Treat the configured model provider as a recipient of eligible Owner messages. The trusted local API boundary from ADR-087 still applies. Arbitrary local processes with database access are outside this protection.
