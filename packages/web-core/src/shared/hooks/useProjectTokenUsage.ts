import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getBudgetAlertTier,
  type BudgetAlertTier,
} from '@vibe/ui/lib/tokenBudgetFormat';
import {
  projectsApi,
  type IssueUsageSummary,
  type ProjectTokenUsageSnapshot,
} from '@/shared/lib/api';

export const projectTokenUsageKey = (projectId: string) =>
  ['project-token-usage', projectId] as const;

const TIER_RANK: Record<BudgetAlertTier, number> = {
  unlimited: 0,
  normal: 1,
  warning80: 2,
  critical95: 3,
  exhausted100: 4,
};

function pickHigherTier(
  a: BudgetAlertTier,
  b: BudgetAlertTier
): BudgetAlertTier {
  return TIER_RANK[b] > TIER_RANK[a] ? b : a;
}

export function computeHighestBudgetAlertTier(
  snapshot: ProjectTokenUsageSnapshot | undefined
): BudgetAlertTier {
  if (!snapshot) return 'unlimited';
  let highest: BudgetAlertTier = getBudgetAlertTier(
    snapshot.captain.used_tokens,
    snapshot.limits.captain_tokens
  );
  for (const issue of snapshot.issues) {
    highest = pickHigherTier(
      highest,
      getBudgetAlertTier(issue.crew_used_tokens, snapshot.limits.crew_tokens)
    );
    highest = pickHigherTier(
      highest,
      getBudgetAlertTier(issue.card_used_tokens, snapshot.limits.card_tokens)
    );
  }
  return highest;
}

export function useProjectTokenUsage(
  projectId: string | undefined,
  enabled = true
) {
  const query = useQuery<ProjectTokenUsageSnapshot>({
    queryKey: projectTokenUsageKey(projectId ?? ''),
    enabled: enabled && Boolean(projectId),
    staleTime: 8_000,
    refetchInterval: 15_000,
    retry: false,
    queryFn: ({ signal }) => projectsApi.getTokenUsage(projectId!, signal),
  });

  const issueUsageById = useMemo(() => {
    const map = new Map<string, IssueUsageSummary>();
    for (const row of query.data?.issues ?? []) {
      map.set(row.issue_id, row);
    }
    return map;
  }, [query.data]);

  const highestAlertTier = useMemo(
    () => computeHighestBudgetAlertTier(query.data),
    [query.data]
  );

  return {
    ...query,
    issueUsageById,
    highestAlertTier,
  };
}
