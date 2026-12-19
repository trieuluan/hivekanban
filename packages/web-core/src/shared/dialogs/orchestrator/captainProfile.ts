import type {
  BaseCodingAgent,
  ExecutorProfile,
  ExecutorProfileId,
} from 'shared/types';

export function captainProfile(
  saved: ExecutorProfileId | null | undefined,
  agent: BaseCodingAgent
): ExecutorProfileId {
  return {
    executor: agent,
    variant:
      saved?.executor === agent ? (saved.variant ?? 'DEFAULT') : 'DEFAULT',
  };
}

export function profileModel(
  profiles: Record<string, ExecutorProfile> | null,
  profile: ExecutorProfileId
) {
  const config = profiles?.[profile.executor]?.[profile.variant ?? 'DEFAULT'];
  if (!config || !(profile.executor in config)) return null;
  const agent: unknown = Reflect.get(config, profile.executor);
  if (!agent || typeof agent !== 'object' || !('model' in agent)) return null;
  return typeof agent.model === 'string' ? agent.model.trim() || null : null;
}

export const launchPolicyKey = ['captain-launch-policy'] as const;
export async function getLaunchPolicy(): Promise<{
  current: { launch: ExecutorProfileId | null };
  profiles: Record<string, string[]>;
}> {
  const response = await fetch('/api/captain-policy');
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.message);
  return result.data;
}

// AGY Plan omits the MCP tools required by Captain. Crew may still use PLAN.
export function captainVariants(
  agent: BaseCodingAgent,
  variants: string[] = []
) {
  return agent === 'ANTIGRAVITY'
    ? variants.filter((v) => v !== 'PLAN')
    : variants;
}
