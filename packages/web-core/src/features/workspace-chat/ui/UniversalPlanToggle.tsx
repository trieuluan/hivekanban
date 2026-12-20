import { ListBulletsIcon } from '@phosphor-icons/react';
import { PermissionPolicy } from 'shared/types';
import type { BaseCodingAgent, ExecutorConfig } from 'shared/types';
import type { PlanWorkflowStatus } from '@/shared/lib/planWorkflow';
import { cn } from '@/shared/lib/utils';
import { executorSupportsNativePlanPolicy } from '@/shared/lib/universalPlanPrompt';
import { useUniversalPlanStore } from '@/shared/stores/useUniversalPlanStore';

interface UniversalPlanToggleProps {
  workspaceId: string;
  executor: BaseCodingAgent | null;
  executorConfig: ExecutorConfig | null;
  onOverrideChange: (partial: Partial<ExecutorConfig>) => void;
  variantOptions?: string[];
  onVariantChange?: (variant: string | null) => void;
  issuePlanFirstActive?: boolean;
  issuePlanStatus?: PlanWorkflowStatus | null;
  onIssuePlanFirstChange?: (enabled: boolean) => void;
  disabled?: boolean;
}

export function UniversalPlanToggle({
  workspaceId,
  executor,
  executorConfig,
  onOverrideChange,
  variantOptions,
  onVariantChange,
  issuePlanFirstActive = false,
  issuePlanStatus = null,
  onIssuePlanFirstChange,
  disabled = false,
}: UniversalPlanToggleProps) {
  const isStoredPlan = useUniversalPlanStore((s) =>
    Boolean(s.planModeByWorkspace[workspaceId])
  );
  const previousPolicy = useUniversalPlanStore(
    (s) => s.previousPolicyByWorkspace[workspaceId]
  );
  const previousVariant = useUniversalPlanStore(
    (s) => s.previousVariantByWorkspace[workspaceId]
  );
  const setPlanMode = useUniversalPlanStore((s) => s.setPlanMode);

  const supportsNative = executorSupportsNativePlanPolicy(executor);

  const isNativePlan =
    executorConfig?.permission_policy === PermissionPolicy.PLAN;
  const isVariantPlan = !supportsNative && executorConfig?.variant === 'PLAN';
  const isActive =
    isNativePlan ||
    isVariantPlan ||
    Boolean(issuePlanFirstActive) ||
    isStoredPlan;

  const isReviewPending =
    issuePlanStatus === 'captain_review' ||
    issuePlanStatus === 'awaiting_approval';

  const unsupported = !supportsNative && !isActive && !isReviewPending;
  const handleToggle = () => {
    if (disabled || unsupported) return;
    if (isReviewPending && onIssuePlanFirstChange) {
      onIssuePlanFirstChange(false);
      return;
    }
    const currentPolicy = executorConfig?.permission_policy;
    if (isActive) {
      setPlanMode(workspaceId, false);
      if (supportsNative || isNativePlan) {
        const restored =
          previousPolicy === PermissionPolicy.SUPERVISED
            ? PermissionPolicy.SUPERVISED
            : PermissionPolicy.AUTO;
        onOverrideChange({ permission_policy: restored });
      } else if (!supportsNative && executorConfig?.variant === 'PLAN') {
        const restoredVariant =
          previousVariant ??
          (variantOptions?.includes('DEFAULT') ? 'DEFAULT' : null);
        onVariantChange?.(restoredVariant);
      }
      onIssuePlanFirstChange?.(false);
    } else {
      setPlanMode(
        workspaceId,
        true,
        currentPolicy ?? undefined,
        executorConfig?.variant ?? null
      );
      if (supportsNative) {
        onOverrideChange({ permission_policy: PermissionPolicy.PLAN });
      }
      onIssuePlanFirstChange?.(true);
    }
  };

  return (
    <button
      type="button"
      disabled={disabled || unsupported}
      onClick={handleToggle}
      title={
        unsupported
          ? 'Agent này chưa hỗ trợ Plan chỉ đọc'
          : issuePlanStatus === 'captain_review'
            ? 'Captain đang rà soát Plan-First. Nhấn để mở hộp kiểm tra Plan.'
            : issuePlanStatus === 'awaiting_approval'
              ? 'Plan đã sẵn sàng chờ bạn duyệt. Nhấn để mở hộp duyệt Plan.'
              : isActive
                ? 'Đang bật Chế độ Lên Plan (chỉ khảo sát & xuất plan.md). Nhấn để tắt.'
                : 'Bật Chế độ Lên Plan (Agent chỉ đọc codebase & xuất plan.md chờ duyệt trước khi code)'
      }
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-sm border px-2 text-[11px] font-medium transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed',
        issuePlanStatus === 'captain_review'
          ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
          : isActive
            ? 'border-amber-500/45 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
            : 'border-border bg-primary text-low hover:text-normal'
      )}
    >
      <ListBulletsIcon className="size-3.5" weight="bold" />
      <span className="hd-plan-toggle-text">
        {issuePlanStatus === 'captain_review'
          ? 'Plan · Rà'
          : issuePlanStatus === 'awaiting_approval'
            ? 'Plan · Duyệt'
            : 'Plan'}
      </span>
    </button>
  );
}
