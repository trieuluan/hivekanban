import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';
import { kanbanApi } from '@/shared/lib/api';
import {
  getPlanWorkflowMeta,
  isPlanArtifactPath,
} from '@/shared/lib/planWorkflow';
import { extractPlanMilestones } from '@/shared/lib/planMilestones';
import { computeWorkspacePlanExecutionSummary } from '@/shared/lib/planLifecycle';
import {
  canonicalPlanTabId,
  openInWorkbench,
  useWorkbenchInspectorStore,
} from '@/shared/stores/useWorkbenchInspectorStore';
import {
  isCanonicalPrimaryPlanKey,
  useUniversalPlanStore,
} from '@/shared/stores/useUniversalPlanStore';
import type { ArtifactSummary } from '@/shared/hooks/useArtifacts';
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
 * Plan Lifecycle header, and advances Plan-First cards to `awaiting_approval`.
 */
export function usePlanWorkbenchSync({
  workspaceId,
  sessionId,
  entries,
  processes,
  isAttemptRunning,
  pendingApproval,
}: UsePlanWorkbenchSyncOptions): void {
  const queryClient = useQueryClient();
  const { workspaces: remoteWorkspaces } = useWorkspacesContext();
  const approvedPlanKeys = useUniversalPlanStore((s) =>
    workspaceId ? s.approvedPlanKeysByWorkspace[workspaceId] : undefined
  );
  const lastOpenedPlanSigRef = useRef<string | null>(null);
  const lastOpenedArtifactSigRef = useRef<string | null>(null);
  const markedAwaitingIssueIdRef = useRef<string | null>(null);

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

  const { data: artifactFiles = [] } = useQuery<
    (ArtifactSummary & { created_at?: string })[]
  >({
    queryKey: ['artifacts', effectiveIssueId],
    queryFn: async () => {
      if (!effectiveIssueId) return [];
      const response = await fetch(`/api/issues/${effectiveIssueId}/artifacts`);
      if (!response.ok) return [];
      const body = await response.json();
      return body?.success && Array.isArray(body.data) ? body.data : [];
    },
    enabled: Boolean(effectiveIssueId),
    refetchInterval: isAttemptRunning ? 2500 : 5000,
  });

  const planArtifact = useMemo(() => {
    return (
      artifactFiles.find((f) => /(^|\/)plan\.md$/i.test(f.path)) ??
      artifactFiles.find((f) => isPlanArtifactPath(f.path)) ??
      null
    );
  }, [artifactFiles]);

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

  // 1. Auto-open artifact `plan.md` only when newly written or genuinely awaiting approval
  useEffect(() => {
    if (!workspaceId || !effectiveIssueId || !planArtifact) return;
    const sig = `${effectiveIssueId}:${planArtifact.path}:${planArtifact.size}:${planArtifact.created_at ?? ''}`;
    if (lastOpenedArtifactSigRef.current === sig) return;

    const alreadyInitialized = lastOpenedArtifactSigRef.current !== null;
    const planWorkflow = getPlanWorkflowMeta(linkedIssue?.extension_metadata);
    const isApprovedAnywhere =
      planWorkflow?.status === 'approved' ||
      hasLocalPlanApproval(`artifact:${effectiveIssueId}:${planArtifact.path}`);
    const shouldAutoOpenOnMount =
      planWorkflow?.status === 'awaiting_approval' ||
      (!isApprovedAnywhere && !executionSummary.hasExecutionWorkAfterPlan);

    lastOpenedArtifactSigRef.current = sig;

    if (alreadyInitialized || shouldAutoOpenOnMount) {
      void queryClient.invalidateQueries({
        queryKey: [
          'workbench-artifact-text',
          effectiveIssueId,
          planArtifact.path,
        ],
      });
      openInWorkbench(workspaceId, {
        type: 'artifact',
        issueId: effectiveIssueId,
        path: planArtifact.path,
        name: planArtifact.name,
        mime: planArtifact.mime,
        sizeBytes: planArtifact.size,
      });
    }
  }, [
    effectiveIssueId,
    executionSummary.hasExecutionWorkAfterPlan,
    hasLocalPlanApproval,
    linkedIssue?.extension_metadata,
    planArtifact,
    queryClient,
    workspaceId,
  ]);

  // 2. Sync open inline plan tabs & auto-open inline `plan_presentation` ONLY when awaiting approval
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
    const isUnapprovedIssuePlanFirst = Boolean(
      planWorkflow?.enabled && planWorkflow.status !== 'approved'
    );
    const planTabId = canonicalPlanTabId(workspaceId);
    const approvalId =
      latestMilestone.status.status === 'pending_approval'
        ? latestMilestone.status.approval_id
        : pendingApproval?.approvalId;
    const executionProcessId = pendingApproval?.executionProcessId;
    const resolvedPlanStatus: 'pending_approval' | 'approved' | 'handed_off' =
      latestMilestone.semanticKind === 'exit_approval' ||
      isUnapprovedIssuePlanFirst
        ? isInlineApprovedLocally || planWorkflow?.status === 'approved'
          ? 'approved'
          : 'pending_approval'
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

    if (planArtifact) return;

    const shouldAutoOpenInline =
      (latestMilestone.semanticKind === 'exit_approval' ||
        isUnapprovedIssuePlanFirst) &&
      (latestMilestone.status.status === 'pending_approval' ||
        planWorkflow?.status === 'awaiting_approval' ||
        (!isInlineApprovedLocally &&
          planWorkflow?.status !== 'approved' &&
          !executionSummary.hasExecutionWorkAfterPlan));

    if (!shouldAutoOpenInline) return;

    const sig = `${workspaceId}:${latestMilestone.key}:${latestMilestone.markdown.length}:${approvalId ?? ''}`;
    if (lastOpenedPlanSigRef.current === sig) return;
    lastOpenedPlanSigRef.current = sig;

    openInWorkbench(workspaceId, {
      type: 'plan',
      id: planTabId,
      title: 'plan.md',
      path: 'plan.md',
      issueId: effectiveIssueId,
      sessionId,
      inlineContent: latestMilestone.markdown,
      planApprovalId: approvalId,
      planExecutionProcessId: executionProcessId,
      planStatus: 'pending_approval',
      planMilestones: milestones,
      activeMilestoneKey:
        milestones.length > 1 ? latestMilestone.key : undefined,
    });
  }, [
    effectiveIssueId,
    executionSummary.hasExecutionWorkAfterPlan,
    isInlineApprovedLocally,
    latestMilestone,
    linkedIssue?.extension_metadata,
    milestones,
    pendingApproval?.approvalId,
    pendingApproval?.executionProcessId,
    planArtifact,
    sessionId,
    workspaceId,
  ]);

  // 3. Flip single-card Plan-First metadata from `planning` -> `awaiting_approval`
  useEffect(() => {
    if (!linkedIssue || isInlineApprovedLocally) return;
    const wf = getPlanWorkflowMeta(linkedIssue.extension_metadata);
    if (!wf || wf.status !== 'planning') return;
    const readyToPromote =
      (!isAttemptRunning && Boolean(planArtifact || latestMilestone)) ||
      Boolean(
        latestMilestone &&
          (latestMilestone.status.status === 'pending_approval' ||
            pendingApproval)
      );
    if (!readyToPromote) return;
    if (markedAwaitingIssueIdRef.current === linkedIssue.id) return;
    markedAwaitingIssueIdRef.current = linkedIssue.id;

    void kanbanApi
      .updateIssue(linkedIssue.id, {
        extension_metadata: {
          plan_workflow: {
            enabled: true,
            status: 'awaiting_approval',
            plan_path: planArtifact?.path ?? 'plan.md',
          },
        },
      })
      .then(() => {
        void queryClient.invalidateQueries({
          queryKey: ['issue', linkedIssue.id],
        });
      })
      .catch(() => {
        markedAwaitingIssueIdRef.current = null;
      });
  }, [
    isAttemptRunning,
    isInlineApprovedLocally,
    latestMilestone,
    linkedIssue,
    pendingApproval,
    planArtifact,
    queryClient,
  ]);
}
