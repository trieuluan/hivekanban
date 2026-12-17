import type { VersionPolicy } from '@/shared/lib/api';

const OFFICIAL_INSTALL_COMMANDS: Record<string, string> = {
  agy: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  opencode: 'curl -fsSL https://opencode.ai/install | bash',
  'cursor-agent': 'curl -fsSL https://cursor.com/install | bash',
  droid: 'curl -fsSL https://app.factory.ai/cli | sh',
  mimo: 'curl -fsSL https://mimo.xiaomi.com/install | bash',
};

export function resolveInstallCommand(
  binaryName: string,
  serverCommand?: string | null
): string | null {
  return serverCommand ?? OFFICIAL_INSTALL_COMMANDS[binaryName] ?? null;
}

export type NpmUpdateButtonMode =
  | 'hidden'
  | 'update_to'
  | 'stage_managed'
  | 'up_to_date';

export function deriveNpmUpdateButtonMode(params: {
  policy: VersionPolicy;
  source: 'local' | 'managed' | 'npx';
  active: string | null;
  latest: string | null;
}): NpmUpdateButtonMode {
  const { policy, source, active, latest } = params;
  if (policy !== 'auto_stable' && policy !== 'latest') {
    return 'hidden';
  }
  if (latest && active && latest !== active) {
    return 'update_to';
  }
  if (source === 'npx') {
    return 'stage_managed';
  }
  return 'up_to_date';
}

export type CliSourceKind = 'npx' | 'managed' | 'local_path' | 'machine_binary';

export function deriveCliSourceKind(
  hasNpmPackage: boolean,
  source?: 'local' | 'managed' | 'npx'
): CliSourceKind {
  if (!hasNpmPackage) {
    return 'machine_binary';
  }
  if (source === 'managed') {
    return 'managed';
  }
  if (source === 'local') {
    return 'local_path';
  }
  return 'npx';
}
