import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BaseCodingAgent } from 'shared/types';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { nineRouterApi } from '@/shared/lib/api';

const ROUTED_EXECUTORS = new Set<BaseCodingAgent>([
  BaseCodingAgent.CLAUDE_CODE,
  BaseCodingAgent.CLAUDE_CODE_HEADED,
  BaseCodingAgent.CODEX,
  BaseCodingAgent.OPENCODE,
  BaseCodingAgent.OPENCODE_HEADED,
  BaseCodingAgent.GEMINI,
  BaseCodingAgent.QWEN_CODE,
  BaseCodingAgent.MIMO_CODE,
  BaseCodingAgent.DROID,
]);

export function isRoutedExecutor(
  executor: BaseCodingAgent | null | undefined
): boolean {
  return Boolean(executor && ROUTED_EXECUTORS.has(executor));
}

export function isAgentBypassed(
  executor: BaseCodingAgent | null | undefined,
  bypassedAgents: readonly BaseCodingAgent[] | null | undefined
): boolean {
  if (!executor) return false;
  if (executor === BaseCodingAgent.ANTIGRAVITY) return true;
  const canonical =
    executor === BaseCodingAgent.CLAUDE_CODE_HEADED
      ? BaseCodingAgent.CLAUDE_CODE
      : executor === BaseCodingAgent.OPENCODE_HEADED
        ? BaseCodingAgent.OPENCODE
        : executor;
  return Boolean(
    bypassedAgents?.includes(executor) || bypassedAgents?.includes(canonical)
  );
}

export function useHiveRouterRouting(
  executor: BaseCodingAgent | null | undefined
) {
  const { config } = useUserSystem();
  const nineRouter = config?.nine_router;
  const supportsHiveRouter = isRoutedExecutor(executor);
  const routeAgents = Boolean(nineRouter?.route_agents);
  const bypassed = isAgentBypassed(executor, nineRouter?.bypassed_agents);
  const isRouted = supportsHiveRouter && routeAgents && !bypassed;

  const { available, combos, isLoading } = useRouterCombos(
    isRouted,
    nineRouter?.port
  );
  const roles = nineRouter?.roles;
  return {
    isRouted,
    supportsHiveRouter,
    available,
    isLoading,
    combos,
    defaultCoderCombo: liveCombo(combos, roles?.coder),
    defaultPlannerCombo: liveCombo(combos, roles?.planner),
    defaultFastCombo: liveCombo(combos, roles?.fast),
    defaultReviewerCombo: liveCombo(combos, roles?.reviewer),
  };
}

export function liveCombo(combos: readonly string[], name?: string | null) {
  const id = name?.trim();
  return id && combos.includes(id) ? id : null;
}

export function useRouterCombos(enabled: boolean, port?: number) {
  const {
    data: status,
    isError,
    isLoading,
  } = useQuery({
    queryKey: ['router', 'status', 'for-selector', port],
    queryFn: () => nineRouterApi.getStatus(false),
    enabled,
    staleTime: 15_000,
    retry: false,
  });

  const available =
    enabled &&
    !isError &&
    (status?.state === 'running' || status?.state === 'external');
  const combos = useMemo(
    () =>
      available
        ? [...new Set([...status.combos, ...(status.auto_policies ?? [])])]
        : [],
    [available, status]
  );
  return { available, combos, isLoading };
}
