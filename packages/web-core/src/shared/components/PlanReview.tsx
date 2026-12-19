import { usePlanAgent } from '@/shared/components/PlanAgent';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  CheckIcon,
  GitBranchIcon,
  LightningIcon,
  LockKeyOpenIcon,
  PencilSimpleIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { PermissionPolicy } from 'shared/types';
import {
  kanbanApi,
  type PlanCheckoutInspection,
  type PlanDecisionAction,
  type PlanReviewResponse,
} from '@/shared/lib/api';
import { MarkdownPreview } from '@/shared/components/MarkdownPreview';
import { useTheme } from '@/shared/hooks/useTheme';
import { getActualTheme } from '@/shared/lib/theme';
import { extractPlanOptionChips } from '@/shared/lib/planWorkflow';
import { useUniversalPlanStore } from '@/shared/stores/useUniversalPlanStore';
import { cn } from '@/shared/lib/utils';

export type PlanReviewTriggerVariant =
  | 'captain_card'
  | 'crew_banner'
  | 'compact_button'
  | 'modal_only';

interface PlanReviewProps {
  issue: string;
  label: string;
  title?: string;
  workspaceId?: string;
  workspaceName?: string | null;
  revision?: string;
  vi: boolean;
  variant?: PlanReviewTriggerVariant;
  radioViewOnly?: boolean;
  initialFocus?: 'approve' | 'replan';
  openInitially?: boolean;
  onOpenWorkbench?: (workspaceId: string, issueId: string) => void;
  onClose?: () => void;
}

function resolveCheckoutPresentation(
  checkout: PlanCheckoutInspection | undefined,
  vi: boolean
) {
  if (!checkout) {
    return {
      tone: 'neutral' as const,
      title: vi ? 'Kiểm tra khi duyệt' : 'Checked on approval',
      detail: vi
        ? 'Server kiểm tra worktree sạch & base commit'
        : 'Server verifies clean worktree & base commit',
    };
  }
  switch (checkout.state) {
    case 'ready':
      return {
        tone: 'success' as const,
        title: vi ? 'Sẵn sàng triển khai' : 'Ready to implement',
        detail: vi
          ? 'Worktree sạch · Khớp base commit'
          : 'Clean worktree · Matches base commit',
      };
    case 'base_changed':
      return {
        tone: 'error' as const,
        title: vi ? 'Lệch Base Commit' : 'Base commit changed',
        detail:
          checkout.repos
            .filter(
              (r) =>
                r.current_sha &&
                r.expected_sha &&
                r.current_sha !== r.expected_sha
            )
            .map(
              (r) =>
                `HEAD ${r.current_sha?.slice(0, 8)} ≠ ${r.expected_sha.slice(0, 8)}`
            )
            .join(', ') ||
          checkout.message ||
          (vi
            ? 'Mã nguồn nền đã đổi so với lúc lập Plan'
            : 'Checkout HEAD moved since planning'),
      };
    case 'branch_changed':
      return {
        tone: 'error' as const,
        title: vi ? 'Đổi nhánh Git' : 'Branch changed',
        detail:
          checkout.message ||
          (vi
            ? 'Worktree không còn ở nhánh đã lập Plan'
            : 'Worktree branch changed since planning'),
      };
    case 'dirty_worktree':
      return {
        tone: 'warn' as const,
        title: vi ? 'Worktree có thay đổi chưa commit' : 'Worktree is dirty',
        detail:
          checkout.message ||
          (vi
            ? 'Cần làm sạch worktree hoặc lập lại Plan'
            : 'Clean worktree or re-plan before approving'),
      };
    case 'git_unwritable':
      return {
        tone: 'error' as const,
        title: vi ? 'Không thể ghi Git metadata' : 'Git metadata not writable',
        detail:
          checkout.message ||
          (vi
            ? 'Kiểm tra quyền ghi .git của worktree'
            : 'Check .git write permissions'),
      };
    case 'missing_base':
    default:
      return {
        tone: 'warn' as const,
        title: vi ? 'Thiếu Base Commit / Snapshot' : 'Missing plan base',
        detail:
          checkout.message ||
          (vi
            ? 'Hãy yêu cầu Crew lập lại Plan trên checkout hiện tại'
            : 'Ask Crew to re-plan against the current checkout'),
      };
  }
}

