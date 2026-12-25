import { getDesktopBridge } from '@/shared/lib/platform';
import { PlanActivity } from './PlanActivity';
import { PlanMockup, type PlanMockupSnapshot } from './PlanMockup';
import { writeClipboardViaBridge } from '@/shared/lib/clipboard';
import { usePlanAgent } from '@/shared/components/PlanAgent';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowsOutSimpleIcon,
  CaretDownIcon,
  CopyIcon,
  DownloadSimpleIcon,
  GlobeIcon,
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  CheckIcon,
  GitBranchIcon,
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
import { PlanChoices, usePlanChoices } from './PlanChoices';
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
  inline?: boolean;
  onWorkspaceReview?: () => void;
  onOpenMockup?: (preview: PlanMockupSnapshot) => void;
  initialVersion?: number;
  links?: Pick<
    React.ComponentProps<typeof MarkdownPreview>,
    'resolveCodeFile' | 'onOpenCodeFile'
  >;
  onOpenWorkbench?: (
    workspaceId: string,
    issueId: string,
    version?: number
  ) => void;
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
  inline = false,
  onWorkspaceReview,
  onOpenMockup,
  initialVersion,
  links,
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
  const [preview, setPreview] = useState<PlanMockupSnapshot>();
  const trigger = useRef<HTMLButtonElement>(null);
  function returnToPlan() {
    setPreview(undefined);
    requestAnimationFrame(() =>
      trigger.current?.focus({ preventScroll: true })
    );
  }
  const decision = usePlanChoices(issue, review);
  const { note, setNote } = decision;
  const [clearQueue, setClearQueue] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    setError('');
    setExpanded(false);
    setPreview(undefined);
    setReview(undefined);
    setSelected(initialVersion);
    setViewMode('rendered');
    setConfirmDisable(false);
  }, [issue, open, initialVersion]);
  const [selected, setSelected] = useState(initialVersion);
  const latest = useQuery({
    queryKey: ['plan-review', issue, 'live'],
    queryFn: () => kanbanApi.planReview(issue),
    enabled: open,
    refetchInterval: 5000,
    staleTime: 0,
  });
  const versions = useQuery({
    queryKey: ['plan-versions', issue, latest.data?.snapshot.version],
    queryFn: () => kanbanApi.planVersions(issue),
    enabled: open,
  });
  const current = latest.data;
  const stale = Boolean(
    review &&
      current &&
      current.status !== 'planning' &&
      review.status !== 'planning' &&
      (review.snapshot.version !== current.snapshot.version ||
        review.snapshot.revision !== current.snapshot.revision ||
        review.snapshot.execution !== current.snapshot.execution)
  );
  useEffect(() => {
    if (open && current && !stale) setReview(current);
  }, [current, open, stale, initialVersion]);
  const queueKey = JSON.stringify(review?.queued_ids);
  useEffect(
    () => setClearQueue(false),
    [queueKey, open, selected, review?.snapshot.version]
  );
  const planning = review?.status === 'planning' && !review.snapshot.revision;
  const previous = planning
    ? versions.data?.find(
        (v) => v.snapshot.workspace === review.snapshot.workspace
      )?.version
    : undefined;
  const version = selected ?? previous ?? review?.snapshot.version;
  const historical = selected != null && selected !== review?.snapshot.version;
  const archive = useQuery({
    queryKey: [
      'plan-version',
      issue,
      version,
      current?.status,
      current?.snapshot.version,
    ],
    queryFn: () => kanbanApi.planVersion(issue, version!),
    enabled: open && version != null,
  });
  const documentText =
    historical ||
    previous != null ||
    (review?.snapshot.version && !review.snapshot.revision)
      ? archive.data?.markdown
      : review?.markdown;
  const mockup = version != null ? archive.data?.mockup : review?.legacy_mockup;
  const finishing =
    review?.planner_running &&
    !review.planner_waiting &&
    (review.status === 'awaiting_approval' ||
      review.status === 'captain_review');
  const [settings, setSettings] = useState(false);
  const [expanded, setExpanded] = useState(false);
  function selectVersion(v?: number) {
    setSettings(false);
    setSelected(v);
    setViewMode('rendered');
    setConfirmDisable(false);
    setExpanded(false);
  }

  useEffect(() => {
    if (!open || !review || focusMode !== 'replan' || !noteInputRef.current)
      return;
    const timer = window.setTimeout(() => {
      noteInputRef.current?.focus();
      setFocusMode('approve');
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusMode, open, review, archive.data]);

  const checkoutInfo = useMemo(
    () => resolveCheckoutPresentation(review?.checkout, vi),
    [review?.checkout, vi]
  );

  const hasRevision = Boolean(review?.snapshot.revision);
  const checkoutReady = review?.checkout?.state === 'ready';
  const isCaptainReview = review?.status === 'captain_review';
  // A refreshed snapshot must still identify the exact Radio workspace and revision.
  const readOnly =
    current?.status !== review?.status ||
    historical ||
    stale ||
    finishing ||
    latest.isError ||
    (!latest.isFetchedAfterMount && latest.isFetching) ||
    Boolean(
      inline && workspaceId && review?.snapshot.workspace !== workspaceId
    ) ||
    Boolean(
      version != null &&
        (!archive.data ||
          archive.isError ||
          archive.data.snapshot.version !== version ||
          (!historical &&
            review?.snapshot.revision &&
            (archive.data.snapshot.execution !== review.snapshot.execution ||
              archive.data.snapshot.workspace !== review.snapshot.workspace ||
              archive.data.snapshot.revision !== review.snapshot.revision ||
              archive.data.markdown.trim() !== review.markdown.trim())))
    ) ||
    (radioViewOnly !== undefined &&
      (radioViewOnly ||
        !revision ||
        review?.snapshot.revision !== revision ||
        review.snapshot.workspace !== workspaceId ||
        review.status !== 'awaiting_approval' ||
        review.captain_note_kind === 'max_rounds_reached' ||
        review.captain_note_kind === 'watchdog_fallback'));
  const isOwnerDecisionStage =
    !readOnly && (isCaptainReview || review?.status === 'awaiting_approval');
  const {
    agent,
    label: agentLabel,
    selector,
    policy: executionPolicy,
    policySelector,
  } = usePlanAgent(review);
  const waitingForCaptain =
    isCaptainReview ||
    review?.captain_note_kind === 'watchdog_fallback' ||
    review?.captain_note_kind === 'max_rounds_reached';
  const queueBlocked = Boolean(review?.queued_count) && !clearQueue;
  const canApprove =
    !queueBlocked &&
    !waitingForCaptain &&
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
  const shortRevision = (
    historical || previous != null
      ? (archive.data?.snapshot.revision ?? '')
      : review?.snapshot.revision || revision || ''
  ).slice(0, 12);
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
    setPreview(undefined);
    setOpen(false);
    setConfirmDisable(false);
    onClose?.();
  }

  function appendToNote(snippet: string) {
    if (inline && workspaceId) {
      window.dispatchEvent(
        new CustomEvent('hivekanban:insert-chat-markdown', {
          detail: { workspaceId, markdown: snippet, planFeedback: true },
        })
      );
      return;
    }
    setNote([note.trimEnd(), snippet].filter(Boolean).join(' ').slice(0, 4000));
    noteInputRef.current?.focus();
  }

  async function decide(action: PlanDecisionAction) {
    if (
      readOnly ||
      !review ||
      locked.current ||
      (action === 'replan' && (inline || queueBlocked || !note.trim())) ||
      (action === 'approve' && (!canApprove || decision.missing))
    )
      return;
    if (action !== 'disable' && !review.snapshot.workspace) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      await kanbanApi.decidePlan(issue, {
        snapshot: review.snapshot.workspace ? review.snapshot : undefined,
        action,
        note: action === 'disable' ? undefined : note,
        selections: action === 'disable' ? undefined : decision.selections,
        ...(action === 'approve'
          ? { execution_policy: executionPolicy, execution_agent: agent }
          : {}),
        ...(clearQueue && (review.queued_count ?? 0) > 0 && action !== 'disable'
          ? { clear_queue: true, queued_ids: review.queued_ids }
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
      if (!inline) setOpen(false);
      else {
        setReview(undefined);
        void latest.refetch();
      }
      decision.clear();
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
        ['plan-review', issue],
        ['artifacts', issue],
        ['workbench-artifact-text', issue],
      ]) {
        void client.invalidateQueries({ queryKey: key });
      }
    }
  }

  const baseShaPreview =
    review?.snapshot.bases.map(([, sha]) => sha.slice(0, 8)).join(', ') || '';

  function downloadPlan() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([documentText ?? '']));
    a.download = 'plan-' + (version ?? 'current') + '.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const statusBadge = (
    <>
      <span
        className={cn(
          'rounded-full border px-2.5 py-0.5 text-xs font-semibold',
          review?.planner_interrupted && !historical
            ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
            : review?.status === 'approved'
              ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
              : review?.status === 'planning'
                ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                : review?.status === 'captain_review'
                  ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200'
                  : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
        )}
      >
        {historical
          ? vi
            ? 'Lịch sử · Chỉ xem'
            : 'History · Read only'
          : finishing
            ? vi
              ? 'Đang kết thúc lượt lập kế hoạch'
              : 'Finishing planning turn'
            : review?.status === 'approved'
              ? vi
                ? '🟢 Plan đã duyệt'
                : '🟢 Approved'
              : review?.status === 'planning'
                ? review.planner_interrupted
                  ? vi
                    ? 'Lập Plan bị gián đoạn'
                    : 'Planning interrupted'
                  : vi
                    ? '🔵 Đang lập Plan'
                    : '🔵 Planning'
                : review?.status === 'captain_review'
                  ? vi
                    ? '🟣 Captain đang rà Plan'
                    : '🟣 Captain reviewing'
                  : vi
                    ? inline
                      ? 'Chờ duyệt'
                      : '🟡 Chờ bạn duyệt Plan'
                    : '🟡 Awaiting approval'}
      </span>
    </>
  );
  const alerts = (
    <>
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-error/45 bg-error/10 px-3 py-2.5 text-xs text-error"
        >
          <WarningCircleIcon className="size-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {latest.isError && <p role="alert">{latest.error.message}</p>}
    </>
  );
  const mockupButton = mockup && review && (!inline || onOpenMockup) && (
    <button
      type="button"
      ref={trigger}
      disabled={busy}
      onClick={() => {
        const snapshot = {
          html: mockup,
          notes: archive.data?.notes,
          version,
          revision:
            (version != null
              ? archive.data?.snapshot.revision
              : review.snapshot.revision) ||
            review.snapshot.execution ||
            '',
          label: resolvedLabel,
          vi,
        };
        if (inline) return onOpenMockup?.(snapshot);
        const launch = getDesktopBridge()?.openPlanMockup;
        if (!launch) return setPreview(snapshot);
        const button = trigger.current;
        const { revision, notes } = snapshot;
        const suffix =
          version != null
            ? (vi ? 'Bản ' : 'Version ') + version
            : revision.slice(0, 12);
        void launch({
          issue,
          revision,
          title: ['Mockup', resolvedLabel, suffix].filter(Boolean).join(' · '),
          html: mockup,
          notes,
          vi,
        }).catch(() => {
          if (button && trigger.current === button) setPreview(snapshot);
        });
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/20"
    >
      <GlobeIcon className="size-3.5" />
      {vi ? 'Mở mockup' : 'Open mockup'}
      <ArrowSquareOutIcon className="size-3" />
    </button>
  );
  const versionControls = review && (
    <>
      <div className="flex min-w-0 flex-wrap gap-2 items-center text-xs empty:hidden">
        {(historical ||
          stale ||
          versions.data?.some(
            (v) => v.version !== review.snapshot.version
          )) && (
          <select
            aria-label={vi ? 'Phiên bản' : 'Version'}
            disabled={busy}
            title={
              versions.data?.find((v) => v.version === version)?.published_at
            }
            className="min-w-0 max-w-full rounded-md border border-border bg-secondary px-1 py-1 text-xs text-normal"
            value={version ?? ''}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (n === current?.snapshot.version) setReview(current);
              selectVersion(n === previous ? undefined : n || undefined);
            }}
          >
            {previous == null &&
              !versions.data?.some(
                (v) => v.version === review.snapshot.version
              ) && (
                <option value={review.snapshot.version ?? ''}>
                  {vi ? 'Kế hoạch hiện tại' : 'Current plan'}
                </option>
              )}
            {versions.data?.map((v) => (
              <option
                key={v.version}
                value={v.version}
                title={v.published_at.slice(0, 16) + ' UTC'}
              >
                {vi ? 'Bản' : 'Version'} {v.version} ·{' '}
                {v.version === current?.snapshot.version
                  ? vi
                    ? 'Hiện tại'
                    : 'Current'
                  : vi
                    ? 'Chỉ xem'
                    : 'Read only'}
              </option>
            ))}
          </select>
        )}
        {(stale || historical) && (
          <button
            className="text-brand"
            disabled={busy}
            onClick={() => {
              setReview(current);
              selectVersion();
            }}
          >
            {vi ? 'Mở bản mới nhất' : 'Open latest'}
          </button>
        )}
      </div>
    </>
  );
  const versionAlerts = review && (
    <>
      {version != null &&
        archive.data &&
        !historical &&
        review.snapshot.revision &&
        archive.data.markdown.trim() !== review.markdown.trim() && (
          <span role="alert">
            Nội dung không khớp với bản đã lưu. Hãy tải lại.
          </span>
        )}
      {archive.isError && <span role="alert">{archive.error.message}</span>}
      {version != null && archive.data && !mockup && (
        <span className="text-low">
          {vi ? 'Không có mockup cho bản này' : 'No mockup for this version'}
        </span>
      )}
      {versions.isError && <span>{versions.error.message}</span>}
    </>
  );
  const assessment = review && (
    <>
      {!historical && <PlanActivity review={review} vi={vi} />}
      {planning && !historical ? (
        documentText && (
          <p className="bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
            {previous != null
              ? vi
                ? 'Bản trước · Chỉ xem'
                : 'Previous plan · Read only'
              : vi
                ? 'Tệp cũ chưa xác minh · Chỉ xem'
                : 'Unverified previous file · Read only'}
          </p>
        )
      ) : historical ? (
        <div className="whitespace-pre-wrap text-sm">
          {archive.isError ? archive.error.message : archive.data?.captain_note}
          {archive.data?.decision && (
            <p>
              {archive.data.decision.action} · {archive.data.decision.executor}{' '}
              {archive.data.decision.note}
            </p>
          )}
        </div>
      ) : (
        <>
          {/* Captain Assessment Banner (ADR-116) */}
          {(isCaptainReview || Boolean(review.captain_note)) && (
            <div
              className={cn(
                inline
                  ? 'border-b px-3 py-2 text-sm space-y-1'
                  : 'rounded-lg border px-3 py-2.5 text-xs space-y-1',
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
                  {inline
                    ? vi
                      ? 'Nhắn Crew để cập nhật Plan theo checkout hiện tại.'
                      : 'Message Crew to update the plan against the current checkout.'
                    : vi
                      ? 'Hãy bấm "Lập lại Plan" để Crew đối chiếu nhanh checkout hiện tại và xuất snapshot mới.'
                      : 'Click "Re-plan" so Crew inspects the current checkout and emits a fresh verified snapshot.'}
                </p>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
  const viewer = (
    <>
      <div
        key={version ?? shortRevision}
        className={cn(
          inline
            ? 'min-h-0 flex-1 overflow-auto bg-primary text-sm select-text [overflow-wrap:anywhere]'
            : 'overflow-y-auto rounded-xl border border-border bg-primary p-3.5 text-xs sm:text-sm select-text',
          inline && 'p-4',
          expanded ? 'fixed inset-0 z-50 pt-12' : !inline && 'min-h-32 max-h-72'
        )}
      >
        {expanded && (
          <button
            className="sticky top-0 bg-secondary p-2"
            onClick={() => setExpanded(false)}
          >
            {vi ? 'Thu nhỏ' : 'Exit fullscreen'}
          </button>
        )}
        {documentText ? (
          viewMode === 'rendered' ? (
            <MarkdownPreview
              {...links}
              content={documentText}
              theme={actualTheme}
              onCommentSection={
                !isOwnerDecisionStage
                  ? undefined
                  : (heading) =>
                      appendToNote(
                        vi ? `Mục "${heading}":` : `Section "${heading}":`
                      )
              }
            />
          ) : (
            <pre className="whitespace-pre-wrap break-words font-ibm-plex-mono text-xs text-normal">
              {documentText}
            </pre>
          )
        ) : (
          <p className="text-xs text-low">
            {vi
              ? historical || previous != null || versions.isFetching
                ? 'Đang tải lịch sử…'
                : 'Chưa có bản Plan mới để duyệt.'
              : 'No new plan is available for approval yet.'}
          </p>
        )}
      </div>
    </>
  );
  const agentSettings = (
    <>
      {selector(vi)}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
        <span className="font-semibold text-high">
          {vi
            ? 'Chế độ chạy code sau khi duyệt:'
            : 'Execution mode after approval:'}
        </span>
        {policySelector(vi, busy)}
      </div>
    </>
  );
  const choices = (
    <div className="empty:hidden [&_fieldset]:flex [&_fieldset]:flex-wrap [&_fieldset]:items-center [&_fieldset]:gap-x-2 [&_fieldset_label]:max-w-full [&_fieldset_label]:py-1">
      <PlanChoices decision={decision} vi={vi} disabled={busy} />
    </div>
  );
  const feedback = review && isOwnerDecisionStage && (
    <>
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
      {inline ? (
        <div className="min-h-0 overflow-auto empty:hidden">{choices}</div>
      ) : (
        choices
      )}
      {inline ? (
        note.trim() && (
          <div className="text-xs break-words">
            {vi ? 'Gửi kèm khi duyệt' : 'Included on approval'} · {note}{' '}
            <button
              type="button"
              disabled={busy}
              className="text-brand"
              onClick={() => setNote('')}
            >
              {vi ? 'Bỏ' : 'Remove'}
            </button>
          </div>
        )
      ) : (
        <>
          {' '}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={`plan-owner-note-${issue}`}
              className="text-xs font-semibold text-high"
            >
              {vi
                ? 'Chỉ đạo thực thi hoặc góp ý lập lại Plan (tuỳ chọn · gửi kèm vào lượt Crew)'
                : 'Implementation choice or revision note (optional · passed to Crew)'}
            </label>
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
                  ? 'Nhập điểm cần Crew chỉnh sửa lại trong Plan...'
                  : 'Describe what Crew should revise in the plan...'
                : vi
                  ? 'Ví dụ: Giữ nguyên schema DB và chạy kiểm thử trước khi báo cáo...'
                  : 'Example: Keep existing DB schema and run tests before reporting...'
            }
            className="w-full rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs text-high placeholder:text-low focus:border-brand focus:outline-none"
          />
        </>
      )}
    </>
  );
  const lockControls = (
    <>
      {readOnly && (
        <span className="text-xs text-low">
          {stale
            ? 'Đã có bản mới · Chỉ xem'
            : finishing
              ? 'Đang kết thúc lượt Crew'
              : 'Chỉ xem'}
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
            <span>{vi ? 'Tắt khóa Plan-First' : 'Disable Plan-First'}</span>
          </button>
        ))}
    </>
  );
  const replan = isOwnerDecisionStage && (
    <>
      <button
        type="button"
        disabled={busy || queueBlocked || !note.trim()}
        title={
          !note.trim()
            ? vi
              ? 'Nhập góp ý trước khi yêu cầu sửa'
              : 'Enter feedback to request changes'
            : undefined
        }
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
    </>
  );

  if (inline) {
    const canConfigure = !readOnly && review && review.status !== 'approved';
    const settingsTitle = vi
      ? 'Agent, quyền và Git'
      : 'Agent, permissions and Git';
    const toggleSettings = (
      <button
        type="button"
        aria-expanded={settings}
        aria-label={settingsTitle}
        title={settingsTitle}
        className="rounded-r-md border border-l-0 border-emerald-500/50 bg-emerald-500/10 px-1.5 text-emerald-200 hover:bg-emerald-500/20"
        onClick={() => setSettings(!settings)}
      >
        <CaretDownIcon className="size-3.5" />
      </button>
    );
    return (
      <div className="flex h-full min-w-0 flex-col overflow-hidden bg-primary text-normal">
        <div className="max-h-[45%] shrink-0 overflow-auto text-xs [overflow-wrap:anywhere]">
          {alerts}
          {review && (
            <>
              <div
                className={cn(
                  'flex flex-wrap items-center justify-between gap-2 border-b border-border bg-gradient-to-r to-secondary/40 px-3 py-2',
                  isCaptainReview
                    ? 'from-indigo-500/15'
                    : isOwnerDecisionStage
                      ? 'from-amber-500/15'
                      : 'from-secondary'
                )}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {statusBadge}
                  {versionControls}
                  {mockupButton}
                </div>
                <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1.5">
                  {isOwnerDecisionStage && hasRevision && !waitingForCaptain ? (
                    <div className="flex min-w-0">
                      <button
                        disabled={busy || !canApprove || decision.missing}
                        onClick={() => void decide('approve')}
                        className="flex min-w-0 items-center gap-1 rounded-l-md border border-emerald-500/50 bg-emerald-500/15 px-2.5 py-1.5 font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                      >
                        <CheckIcon className="size-3.5 shrink-0" />
                        {busy
                          ? vi
                            ? 'Đang duyệt…'
                            : 'Approving…'
                          : (vi ? 'Duyệt & Chạy ' : 'Approve & Run ') +
                            (agentLabel ?? 'Crew') +
                            ' (' +
                            (executionPolicy ?? 'DEFAULT') +
                            ')'}
                      </button>
                      {toggleSettings}
                    </div>
                  ) : (
                    canConfigure && (
                      <button
                        onClick={() => setSettings(!settings)}
                        aria-expanded={settings}
                      >
                        {settingsTitle} ▾
                      </button>
                    )
                  )}
                  {readOnly && !historical && !finishing && lockControls}
                </div>
              </div>
              {settings && !historical && (
                <div className="space-y-2 border-b border-border bg-secondary/40 px-3 py-2 [&_select]:min-w-0">
                  <p>
                    {resolvedWorkspaceName} · {shortWs} ·{' '}
                    {review.workspace_branch} · base {baseShaPreview || '—'} ·
                    rev {shortRevision}
                  </p>
                  <p>
                    {checkoutInfo.detail} ·{' '}
                    {vi
                      ? 'Chỉ ghi cục bộ worktree. Không push, deploy hay từ xa.'
                      : 'Local worktree only. No push, deploy or remote.'}
                  </p>
                  {isOwnerDecisionStage && agentSettings}
                  {!readOnly && lockControls}
                </div>
              )}
              {assessment}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 text-low">
                <div
                  className="flex min-w-0 flex-wrap items-center gap-2"
                  title={resolvedTitle}
                >
                  <span
                    className="font-ibm-plex-mono text-normal"
                    title={'rev ' + shortRevision}
                  >
                    plan.md
                  </span>
                  <span className="rounded border border-border px-1.5">
                    {resolvedLabel}
                  </span>
                  {!historical && !planning && (
                    <button
                      aria-expanded={settings}
                      onClick={() => setSettings(!settings)}
                      title={checkoutInfo.detail}
                      className={cn(
                        'rounded-full border px-2 py-0.5 font-semibold',
                        checkoutReady
                          ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-300'
                          : 'border-border text-normal'
                      )}
                    >
                      <GitBranchIcon className="mr-1 inline size-3.5" />
                      {checkoutReady
                        ? vi
                          ? 'Worktree sạch'
                          : 'Clean worktree'
                        : checkoutInfo.title}
                    </button>
                  )}
                  {versionAlerts}
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex rounded border border-border">
                    <button
                      className="rounded px-2 py-0.5 aria-pressed:bg-brand aria-pressed:text-on-brand"
                      aria-pressed={viewMode === 'rendered'}
                      onClick={() => setViewMode('rendered')}
                    >
                      {vi ? 'Xem đẹp' : 'Preview'}
                    </button>
                    <button
                      className="rounded px-2 py-0.5 aria-pressed:bg-brand aria-pressed:text-on-brand"
                      aria-pressed={viewMode === 'raw'}
                      onClick={() => setViewMode('raw')}
                    >
                      Raw
                    </button>
                  </div>
                  <button
                    className="flex items-center gap-1 hover:text-high"
                    disabled={!documentText}
                    onClick={() =>
                      void writeClipboardViaBridge(documentText ?? '')
                    }
                  >
                    <CopyIcon className="size-3.5" />
                    Copy
                  </button>
                  <button
                    className="hover:text-high"
                    disabled={!documentText}
                    aria-label={vi ? 'Tải về' : 'Download'}
                    onClick={downloadPlan}
                  >
                    <DownloadSimpleIcon className="size-4" />
                  </button>
                  <button
                    className="hover:text-high"
                    aria-label={vi ? 'Toàn màn hình' : 'Fullscreen'}
                    onClick={() => setExpanded(true)}
                  >
                    <ArrowsOutSimpleIcon className="size-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
        {review
          ? viewer
          : !latest.isError && (
              <p className="p-3 text-xs">
                {vi ? 'Đang tải kế hoạch…' : 'Loading plan…'}
              </p>
            )}
        {isOwnerDecisionStage && (
          <div className="flex max-h-[35%] shrink-0 flex-col gap-2 overflow-auto border-t border-border px-3 py-2 [&:not(:has(input,button))]:hidden">
            {feedback}
          </div>
        )}
      </div>
    );
  }
  const panel = (
    <div className="flex flex-col min-w-0 max-h-[90vh]">
      {/* Modal Header */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded border border-border bg-secondary px-2 py-0.5 font-ibm-plex-mono text-xs font-semibold text-high">
            {resolvedLabel}
          </span>
          {statusBadge}
          {versionControls}
          {shortRevision && (
            <span className="rounded-full border border-brand/35 bg-brand/10 px-2.5 py-0.5 font-ibm-plex-mono text-xs text-brand">
              rev {shortRevision}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 self-start">
          {mockupButton}
          {onOpenWorkbench && resolvedWorkspaceId && (
            <button
              type="button"
              disabled={busy}
              aria-label={vi ? 'Mở trong workspace ↗' : 'Open Workbench'}
              title={vi ? 'Mở trong workspace ↗' : 'Open Workbench'}
              onClick={() => {
                close();
                onOpenWorkbench(
                  archive.data?.snapshot.workspace ?? resolvedWorkspaceId,
                  issue,
                  version
                );
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-secondary px-2.5 py-1.5 text-xs font-medium text-normal hover:text-high transition-colors"
            >
              <ArrowSquareOutIcon className="size-3.5" />
              <span className="hidden sm:inline">
                {vi ? 'Mở trong workspace ↗' : 'Open Workbench'}
              </span>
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
        {resolvedTitle && (
          <h2 className="col-span-2 break-words text-sm font-semibold leading-snug text-high sm:text-base">
            {resolvedTitle}
          </h2>
        )}
      </div>
      {/* Body */}
      <div className="flex flex-col flex-1 min-h-0 overflow-y-auto px-4 py-2.5 gap-2 [&>*:not(.select-text)]:shrink-0">
        {alerts}
        {review ? (
          <>
            {versionAlerts}
            {!historical && !planning && (
              <div className="grid gap-2 text-xs [grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr))] [overflow-wrap:anywhere]">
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
                    <span>{vi ? 'Nhánh & Base Commit' : 'Branch & Base'}</span>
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
            )}
            {assessment} {/* Plan Content Viewer Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-xs font-semibold text-high">
                <button
                  onClick={() =>
                    void writeClipboardViaBridge(documentText ?? '')
                  }
                >
                  Copy
                </button>{' '}
                ·{' '}
                <button onClick={downloadPlan}>
                  {vi ? 'Tải về' : 'Download'}
                </button>{' '}
                ·{' '}
                <button onClick={() => setExpanded(!expanded)}>
                  {vi ? 'Toàn màn hình' : 'Fullscreen'}
                </button>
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
                  {vi ? 'Kế hoạch' : 'Plan'}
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
            {viewer} {/* Owner decision / revision note */}
            {isOwnerDecisionStage && (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2 [&_select]:min-w-0 [&>div]:min-w-0">
                  {agentSettings}
                </div>
                {feedback}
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
        <div className="flex flex-wrap items-center gap-2">{lockControls} </div>

        <div className="flex flex-wrap items-center gap-2">
          {isOwnerDecisionStage && (
            <>
              {replan}
              {hasRevision && !waitingForCaptain && (
                <button
                  type="button"
                  disabled={busy || !canApprove || decision.missing}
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
  );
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
              ? 'Nhắn Crew bên dưới để sửa kế hoạch, hoặc mở kế hoạch để chọn phương án và duyệt.'
              : 'Message Crew below to revise the plan, or open it to choose options and approve.'}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onWorkspaceReview ?? (() => openModal('approve'))}
              className="rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-on-brand hover:bg-brand-hover transition-colors"
            >
              {vi ? 'Xem & Duyệt Plan' : 'Review & Approve'}
            </button>
            {!onWorkspaceReview && (
              <button
                type="button"
                onClick={() => openModal('replan')}
                className="rounded-md border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-normal hover:text-high transition-colors"
              >
                {vi ? 'Yêu cầu sửa lại Plan' : 'Request revision'}
              </button>
            )}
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
            if (preview) {
              e.preventDefault();
              returnToPlan();
            } else if (busy) e.preventDefault();
          }}
          className={cn(
            // The Board's space-y-base overrides normal dialog margins.
            '!m-auto border border-border bg-panel p-0 text-normal shadow-2xl backdrop:bg-black/60',
            preview
              ? 'fixed inset-x-0 bottom-0 top-10 h-[calc(100dvh-2.5rem)] max-h-none w-full max-w-none'
              : 'w-[min(860px,94vw)] rounded-xl'
          )}
        >
          <div hidden={!!preview}>{panel}</div>
          {preview && (
            <PlanMockup
              snapshot={preview}
              onBack={returnToPlan}
              onClose={returnToPlan}
            />
          )}
        </dialog>
      )}
    </>
  );
}
