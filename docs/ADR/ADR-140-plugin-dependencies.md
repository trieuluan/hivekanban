# ADR-140 — Shared plugin dependencies

Status — Accepted, 2026-12-22. Extends [ADR-045](ADR-045-hivedeck-plugin-registry.md).

## Context

Several plugins can need the same skill or MCP connection. A second installation can create conflicting names, duplicate credentials and unsafe removal order.

## Decision

Keep the plugin store and Settings → Extensions as the only registry and management surface. An optional `hiveDependencies` array in `plugin.json` or `.claude-plugin/plugin.json` declares references. Ordinary manifests, standalone skills and standalone servers keep their existing defaults. The unqualified `dependencies` key in third-party manifests is ignored.

```json
{
  "name": "demo",
  "version": "1.0.0",
  "skills": "./skills",
  "hiveDependencies": [
    { "kind": "skill", "name": "storyboard", "provider": "studio", "version": "^1" },
    { "kind": "mcp", "name": "voice", "aliases": ["voice-local"], "optional": true },
    { "kind": "system", "name": "node", "version": ">=22" }
  ]
}
```

Skill and MCP versions refer to the provider plugin version. The system version refers to the detected binary. Version constraints use Rust semver syntax. Names resolve exactly, followed by declared aliases in order when the primary name is absent. An explicit provider narrows the search. Required providers must be unique, enabled, configured and version-compatible. The registry saves the resolved provider and actual resource name. Optional entries may be missing. Cycles in required references are rejected.

The installer defaults to abort on bundled conflicts. Explicit Reuse checks skill directory hashes or MCP transport, command, arguments, URL, OAuth mode and header/environment key sets. Matching MCP connections with another name are suggested during preview. The owner keeps its scope, permissions and secrets. The original bundle stays intact on disk for source integrity. Linked entries are excluded from the consumer's registered resources and secret store. The original name is retained for upgrades. Service identity cannot be inferred when endpoints or launch arguments differ. A connection match cannot establish which account is behind a credential.

Settings checks declarations via POST /api/plugins/dependencies. Only the dependency, status, version and scope are returned. System checks use fixed commands for node, ffmpeg, ffprobe, git, python3, blender and chrome. Remotion detection reads metadata from a PATH-visible CLI. No manifest supplies a command or install script. Run checks cache system versions for up to one minute. Manual checks refresh them immediately.

Before skill and MCP selection, both Captain and Crew filter a per-run copy of the registry. A missing required resource suppresses the consumer and its dependents for that run. Provider role, board, CLI and on-demand rules remain authoritative. A dependency never selects an on-demand server, grants access, or publishes a second copy. Executor-specific delivery follows the existing compatibility matrix.

## Consequences

Removing a consumer leaves its provider unchanged. Required references protect the provider from removal, incompatible upgrades and conflicting overwrites until consumers are removed or upgraded. Optional references never block removal. Disabled providers can be restored in Settings. No global CLI configuration is modified.