// Only an explicit click on the fetched revision can initiate a decision.
// Never consume a generated suggestion or a synthetic conversation entry.
export function PlanReview({
  issue,
  label,
  title,
  workspaceId,
  workspaceName,
  revision,
  vi,
  variant = 'crew_banner',
  radioViewOnly,
  initialFocus = 'approve',
  openInitially = false,
  onOpenWorkbench,
  onClose,
}: PlanReviewProps) {
  const client = useQueryClient();
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const dialog = useRef<HTMLDialogElement>(null);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(openInitially);
  const [focusMode, setFocusMode] = useState<'approve' | 'replan'>(
    initialFocus
  );
  const [review, setReview] = useState<PlanReviewResponse>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [note, setNote] = useState('');
  const [clearQueue, setClearQueue] = useState(true);
  const [executionPolicy, setExecutionPolicy] = useState<PermissionPolicy>(
    PermissionPolicy.AUTO
  );
  const [confirmDisable, setConfirmDisable] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const el = dialog.current;
    if (el && !el.open) {
      el.showModal();
    }
    setError('');
    setReview(undefined);
    setClearQueue(true);
    setConfirmDisable(false);
    void kanbanApi
      .planReview(issue)
      .then((data) => {
        if (active) setReview(data);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [issue, open]);

  useEffect(() => {
    if (!open || !review || focusMode !== 'replan') return;
    const timer = window.setTimeout(() => {
      noteInputRef.current?.focus();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusMode, open, review]);

  const optionChips = useMemo(
    () => (review?.markdown ? extractPlanOptionChips(review.markdown) : []),
    [review?.markdown]
  );

  const checkoutInfo = useMemo(
    () => resolveCheckoutPresentation(review?.checkout, vi),
    [review?.checkout, vi]
  );

  const hasRevision = Boolean(review?.snapshot.revision);
  const checkoutReady = !review?.checkout || review.checkout.state === 'ready';
  const isCaptainReview = review?.status === 'captain_review';
  // A refreshed snapshot must still identify the exact Radio workspace and revision.
  const readOnly =
    radioViewOnly !== undefined &&
    (radioViewOnly ||
      !revision ||
      review?.snapshot.revision !== revision ||
      review.snapshot.workspace !== workspaceId ||
      review.status !== 'awaiting_approval' ||
      review.captain_note_kind === 'max_rounds_reached' ||
      review.captain_note_kind === 'watchdog_fallback');
  const isOwnerDecisionStage =
    !readOnly && (isCaptainReview || review?.status === 'awaiting_approval');
  const { agent, selector, unsupported } = usePlanAgent(
    review,
    executionPolicy
  );
  const waitingForCaptain =
    isCaptainReview ||
    review?.captain_note_kind === 'watchdog_fallback' ||
    review?.captain_note_kind === 'max_rounds_reached';
  const canApprove =
    !waitingForCaptain &&
    !unsupported &&
    isOwnerDecisionStage &&
    hasRevision &&
    checkoutReady;
  const resolvedWorkspaceId =
    review?.snapshot.workspace || workspaceId || undefined;
  const shortWs = resolvedWorkspaceId ? resolvedWorkspaceId.slice(0, 8) : null;
  const resolvedWorkspaceName =
    review?.workspace_name ||
    workspaceName ||
    (shortWs ? `WS ${shortWs}` : null);
  const shortRevision = (review?.snapshot.revision || revision || '').slice(
    0,
    12
  );
  const resolvedTitle = review?.issue_title || title;
  const resolvedLabel = review?.issue_simple_id || label;

  function openModal(mode: 'approve' | 'replan') {
    setFocusMode(mode);
    setOpen(true);
  }

  function close() {
    if (locked.current) return;
    if (dialog.current?.open) {
      dialog.current.close();
    }
    setOpen(false);
    setConfirmDisable(false);
    onClose?.();
  }

  function appendToNote(snippet: string) {
    setNote((prev) => {
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed} ${snippet}` : snippet;
    });
    noteInputRef.current?.focus();
  }

  async function decide(action: PlanDecisionAction) {
    if (readOnly || !review || locked.current) return;
    if (action !== 'disable' && !review.snapshot.workspace) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      await kanbanApi.decidePlan(issue, {
        snapshot: review.snapshot.workspace ? review.snapshot : undefined,
        action,
        note: action === 'disable' ? undefined : note,
        ...(action === 'approve'
          ? { execution_policy: executionPolicy, execution_agent: agent }
          : {}),
        ...(clearQueue && (review.queued_count ?? 0) > 0 && action !== 'disable'
          ? { clear_queue: true }
          : {}),
      });
      if (review.snapshot.workspace) {
        useUniversalPlanStore
          .getState()
          .setPlanMode(review.snapshot.workspace, action === 'replan');
        window.dispatchEvent(
          new CustomEvent('hivekanban:plan-decision-applied', {
            detail: {
              workspaceId: review.snapshot.workspace,
              action,
              executionPolicy:
                action === 'approve' ? executionPolicy : PermissionPolicy.PLAN,
            },
          })
        );
      }
      if (dialog.current?.open) {
        dialog.current.close();
      }
      setOpen(false);
      setNote('');
      setConfirmDisable(false);
      onClose?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      locked.current = false;
      setBusy(false);
      for (const key of [
        ['issue', issue],
        ['issues'],
        ['plan-runs'],
        ['artifacts', issue],
        ['workbench-artifact-text', issue],
      ]) {
        void client.invalidateQueries({ queryKey: key });
      }
    }
  }

  const baseShaPreview =
    review?.snapshot.bases.map(([, sha]) => sha.slice(0, 8)).join(', ') || '';

  return (
    <>
      {!openInitially && variant === 'captain_card' && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-amber-200">
              {vi
                ? `🟡 ${label} · Chờ bạn duyệt Plan`
                : `🟡 ${label} · Plan awaiting review`}
            </span>
            {resolvedWorkspaceName && (
              <span className="rounded border border-border bg-secondary px-2 py-0.5 font-ibm-plex-mono text-xs text-normal">
                {resolvedWorkspaceName}
              </span>
            )}
          </div>
          {title && (
            <p className="text-xs font-medium text-high line-clamp-1">
              {title}
            </p>
          )}
          <p className="text-xs text-low leading-relaxed">
            {vi
              ? 'Chat với Captain không tự mở khóa quyền ghi — bấm xem Plan để chọn phương án và mở khóa trực tiếp trên workspace đích.'
              : 'Chatting with Captain cannot unlock writes — review the plan to pick an option and unlock the bound workspace.'}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => openModal('approve')}
              className="rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-on-brand hover:bg-brand-hover transition-colors"
            >
              {vi ? 'Xem & Duyệt Plan' : 'Review & Approve'}
            </button>
            <button
              type="button"
              onClick={() => openModal('replan')}
              className="rounded-md border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-normal hover:text-high transition-colors"
            >
              {vi ? 'Lập lại Plan' : 'Re-plan'}
            </button>
          </div>
        </div>
      )}

      {!openInitially && variant === 'crew_banner' && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-amber-200">
              {vi
                ? '🟡 Plan đã sẵn sàng chờ bạn duyệt'
                : '🟡 Plan ready for your review'}
            </span>
            {shortRevision && (
              <span className="font-ibm-plex-mono text-xs text-low">
                rev {shortRevision}
              </span>
            )}
          </div>
          <p className="text-xs text-low leading-relaxed">
            {vi
              ? 'Crew đang giữ sandbox chỉ đọc. Bạn có thể gõ góp ý trực tiếp vào ô chat Crew để sửa plan, hoặc bấm nút dưới để phê duyệt chạy code.'
              : 'Crew stays read-only. You can type feedback directly in Crew chat to revise the plan, or approve execution below.'}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => openModal('approve')}
              className="rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-on-brand hover:bg-brand-hover transition-colors"
            >
              {vi ? 'Xem & Duyệt Plan' : 'Review & Approve'}
            </button>
            <button
              type="button"
              onClick={() => openModal('replan')}
              className="rounded-md border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-normal hover:text-high transition-colors"
            >
              {vi ? 'Yêu cầu sửa lại Plan' : 'Request revision'}
            </button>
          </div>
        </div>
      )}

      {!openInitially && variant === 'compact_button' && (
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/45 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition-colors"
          onClick={() => openModal('approve')}
        >
          {vi ? 'Xem & Duyệt Plan' : 'Review plan'} · {label}
        </button>
      )}

      {open && (
        <dialog
          ref={dialog}
          aria-label={resolvedLabel}
          onClose={close}
          onCancel={(e) => {
            if (busy) e.preventDefault();
          }}
          className="m-auto w-[min(860px,94vw)] rounded-xl border border-border bg-panel p-0 text-normal shadow-2xl backdrop:bg-black/60"
        >
          <div className="flex max-h-[86vh] flex-col">
            {/* Modal Header */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded border border-border bg-secondary px-2 py-0.5 font-ibm-plex-mono text-xs font-semibold text-high">
                    {resolvedLabel}
                  </span>
                  <span
                    className={cn(
                      'rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                      review?.status === 'approved'
                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                        : review?.status === 'planning'
                          ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                          : review?.status === 'captain_review'
                            ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200'
                            : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                    )}
                  >
                    {review?.status === 'approved'
                      ? vi
                        ? '🟢 Plan đã duyệt'
                        : '🟢 Approved'
                      : review?.status === 'planning'
                        ? vi
                          ? '🔵 Đang lập Plan'
                          : '🔵 Planning'
                        : review?.status === 'captain_review'
                          ? vi
                            ? '🟣 Captain đang rà Plan'
                            : '🟣 Captain reviewing'
                          : vi
                            ? '🟡 Chờ bạn duyệt Plan'
                            : '🟡 Awaiting approval'}
                  </span>
                  {shortRevision && (
                    <span className="rounded-full border border-brand/35 bg-brand/10 px-2.5 py-0.5 font-ibm-plex-mono text-xs text-brand">
                      rev {shortRevision}
                    </span>
                  )}
                </div>
                {resolvedTitle && (
                  <h2 className="text-sm sm:text-base font-semibold text-high leading-snug">
                    {resolvedTitle}
                  </h2>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {onOpenWorkbench && resolvedWorkspaceId && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      close();
                      onOpenWorkbench(resolvedWorkspaceId, issue);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-secondary px-2.5 py-1.5 text-xs font-medium text-normal hover:text-high transition-colors"
                  >
                    <ArrowSquareOutIcon className="size-3.5" />
                    <span>{vi ? 'Mở Right Workbench' : 'Open Workbench'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={close}
                  aria-label={vi ? 'Đóng' : 'Close'}
                  className="inline-flex items-center justify-center rounded-lg border border-border bg-secondary p-1.5 text-low hover:text-high transition-colors"
                >
                  <XIcon className="size-4" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-3">
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-error/45 bg-error/10 px-3 py-2.5 text-xs text-error"
                >
                  <WarningCircleIcon className="size-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {review ? (
                <>
                  {/* 4-card Verification Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
                    <div className="rounded-lg border border-border bg-secondary/40 p-2.5 space-y-0.5">
                      <div className="text-low">
                        {vi ? 'Workspace thực thi' : 'Target workspace'}
                      </div>
                      <div className="font-semibold text-high truncate">
                        {resolvedWorkspaceName || '—'}
                      </div>
                      {shortWs && (
                        <div className="font-ibm-plex-mono text-low">
                          id: {shortWs}
                        </div>
                      )}
                    </div>

                    <div className="rounded-lg border border-border bg-secondary/40 p-2.5 space-y-0.5">
                      <div className="flex items-center gap-1 text-low">
                        <GitBranchIcon className="size-3.5" />
                        <span>
                          {vi ? 'Nhánh & Base Commit' : 'Branch & Base'}
                        </span>
                      </div>
                      <div className="font-ibm-plex-mono font-semibold text-high truncate">
                        {review.workspace_branch || '—'}
                      </div>
                      <div className="font-ibm-plex-mono text-low">
                        {baseShaPreview
                          ? `base: ${baseShaPreview}`
                          : vi
                            ? 'Chưa khóa base SHA'
                            : 'No base SHA'}
                      </div>
                    </div>

                    <div
                      className={cn(
                        'rounded-lg border p-2.5 space-y-0.5',
                        checkoutInfo.tone === 'success'
                          ? 'border-emerald-500/40 bg-emerald-500/10'
                          : checkoutInfo.tone === 'error'
                            ? 'border-rose-500/40 bg-rose-500/10'
                            : checkoutInfo.tone === 'warn'
                              ? 'border-amber-500/40 bg-amber-500/10'
                              : 'border-border bg-secondary/40'
                      )}
                    >
                      <div className="text-low">
                        {vi ? 'Kiểm tra Git Preflight' : 'Git Preflight'}
                      </div>
                      <div className="font-semibold text-high">
                        {checkoutInfo.title}
                      </div>
                      <div className="text-low break-words">
                        {checkoutInfo.detail}
                      </div>
                    </div>

                    <div className="rounded-lg border border-border bg-secondary/40 p-2.5 space-y-0.5">
                      <div className="flex items-center gap-1 text-low">
                        <ShieldCheckIcon className="size-3.5" />
                        <span>
                          {vi ? 'Phạm vi quyền sau duyệt' : 'Approval scope'}
                        </span>
                      </div>
                      <div className="font-semibold text-high">
                        {vi ? 'Ghi cục bộ worktree' : 'Local worktree only'}
                      </div>
                      <div className="text-low">
                        {vi
                          ? 'Không push, deploy hay từ xa'
                          : 'No push, deploy or remote'}
                      </div>
                    </div>
                  </div>

                  {/* Captain Assessment Banner (ADR-116) */}
                  {(isCaptainReview || Boolean(review.captain_note)) && (
                    <div
                      className={cn(
                        'rounded-lg border px-3 py-2.5 text-xs space-y-1',
                        review.captain_note_kind === 'endorsed'
                          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-100'
                          : review.captain_note_kind === 'watchdog_fallback'
                            ? 'border-border bg-secondary/50 text-normal'
                            : 'border-indigo-500/35 bg-indigo-500/10 text-indigo-100'
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">
                          {isCaptainReview
                            ? vi
                              ? 'Captain đang tự rà soát Plan trước khi trình bạn duyệt'
                              : 'Captain is pre-reviewing this plan before escalating to you'
                            : review.captain_note_kind === 'endorsed'
                              ? vi
                                ? 'Đánh giá từ Captain (đã trình bạn duyệt)'
                                : 'Captain assessment (endorsed for your review)'
                              : review.captain_note_kind === 'watchdog_fallback'
                                ? vi
                                  ? 'Tự động chuyển sang chờ bạn duyệt'
                                  : 'Promoted to your review queue'
                                : vi
                                  ? 'Ghi chú từ Captain'
                                  : 'Captain note'}
                        </span>
                        {(review.captain_rounds ?? 0) > 0 && (
                          <span className="rounded border border-current/25 px-1.5 py-0.5 font-ibm-plex-mono text-[11px]">
                            {vi
                              ? `Vòng rà ${review.captain_rounds}/2`
                              : `Captain round ${review.captain_rounds}/2`}
                          </span>
                        )}
                      </div>
                      {review.captain_note ? (
                        <p className="leading-relaxed opacity-90 whitespace-pre-wrap">
                          {review.captain_note}
                        </p>
                      ) : (
                        isCaptainReview && (
                          <p className="leading-relaxed opacity-85">
                            {vi
                              ? 'Captain có thể yêu cầu Crew sửa tối đa hai vòng. Bạn có thể gửi góp ý trong lúc chờ Captain xác nhận.'
                              : 'Captain may request up to two revisions. You can send feedback while waiting for endorsement.'}
                          </p>
                        )
                      )}
                    </div>
                  )}

                  {/* Checkout mismatch alert */}
                  {isOwnerDecisionStage && (!checkoutReady || !hasRevision) && (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-100">
                      <WarningCircleIcon className="size-4 shrink-0 mt-0.5 text-amber-300" />
                      <div className="space-y-1">
                        <div className="font-semibold">
                          {vi
                            ? 'Không thể duyệt trực tiếp bản Plan này'
                            : 'This plan revision cannot be approved directly'}
                        </div>
                        <p className="text-amber-100/85">
                          {checkoutInfo.detail} ·{' '}
                          {vi
                            ? 'Hãy bấm "Lập lại Plan" để Crew đối chiếu nhanh checkout hiện tại và xuất snapshot mới.'
                            : 'Click "Re-plan" so Crew inspects the current checkout and emits a fresh verified snapshot.'}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Plan Content Viewer Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-xs font-semibold text-high">
                      {vi
                        ? 'Nội dung kế hoạch (plan.md do Host lưu & khóa hash)'
                        : 'Proposed plan (host-verified plan.md)'}
                    </span>
                    <div className="inline-flex rounded-lg border border-border bg-secondary/60 p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setViewMode('rendered')}
                        className={cn(
                          'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                          viewMode === 'rendered'
                            ? 'bg-brand text-on-brand'
                            : 'text-low hover:text-high'
                        )}
                      >
                        {vi ? 'Bản đọc' : 'Formatted'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('raw')}
                        className={cn(
                          'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                          viewMode === 'raw'
                            ? 'bg-brand text-on-brand'
                            : 'text-low hover:text-high'
                        )}
                      >
                        {vi ? 'Markdown gốc' : 'Raw Markdown'}
                      </button>
                    </div>
                  </div>

                  {/* Plan Markdown / Raw Body */}
                  <div className="max-h-72 overflow-y-auto rounded-xl border border-border bg-primary p-3.5 text-xs sm:text-sm select-text">
                    {review.markdown ? (
                      viewMode === 'rendered' ? (
                        <MarkdownPreview
                          content={review.markdown}
                          theme={actualTheme}
                          onCommentSection={
                            readOnly
                              ? undefined
                              : (heading) =>
                                  appendToNote(
                                    vi
                                      ? `Mục "${heading}":`
                                      : `Section "${heading}":`
                                  )
                          }
                        />
                      ) : (
                        <pre className="whitespace-pre-wrap break-words font-ibm-plex-mono text-xs text-normal">
                          {review.markdown}
                        </pre>
                      )
                    ) : (
                      <p className="text-xs text-low">
                        {vi
                          ? 'Crew đang hoàn thiện bản Plan đầu tiên...'
                          : 'Crew is still drafting the initial plan...'}
                      </p>
                    )}
                  </div>

                  {/* Owner decision / revision note */}
                  {isOwnerDecisionStage && (
                    <div className="space-y-2 pt-1">
                      {selector(vi)}
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
                        <span className="font-semibold text-high">
                          {vi
                            ? 'Chế độ chạy code sau khi duyệt:'
                            : 'Execution mode after approval:'}
                        </span>
                        <div className="inline-flex rounded-lg border border-border bg-primary p-0.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              setExecutionPolicy(PermissionPolicy.AUTO)
                            }
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                              executionPolicy === PermissionPolicy.AUTO
                                ? 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-200'
                                : 'text-low hover:text-high'
                            )}
                          >
                            <LightningIcon className="size-3.5" weight="bold" />
                            <span>{vi ? 'Tự động (Auto)' : 'Auto'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              setExecutionPolicy(PermissionPolicy.SUPERVISED)
                            }
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                              executionPolicy === PermissionPolicy.SUPERVISED
                                ? 'border border-amber-500/40 bg-amber-500/20 text-amber-200'
                                : 'text-low hover:text-high'
                            )}
                          >
                            <ShieldCheckIcon
                              className="size-3.5"
                              weight="bold"
                            />
                            <span>{vi ? 'Hỏi quyền' : 'Supervised'}</span>
                          </button>
                        </div>
                      </div>
                      {(review.queued_count ?? 0) > 0 && (
                        <label className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100 cursor-pointer">
                          <input
                            type="checkbox"
                            className="mt-0.5 accent-amber-400"
                            checked={clearQueue}
                            disabled={busy}
                            onChange={(e) => setClearQueue(e.target.checked)}
                          />
                          <span>
                            {vi
                              ? `Xoá ${review.queued_count} tin nhắn đang chờ trong hàng đợi trước khi chuyển chế độ`
                              : `Clear ${review.queued_count} pending queued message(s) before switching mode`}
                          </span>
                        </label>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor={`plan-owner-note-${issue}`}
                          className="text-xs font-semibold text-high"
                        >
                          {vi
                            ? 'Chỉ đạo thực thi hoặc góp ý lập lại Plan (tuỳ chọn · gửi kèm vào lượt Crew)'
                            : 'Implementation choice or revision note (optional · passed to Crew)'}
                        </label>
                        {optionChips.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {optionChips.map((chip) => (
                              <button
                                key={chip}
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  appendToNote(
                                    vi ? `Duyệt ${chip}.` : `Approve ${chip}.`
                                  )
                                }
                                className="rounded-full border border-brand/40 bg-brand/10 px-2.5 py-0.5 text-xs font-medium text-brand hover:bg-brand/20 transition-colors"
                              >
                                + {chip}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <textarea
                        id={`plan-owner-note-${issue}`}
                        ref={noteInputRef}
                        rows={2}
                        maxLength={4000}
                        disabled={busy}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={
                          focusMode === 'replan'
                            ? vi
                              ? 'Nhập điểm cần Crew chỉnh sửa lại trong Plan (sẽ giữ chế độ chỉ đọc)...'
                              : 'Describe what Crew should revise in the plan (stays read-only)...'
                            : vi
                              ? 'Ví dụ: Duyệt Phương án B, giữ nguyên schema DB cũ và chạy pytest trước khi báo cáo...'
                              : 'Example: Approve Option B, keep existing DB schema and run tests before reporting...'
                        }
                        className="w-full rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs text-high placeholder:text-low focus:border-brand focus:outline-none"
                      />
                    </div>
                  )}
                </>
              ) : (
                <div className="py-8 text-center text-xs text-low">
                  {vi ? 'Đang tải kế hoạch…' : 'Loading plan…'}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-secondary/20 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                {readOnly && (
                  <span className="text-xs text-low">
                    Chỉ đọc · Xem trạng thái mới nhất tại Hive Core
                  </span>
                )}
                {!readOnly &&
                  review &&
                  (review.status === 'planning' ||
                    review.status === 'captain_review' ||
                    review.status === 'awaiting_approval') &&
                  (confirmDisable ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void decide('disable')}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30 transition-colors disabled:opacity-50"
                      >
                        {vi
                          ? 'Xác nhận tắt khóa Plan-First'
                          : 'Confirm disable Plan-First'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDisable(false)}
                        className="rounded-lg border border-border bg-secondary px-2.5 py-1.5 text-xs text-normal hover:text-high"
                      >
                        {vi ? 'Huỷ' : 'Cancel'}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDisable(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-low hover:text-high transition-colors disabled:opacity-50"
                    >
                      <LockKeyOpenIcon className="size-3.5" />
                      <span>
                        {vi ? 'Tắt khóa Plan-First' : 'Disable Plan-First'}
                      </span>
                    </button>
                  ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={close}
                  className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-normal hover:text-high transition-colors disabled:opacity-50"
                >
                  {vi ? 'Đóng' : 'Close'}
                </button>
                {isOwnerDecisionStage && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide('replan')}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50',
                        !checkoutReady || !hasRevision
                          ? 'bg-brand text-on-brand hover:bg-brand-hover'
                          : 'border border-border bg-secondary text-normal hover:text-high'
                      )}
                    >
                      {!checkoutReady || !hasRevision ? (
                        <ArrowsClockwiseIcon className="size-3.5" />
                      ) : (
                        <PencilSimpleIcon className="size-3.5" />
                      )}
                      <span>
                        {!checkoutReady || !hasRevision
                          ? vi
                            ? 'Lập lại Plan trên base mới'
                            : 'Re-plan on current base'
                          : vi
                            ? 'Yêu cầu sửa lại Plan'
                            : 'Request Plan Revision'}
                      </span>
                    </button>
                    {hasRevision && !waitingForCaptain && (
                      <button
                        type="button"
                        disabled={busy || !canApprove}
                        onClick={() => void decide('approve')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-1.5 text-xs font-semibold text-on-brand hover:bg-brand-hover transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <CheckIcon className="size-3.5" weight="bold" />
                        <span>
                          {vi ? 'Phê duyệt & Chạy code' : 'Approve & Implement'}
                        </span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
