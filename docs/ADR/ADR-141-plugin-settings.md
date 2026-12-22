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

Only install trusted plugins. On explicit action, POST /api/plugins/{name}/settings/{action} invokes the installed relative .mjs handler with Node. It runs as the local user. The process receives JSON on stdin with action, values and text. A dynamic field returns options with id and label. A preview action requires a preview sample in the schema and returns one inline base64 data URL under `audio` (WAV or MPEG), `image` (PNG, JPEG or WebP) or `video` (MP4 or WebM). The host limits execution to 45 seconds and stdout to 8 MiB. Never log input or reflect credentials. Network access and charges depend on the plugin.

## Presentation

The resource scope lives in the detail header. An edit targets only the selected skill or MCP server. The UI builds sections from settings, skills, MCP servers and dependencies. It shows tabs only for two or more sections.

A manifest may supply `hiveSettingsUi` next to `hiveSettings`. Keeping presentation outside the strictly parsed settings object lets older hosts ignore it. The API exposes recognized hints under `schema.ui`. Missing or malformed hints fall back to the standard controls.

```json
{
  "hiveSettingsUi": {
    "fields": {
      "voice": { "wide": true, "action_label": "Load voices" },
      "speed": { "group": "Voice", "step": 0.05, "unit": "×" },
      "notes": { "multiline": true, "help": "One entry per line" }
    },
    "preview_label": "Listen"
  }
}
```

Groups follow first visible appearance. A positive step on a bounded number requests a slider. Dynamic text fields can load options. Hints cannot add fields, change validation or authorize handlers.

## Consequences

Plugin authors own service adapters, voice catalogs and model installation. Changes in providers can ship independently. Old plugin settings remain separate from MCP secrets. Uninstalling one plugin does not delete optional dependencies.

### Named profiles

A plugin may declare a `profiles` field with one level of scalar `fields`, including a text `name`. The first entry is the default. The UI moves a chosen entry to the front. IDs stay stable across renames. Saves replace the list (up to 32 entries) and drop removed credentials. An omitted secret survives only for the same ID and unchanged `bind_keys` such as endpoint and protocol. Empty or null clears it. Storage uses `secret:<field>:<id>:<child>` outside the public array.

A dynamic profile field authorizes a connection check under its key. An optional text child named by `option_field` loads options through `<field>.<child>`. Both use the existing options response. UI hints support `children`, `help_by_value` and `hide_when`. These control presentation only. Adapters must validate endpoints and capabilities independently. Existing scalar-only schemas and saved settings require no migration. Install a profile-aware host before installing a manifest using this field.
