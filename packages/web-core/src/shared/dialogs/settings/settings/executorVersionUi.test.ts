import { describe, expect, it } from 'vitest';
import {
  deriveCliSourceKind,
  deriveNpmUpdateButtonMode,
  resolveInstallCommand,
} from './executorVersionUi';

describe('executorVersionUi helpers', () => {
  it('prefers server-provided install command and falls back for known binary CLIs', () => {
    expect(resolveInstallCommand('mimo', 'custom-install')).toBe(
      'custom-install'
    );
    expect(resolveInstallCommand('opencode', null)).toBe(
      'curl -fsSL https://opencode.ai/install | bash'
    );
    expect(resolveInstallCommand('unknown-cli', undefined)).toBeNull();
  });

  it('derives smart NPM update button modes from policy, source, and versions', () => {
    expect(
      deriveNpmUpdateButtonMode({
        policy: 'pinned',
        source: 'managed',
        active: '0.152.1',
        latest: '0.154.0',
      })
    ).toBe('hidden');

    expect(
      deriveNpmUpdateButtonMode({
        policy: 'local',
        source: 'local',
        active: '0.152.1',
        latest: '0.154.0',
      })
    ).toBe('hidden');

    expect(
      deriveNpmUpdateButtonMode({
        policy: 'auto_stable',
        source: 'managed',
        active: '0.152.1',
        latest: '0.154.0',
      })
    ).toBe('update_to');

    expect(
      deriveNpmUpdateButtonMode({
        policy: 'auto_stable',
        source: 'npx',
        active: '2.1.351',
        latest: '2.1.351',
      })
    ).toBe('stage_managed');

    expect(
      deriveNpmUpdateButtonMode({
        policy: 'latest',
        source: 'managed',
        active: '2.1.351',
        latest: '2.1.351',
      })
    ).toBe('up_to_date');
  });

  it('distinguishes machine binaries from NPM-managed runtime sources', () => {
    expect(deriveCliSourceKind(false, 'local')).toBe('machine_binary');
    expect(deriveCliSourceKind(true, 'npx')).toBe('npx');
    expect(deriveCliSourceKind(true, 'managed')).toBe('managed');
    expect(deriveCliSourceKind(true, 'local')).toBe('local_path');
  });
});
