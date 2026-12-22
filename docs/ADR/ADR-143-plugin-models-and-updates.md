# ADR-143 — Plugin model storage and source updates

Status — Accepted, 2026-12-22

## Context

Local plugins are installed copies. Their providers may need large downloads that take longer than a settings preview. Several plugins may need the same runtime.

## Decision

The plugin list checks source changes on load. A manual check is available in the detail view. Local installs compare the staged content hash. Git tags follow newer stable semantic versions and commit pins can opt into a new default HEAD. Previewing an update leaves the installation untouched. Applying it verifies the staged hash and uses the existing upgrade transaction, including scope preservation and dependency checks. Settings and credentials stay outside the package.

An optional manifest section declares host-managed resources.

```json
{
  "hiveModels": [
    {
      "id": "speech",
      "label": "Speech CPU",
      "version": "1.0.0",
      "installer": "install.mjs",
      "when": {"provider": "Local"}
    }
  ]
}
```

After confirmation the host runs the trusted Node installer in a fresh directory under the asset directory's plugin_models. The script must be self-contained, write its files there, and return success only after verification. It can publish a stage file containing runtime, download, or verify. Bump the version when external inputs change. These installers run with the user's OS privileges.

Registry entries use plugin name and model ID. Matching IDs, versions and installer digests can reuse a slot. A plugin resolves its slot from plugin_models/registry.json beside plugin_settings. Updating a binding retains the previous slot until verification succeeds. Removal releases the binding and removes only managed slots without remaining users.

## Consequences

Upgrades may temporarily need space for two versions. Cancellation terminates the installer process tree and discards the pending slot. Job status is in memory. An abrupt host crash can leave an unreferenced directory. Existing standalone model directories stay under user control.
