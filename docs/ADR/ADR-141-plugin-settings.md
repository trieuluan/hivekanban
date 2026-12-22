# ADR-141 — Plugin settings

Accepted. Extends [ADR-140](ADR-140-plugin-dependencies.md).

## Context

Installed plugins need defaults that follow both Captain and Crew. A preview can require local models, an online service or secrets. The host has no provider-specific configuration.

## Decision

Add an optional `hiveSettings` object in the plugin manifest. A legacy plugin returns null on GET and adds no form. Installation and preview validate the schema without running its handler.

```json
{
  "hiveSettings": {
    "fields": [
      {"key":"mode","label":"Mode","kind":"select","options":["local","online"],"default":"local"},
      {"key":"rate","label":"Rate","kind":"number","min":0.5,"max":2,"default":1},
      {"key":"key","label":"API key","kind":"secret","when":{"mode":"online"}}
    ]
  }
}
```

Use text, number, boolean, select or secret. Provide a default for each non-secret field. Use when to match select values. A dynamic text field can depend on a select with depends_on. Changing the parent clears the old selection. GET and PUT /api/plugins/{name}/settings return schema, public values and configured key names. PUT merges submitted fields. An omitted secret stays unchanged. Null or empty removes it.

Store per-plugin values in plugin_settings/{name}.json using the registry atomic writer with mode 0600 on Unix. Keys for secrets use the secret: prefix. This file contains plaintext. Per-run skill copies receive only the path in .hive-settings-path. Uninstall deletes the file.

Only install trusted plugins. On explicit action, POST /api/plugins/{name}/settings/{action} invokes the installed relative .mjs handler with Node. It runs as the local user. The process receives JSON on stdin with action, values and text. A dynamic field returns options with id and label. A preview action requires a preview sample in the schema and returns audio as a WAV or MPEG data URL. The host limits execution to 45 seconds and stdout to 8 MiB. Never log input or reflect credentials. Network access and charges depend on the plugin.

## Consequences

Plugin authors own service adapters, voice catalogs and model installation. Changes in providers can ship independently. Old plugin settings remain separate from MCP secrets. Uninstalling one plugin does not delete optional dependencies.
