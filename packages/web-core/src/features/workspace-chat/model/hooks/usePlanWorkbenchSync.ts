import { useCallback, useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { kanbanApi } from '@/shared/lib/api';
import { getPlanWorkflowMeta } from '@/shared/lib/planWorkflow';
import { extractPlanMilestones } from '@/shared/lib/planMilestones';
import { computeWorkspacePlanExecutionSummary } from '@/shared/lib/planLifecycle';
import {
  canonicalPlanTabId,
  useWorkbenchInspectorStore,
} from '@/shared/stores/useWorkbenchInspectorStore';
import {
  isCanonicalPrimaryPlanKey,
  useUniversalPlanStore,
} from '@/shared/stores/useUniversalPlanStore';

import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';

interface UsePlanWorkbenchSyncOptions {
  workspaceId: string | undefined;
  sessionId: string | undefined;
  entries: PatchTypeWithKey[];
  processes?: ReadonlyArray<{ run_reason?: string; status?: string }>;
  isAttemptRunning: boolean;
  pendingApproval?: {
    approvalId: string;
    executionProcessId: string;
  } | null;
}

/**
 * Keeps the Right Workbench synced with generated plans (`plan.md` artifacts or
 * native `plan_presentation` tool outputs), tracks execution progress for the
 * Plan Lifecycle header, and reflects the backend Plan-First state.
 */
export function usePlanWorkbenchSync({
  workspaceId,
  sessionId,
  entries,
  processes,

  pendingApproval,
}: UsePlanWorkbenchSyncOptions): void {
  const { workspaces: remoteWorkspaces } = useWorkspacesContext();
  const approvedPlanKeys = useUniversalPlanStore((s) =>
    workspaceId ? s.approvedPlanKeysByWorkspace[workspaceId] : undefined
  );
  const hasLocalPlanApproval = useCallback(
    (planKey: string): boolean => {
      const keys = approvedPlanKeys ?? [];
      if (keys.includes(planKey)) return true;
      return (
        isCanonicalPrimaryPlanKey(planKey) &&
        keys.some(isCanonicalPrimaryPlanKey)
      );
    },
    [approvedPlanKeys]
  );

  const linkedIssueId = useMemo(() => {
    if (!workspaceId) return null;
    const match = remoteWorkspaces.find(
      (w) => w.local_workspace_id === workspaceId
    );
    return match?.issue_id ?? null;
  }, [remoteWorkspaces, workspaceId]);

  const effectiveIssueId = linkedIssueId ?? workspaceId;

  const { data: linkedIssue } = useQuery({
    queryKey: ['issue', linkedIssueId],
    queryFn: () => kanbanApi.getIssue(linkedIssueId!),
    enabled: Boolean(linkedIssueId),
    refetchInterval: 5000,
  });

  const executionSummary = useMemo(
    () =>
      computeWorkspacePlanExecutionSummary({
        entries,
        processes: processes ?? [],
        sessionId,
      }),
    [entries, processes, sessionId]
  );

  useEffect(() => {
    if (!workspaceId) return;
    useWorkbenchInspectorStore
      .getState()
      .setWorkspacePlanExecutionSummary(workspaceId, executionSummary);
  }, [executionSummary, workspaceId]);

  const inlinePlanKey = `artifact:${effectiveIssueId ?? ''}:plan.md`;
  const isInlineApprovedLocally = workspaceId
    ? hasLocalPlanApproval(inlinePlanKey)
    : false;
  const milestones = useMemo(
    () => extractPlanMilestones(entries, isInlineApprovedLocally),
    [entries, isInlineApprovedLocally]
  );
  const latestMilestone = milestones[milestones.length - 1] ?? null;

  useEffect(() => {
    if (!workspaceId || !latestMilestone) return;

    const planWorkflow = getPlanWorkflowMeta(linkedIssue?.extension_metadata);
    if (planWorkflow?.enabled) return;
    const planTabId = canonicalPlanTabId(workspaceId);
    const approvalId =
      latestMilestone.status.status === 'pending_approval' &&
      latestMilestone.status.approval_id === pendingApproval?.approvalId
        ? pendingApproval.approvalId
        : undefined;
    const executionProcessId = pendingApproval?.executionProcessId;
    const resolvedPlanStatus =
      latestMilestone.semanticKind === 'exit_approval'
        ? approvalId
          ? 'pending_approval'
          : isInlineApprovedLocally
            ? 'approved'
            : undefined
        : 'handed_off';

    const store = useWorkbenchInspectorStore.getState();
    const openTabs = store.tabsByWorkspace[workspaceId] ?? [];
    for (const tab of openTabs) {
      const isMatchingPlanTab =
        tab.id === planTabId ||
        Boolean(tab.isPlanDoc) ||
        tab.id.startsWith('plan-flow:');
      if (!isMatchingPlanTab) continue;

      const prevLast = tab.planMilestones?.[tab.planMilestones.length - 1];
      const nextLast = latestMilestone;
      const nextApprovalId = approvalId ?? undefined;
      const nextExecutionProcessId = approvalId
        ? executionProcessId
        : undefined;
      const needsSync =
        tab.planStatus !== resolvedPlanStatus ||
        tab.planApprovalId !== nextApprovalId ||
        tab.planExecutionProcessId !== nextExecutionProcessId ||
        (tab.planMilestones?.length ?? 0) !== milestones.length ||
        prevLast?.key !== nextLast.key ||
        prevLast?.status.status !== nextLast.status.status;

      if (needsSync) {
        store.updateInspectorTab(workspaceId, tab.id, {
          planStatus: resolvedPlanStatus,
          planApprovalId: nextApprovalId,
          planExecutionProcessId: nextExecutionProcessId,
          planMilestones: milestones,
        });
      }
    }
  }, [
    isInlineApprovedLocally,
    latestMilestone,
    linkedIssue?.extension_metadata,
    milestones,
    pendingApproval?.approvalId,
    pendingApproval?.executionProcessId,
    workspaceId,
  ]);
}
