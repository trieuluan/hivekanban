# ADR-112 — Execution usage and cost attribution

Status: Accepted
Date: 2026-12-17

## Context

A Captain or Crew execution can span several models. An inspector can observe requests that the CLI also summarizes. A resumed CLI can report a running session total. Summing those reports inflates costs. Some executors expose only token counts or no usage at all.

## Decision

HiveDeck records observations in SQLite keyed by execution and request. It selects one source per execution for the budget projection and the operations view. Prefer complete request details when they agree with the CLI totals. Prefer the native summary on disagreement. Keep model detail in the ledger and count distinct executions in the dashboard. Never add HiveRouter history to HiveDeck history.

The HiveRouter path uses an opt-in request UUID. HiveRouter issues an ID for each upstream attempt, uses it to deduplicate history and returns it with effective rate metadata. Metered responses omit synthetic context padding. HiveDeck consumes the metadata locally. Direct routes and native execution logs can work independently of HiveRouter. Missing telemetry leaves coverage incomplete.

Store ordinary input, cache reads, cache writes and output separately. Reasoning is part of output. Cache reads can affect price while staying outside the token budget. Accept a cumulative cost delta only with continuous output counters and a nondecreasing cost. Keep reported or calculated estimates separate from explicit billed amounts. Subscription and local execution can have a list-price equivalent.

## Configuration and rollout

For a calculation, prefer rates supplied by HiveRouter, then provider/model and model overrides, then the bundled catalog. Use exact model names. Use USD per million tokens. For example, save the following illustrative rates in `~/.hivekanban/meter-prices.json` or `~/.hivekanban-dev/meter-prices.json` for development.

```json
{
  "models": {
    "example-model": {
      "input": 2,
      "output": 8,
      "cached": 0.2,
      "cache_creation": 2.5,
      "cache_creation_1h": 4,
      "reasoning": 8,
      "billing": "api"
    }
  }
}
```

Use `providers.<provider>.<model>` for a provider-specific entry. Billing supports `local`, `subscription` and `api`. A `long_context` object can supply a token threshold and replacement rates. Restart to reload overrides. Existing records keep their estimates. To refresh the bundled catalog, run `node scripts/export-meter-prices.mjs` in HiveRouter and save stdout as `crates/services/src/services/meter_prices.json` in HiveDeck.

Start the updated HiveRouter before HiveDeck for correlated usage. Both apply schema changes at startup. HiveDeck preserves original legacy amounts in `usage_replay` and replays completed executions in chronological order in the background. Recovery depends on retained logs up to 64 MiB and available model data. Historical prices derived from today's catalog are approximate. The ledger stores counters and identifiers without prompts or credentials.
