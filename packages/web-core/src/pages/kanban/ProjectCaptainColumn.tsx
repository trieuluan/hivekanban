import {
  requiresReviewAttention,
  usePlanRuns,
} from '@/shared/hooks/usePlanRuns';
import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  CaretDownIcon,
  CaretUpIcon,
  ChartBarIcon,
  DotsSixVerticalIcon,
  FolderOpenIcon,
  GitBranchIcon,
  LighthouseIcon,
  PushPinIcon,
  TagIcon,
} from '@phosphor-icons/react';
import {
  formatCompactTokens,
  formatRelativeRelease,
  getBudgetAlertTier,
  getBudgetPercent,
  type BudgetAlertTier,
} from '@vibe/ui/lib/tokenBudgetFormat';
import { BorderBeam } from '@vibe/ui/components/BorderBeam';
import { LighthouseBeam } from '@vibe/ui/components/LighthouseBeam';
import { BaseCodingAgent } from 'shared/types';
import { cn } from '@/shared/lib/utils';
import { projectsApi, repoApi, workspacesApi } from '@/shared/lib/api';
import { isDirectRepo } from '@/shared/lib/directFolder';
import {
  SpawnOrchestratorDialog,
  orchestratorStatusKey,
} from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
import { ProjectReposDialog } from '@/shared/dialogs/ProjectReposDialog';
import { ProjectTokenUsageDialog } from '@/shared/dialogs/ProjectTokenUsageDialog';
import { ReleaseTagDialog } from '@/shared/dialogs/ReleaseTagDialog';
import { WorkspaceSessionPanel } from './ProjectRightSidebarContainer';
import { useProjectContext } from '@/shared/hooks/useProjectContext';
import { useProjectTokenUsage } from '@/shared/hooks/useProjectTokenUsage';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';

export type CaptainMode = 'dock' | 'slideup' | 'pinned';

const STORAGE_PREFIX = 'hivekanban.captainColumn.';

export function loadCaptainMode(projectId: string): CaptainMode {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${projectId}.mode`);
    if (raw === 'dock' || raw === 'slideup' || raw === 'pinned') return raw;
    // Migrate legacy open/closed preference if present
    const legacy = localStorage.getItem(STORAGE_PREFIX + projectId);
    if (legacy === 'closed') return 'dock';
    if (legacy === 'open') return 'pinned';
    return 'dock';
  } catch {
    return 'dock';
  }
}

export function saveCaptainMode(projectId: string, mode: CaptainMode) {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${projectId}.mode`, mode);
  } catch {
    // not persisted; fine
  }
}

function loadDockX(projectId: string): number {
  try {
    const raw = Number(localStorage.getItem(`${STORAGE_PREFIX}${projectId}.x`));
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : 0;
  } catch {
    return 0;
  }
}

function saveDockX(projectId: string, x: number) {
  try {
    localStorage.setItem(
      `${STORAGE_PREFIX}${projectId}.x`,
      String(Math.round(x))
    );
  } catch {
    // not persisted; fine
  }
}

const MIN_WIDTH = 320;
const MAX_WIDTH = 800;
const DEFAULT_WIDTH = 420;
const KEY_STEP = 24;

const clampWidth = (width: number) =>
  Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));

function loadWidth(projectId: string): number {
  try {
    const raw = Number(localStorage.getItem(`${STORAGE_PREFIX}${projectId}.w`));
    return raw ? clampWidth(raw) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function saveWidth(projectId: string, width: number) {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${projectId}.w`, String(width));
  } catch {
    // not persisted; fine
  }
}

const AGENT_LABEL: Partial<Record<BaseCodingAgent, string>> = {
  [BaseCodingAgent.CLAUDE_CODE]: 'Claude Code',
  [BaseCodingAgent.CLAUDE_CODE_HEADED]: 'Claude Code (terminal)',
  [BaseCodingAgent.CODEX]: 'Codex',
};

/**
 * What waits on the owner, pinned above the captain chat: cards in review
 * (one click opens them) and a captain blocked on an approval.
 */
function NeedsYouStrip({
  inReview,
  projectId,
  captainWorkspaceId,
}: {
  projectId: string;
  inReview: ReturnType<typeof useProjectContext>['issues'];
  captainWorkspaceId: string | null | undefined;
}) {
  const { t } = useTranslation('tasks');
  const appNavigation = useAppNavigation();
  const { activeWorkspaces } = useWorkspaceContext();
  const captainBlocked = activeWorkspaces.some(
    (ws) => ws.id === captainWorkspaceId && ws.hasPendingApproval
  );

  if (inReview.length === 0 && !captainBlocked) return null;
  return (
    <BorderBeam
      active={captainBlocked || inReview.length > 0}
      tone="warning"
      className="mx-2 my-1.5"
      innerClassName="bg-secondary"
    >
      <section
        aria-label={t('captain.needsYou')}
        className="flex flex-col gap-1 bg-warning/5 px-base py-half animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none"
      >
        <p className="text-xs font-medium text-warning">
          {t('captain.needsYou')}
        </p>
        {captainBlocked && (
          <p className="text-xs text-normal">{t('captain.waitingApproval')}</p>
        )}
        {inReview.slice(0, 3).map((issue) => (
          <button
            key={issue.id}
            type="button"
            onClick={() => appNavigation.goToProjectIssue(projectId, issue.id)}
            className="group flex min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 -mx-1 text-left text-xs text-normal hover:bg-secondary"
          >
            <span className="shrink-0 font-ibm-plex-mono text-low">
              {issue.simple_id}
            </span>
            <span className="truncate">{issue.title}</span>
            <span className="ml-auto shrink-0 text-low group-hover:text-normal">
              {t('captain.review')} →
            </span>
          </button>
        ))}
        {inReview.length > 3 && (
          <p className="text-xs text-low">
            {t('captain.moreInReview', { count: inReview.length - 3 })}
          </p>
        )}
      </section>
    </BorderBeam>
  );
}

/**
 * ADR-032: the project's captain beside its board. Chat with the captain
 * here; it plans cards, dispatches them and moves them along the board.
 */
export function ProjectCaptainColumn({
  projectId,
  projectName,
  mode,
  onModeChange,
}: {
  projectId: string;
  projectName: string;
  mode: CaptainMode;
  onModeChange: (next: CaptainMode) => void;
}) {
  const { t, i18n } = useTranslation('tasks');
  const locale = i18n?.language || 'vi';
  const { issues, statuses } = useProjectContext();
  const { activeWorkspaces } = useWorkspaceContext();
  const { data: tokenUsage } = useProjectTokenUsage(projectId);

  const [width, setWidth] = useState(() => loadWidth(projectId));
  const [dockX, setDockX] = useState(() => loadDockX(projectId));
  const dockRef = useRef<HTMLDivElement | null>(null);
  const dockDrag = useRef<{
    startClientX: number;
    startDockX: number;
    maxDockX: number;
    latest: number;
    moved: boolean;
  } | null>(null);

  const drag = useRef<{
    startX: number;
    startWidth: number;
    latest: number;
  } | null>(null);
  const commitWidth = (next: number) => {
    const clamped = clampWidth(next);
    setWidth(clamped);
    saveWidth(projectId, clamped);
  };
  const onResizeStart = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      startX: event.clientX,
      startWidth: width,
      latest: width,
    };
  };
  const onResizeMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current.latest = clampWidth(
      drag.current.startWidth + event.clientX - drag.current.startX
    );
    setWidth(drag.current.latest);
  };
  const onResizeEnd = () => {
    if (!drag.current) return;
    saveWidth(projectId, drag.current.latest);
    drag.current = null;
  };
  const onResizeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') commitWidth(width - KEY_STEP);
    else if (event.key === 'ArrowRight') commitWidth(width + KEY_STEP);
    else if (event.key === 'Home') commitWidth(DEFAULT_WIDTH);
    else return;
    event.preventDefault();
  };

  const { data: status } = useQuery({
    queryKey: orchestratorStatusKey(projectId),
    queryFn: () => workspacesApi.orchestratorStatus(projectId),
    // Same query as the sidebar's captain row; starting or stopping the
    // captain invalidates it, so a slow poll is enough.
    refetchInterval: 10_000,
  });
  const { data: repos } = useQuery({
    queryKey: ['projects', projectId, 'repos'],
    queryFn: () => projectsApi.listRepos(projectId),
    refetchInterval: mode !== 'dock' ? 15000 : false,
  });

  const openDialog = () =>
    void SpawnOrchestratorDialog.show({ projectId, projectName });
  const openTokenUsage = () =>
    void ProjectTokenUsageDialog.show({ projectId, projectName });

  const captainBudget = useMemo(() => {
    if (!tokenUsage) return null;
    const used = tokenUsage.captain.used_tokens;
    const limit = tokenUsage.limits.captain_tokens;
    const tier: BudgetAlertTier = getBudgetAlertTier(used, limit);
    const pct = getBudgetPercent(used, limit);
    const remaining = limit > 0 ? Math.max(0, limit - used) : null;
    const releaseIn = formatRelativeRelease(
      tokenUsage.captain.next_release_at,
      locale
    );
    const unblockIn = formatRelativeRelease(
      tokenUsage.captain.unblocks_at,
      locale
    );
    return {
      used,
      limit,
      tier,
      pct,
      remaining,
      nextReleaseTokens: tokenUsage.captain.next_release_tokens,
      releaseIn,
      unblockIn,
    };
  }, [tokenUsage, locale]);

  const { data: reviews } = usePlanRuns(projectId, issues.length > 0);
  const attentionIssues = useMemo(() => {
    const visible = new Set(
      statuses.filter((s) => !s.hidden && !s.is_terminal).map((s) => s.id)
    );
    const inReview = new Set(
      statuses
        .filter((s) => /review|duyệt|nghiệm thu/i.test(s.name))
        .map((s) => s.id)
    );
    const urgent = (id: string) =>
      requiresReviewAttention(reviews?.[id]?.continuation);
    return issues
      .filter(
        (i) =>
          visible.has(i.status_id) &&
          (inReview.has(i.status_id) || urgent(i.id))
      )
      .sort(
        (a, b) =>
          Number(urgent(b.id)) - Number(urgent(a.id)) ||
          a.sort_order - b.sort_order
      );
  }, [issues, statuses, reviews]);

  const captainWorkspace = activeWorkspaces.find(
    (ws) => ws.id === status?.workspace_id
  );
  const captainBlocked = Boolean(captainWorkspace?.hasPendingApproval);
  const captainSleepingAt =
    captainWorkspace && !captainWorkspace.isRunning
      ? captainWorkspace.pendingWakeupAt
      : undefined;
  const needsAttentionCount = attentionIssues.length + (captainBlocked ? 1 : 0);

  const onDockDragStart = (event: PointerEvent<HTMLElement>) => {
    if (
      (event.target as HTMLElement).closest(
        'button, a, input, select, textarea'
      )
    ) {
      return;
    }
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.userSelect = 'none';
    const parentWidth = dockRef.current?.parentElement?.clientWidth ?? 900;
    const selfWidth = dockRef.current?.offsetWidth ?? 360;
    const maxDockX = Math.max(0, parentWidth - selfWidth);
    const currentX = Math.min(dockX, maxDockX);
    dockDrag.current = {
      startClientX: event.clientX,
      startDockX: currentX,
      maxDockX,
      latest: currentX,
      moved: false,
    };
  };

  const onDockDragMove = (event: PointerEvent<HTMLElement>) => {
    if (!dockDrag.current) return;
    const delta = event.clientX - dockDrag.current.startClientX;
    if (Math.abs(delta) > 3) dockDrag.current.moved = true;
    const next = Math.min(
      dockDrag.current.maxDockX,
      Math.max(0, Math.round(dockDrag.current.startDockX + delta))
    );
    dockDrag.current.latest = next;
    if (dockRef.current) {
      const offset = next - dockDrag.current.startDockX;
      dockRef.current.style.transform = `translate3d(${offset}px, 0, 0)`;
    }
  };

  const onDockDragEnd = () => {
    if (!dockDrag.current) return;
    document.body.style.userSelect = '';
    if (dockRef.current) {
      dockRef.current.style.transform = '';
    }
    let finalX = dockDrag.current.latest;
    if (finalX <= 8) finalX = 0;
    else if (dockDrag.current.maxDockX - finalX <= 8) {
      finalX = dockDrag.current.maxDockX;
    }
    setDockX(finalX);
    saveDockX(projectId, finalX);
    dockDrag.current = null;
  };

  const agent = status?.executor ? AGENT_LABEL[status.executor] : undefined;
  const hasRepo = (repos?.length ?? 0) > 0;
  const projectRepoIds = useMemo(() => repos?.map((r) => r.id) ?? [], [repos]);
  const [selectedGitRepoId, setSelectedGitRepoId] = useState<string | null>(
    null
  );
  const gitRepos = useMemo(
    () => (repos ?? []).filter((r) => !isDirectRepo(r)),
    [repos]
  );
  const activeGitRepo = useMemo(() => {
    if (gitRepos.length === 0) return null;
    return gitRepos.find((r) => r.id === selectedGitRepoId) ?? gitRepos[0];
  }, [gitRepos, selectedGitRepoId]);

  const { data: releasePreflight } = useQuery({
    queryKey: ['repo-release-preflight', activeGitRepo?.id ?? null, projectId],
    queryFn: () => repoApi.getReleasePreflight(activeGitRepo!.id, projectId),
    enabled: Boolean(activeGitRepo?.id) && mode !== 'dock',
    staleTime: 10_000,
    refetchInterval: 20_000,
  });

  if (mode === 'dock') {
    return (
      <div
        ref={dockRef}
        style={{ left: dockX }}
        className={cn(
          'absolute bottom-0 z-20 flex w-[min(360px,100%)] items-center gap-2 rounded-t-xl border border-b-0 bg-secondary/95 px-2.5 py-2 shadow-[0_-6px_24px_rgba(0,0,0,0.55)] backdrop-blur-md transition-colors will-change-transform',
          needsAttentionCount > 0
            ? 'border-brand/60'
            : status?.active
              ? 'border-success/45'
              : 'border-border'
        )}
      >
        <div
          role="slider"
          aria-label="Kéo vị trí thanh Thuyền trưởng"
          aria-valuenow={dockX}
          tabIndex={0}
          onPointerDown={onDockDragStart}
          onPointerMove={onDockDragMove}
          onPointerUp={onDockDragEnd}
          onPointerCancel={onDockDragEnd}
          title="Kéo ngang để đổi vị trí"
          className="flex cursor-grab items-center self-stretch px-0.5 text-low/70 hover:text-high active:cursor-grabbing touch-none"
        >
          <DotsSixVerticalIcon className="size-3.5" weight="bold" />
        </div>
        <button
          type="button"
          onClick={() => onModeChange('slideup')}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <LighthouseBeam
            active={Boolean(status?.active)}
            className="h-7 w-7 shrink-0 rounded-lg bg-brand/15 text-brand ring-1 ring-brand/25"
          >
            <LighthouseIcon className="size-4" weight="duotone" />
          </LighthouseBeam>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-high">
                {t('captain.title')}
              </span>
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  needsAttentionCount > 0
                    ? 'bg-warning'
                    : status?.active
                      ? 'bg-success'
                      : 'bg-low/50'
                )}
                aria-hidden
              />
              {needsAttentionCount > 0 && (
                <span className="rounded-full bg-brand px-1.5 text-[10px] font-bold leading-4 text-on-brand">
                  {needsAttentionCount}
                </span>
              )}
            </div>
            <p className="truncate text-[11px] text-low">
              {captainBlocked
                ? t('captain.waitingApproval')
                : status?.active
                  ? agent
                    ? t('captain.runningOn', { agent })
                    : t('captain.running')
                  : status?.workspace_id
                    ? t('captain.stopped')
                    : t('captain.none')}
            </p>
          </div>
        </button>
        {captainBudget &&
          (captainBudget.limit > 0 || captainBudget.used > 0) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openTokenUsage();
              }}
              title={t('captain.tokenBudget.openDashboard')}
              className={cn(
                'shrink-0 rounded-md border px-1.5 py-0.5 font-ibm-plex-mono text-[11px] tabular-nums transition-colors cursor-pointer',
                captainBudget.tier === 'exhausted100' ||
                  captainBudget.tier === 'critical95'
                  ? 'border-error/45 bg-error/10 text-error hover:bg-error/20'
                  : captainBudget.tier === 'warning80'
                    ? 'border-amber-500/45 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                    : 'border-border bg-primary/60 text-normal hover:border-brand/50 hover:text-high'
              )}
            >
              {captainBudget.limit > 0
                ? `${formatCompactTokens(captainBudget.used, locale)}/${formatCompactTokens(captainBudget.limit, locale)}`
                : t('captain.tokenBudget.dockShort', {
                    value: formatCompactTokens(captainBudget.used, locale),
                  })}
            </button>
          )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openDialog();
          }}
          className={cn(
            'shrink-0 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
            status?.active
              ? 'border-border text-normal hover:border-brand hover:bg-primary'
              : 'border-brand/50 bg-brand/10 text-brand hover:bg-brand/20'
          )}
        >
          {status?.active ? t('captain.manage') : t('captain.start')}
        </button>
        <button
          type="button"
          onClick={() => onModeChange('slideup')}
          className="shrink-0 rounded-md border border-border bg-primary/60 p-1 text-low transition-colors hover:bg-primary hover:text-high"
          aria-label={t('captain.show')}
          title={t('captain.show')}
        >
          <CaretUpIcon className="size-3.5" weight="bold" />
        </button>
      </div>
    );
  }

  const isPinned = mode === 'pinned';

  return (
    <aside
      ref={isPinned ? undefined : dockRef}
      className={cn(
        'ship-chat flex flex-col bg-secondary',
        isPinned
          ? 'relative h-full max-w-[60%] shrink-0 border-r border-border'
          : 'absolute inset-y-0 z-20 max-w-[min(60%,100%)] overflow-hidden border-x border-border shadow-[0_0_40px_rgba(0,0,0,0.72)] will-change-transform animate-in slide-in-from-bottom-4 fade-in-0 duration-150 motion-reduce:animate-none'
      )}
      style={isPinned ? { width } : { left: dockX, width }}
      aria-label={t('captain.title')}
    >
      <header
        onPointerDown={!isPinned ? onDockDragStart : undefined}
        onPointerMove={!isPinned ? onDockDragMove : undefined}
        onPointerUp={!isPinned ? onDockDragEnd : undefined}
        onPointerCancel={!isPinned ? onDockDragEnd : undefined}
        className={cn(
          'flex items-center gap-2 border-b border-border px-3 py-2',
          !isPinned && 'cursor-grab active:cursor-grabbing touch-none'
        )}
      >
        {!isPinned && (
          <div
            role="slider"
            aria-label="Kéo vị trí khung Thuyền trưởng"
            aria-valuenow={dockX}
            tabIndex={0}
            title="Kéo ngang để đổi vị trí"
            className="flex items-center self-stretch px-0.5 text-low/70"
          >
            <DotsSixVerticalIcon className="size-3.5" weight="bold" />
          </div>
        )}
        <LighthouseBeam
          active={Boolean(status?.active)}
          className="h-8 w-8 shrink-0 rounded-lg bg-brand/15 text-brand ring-1 ring-brand/25"
        >
          <LighthouseIcon className="size-icon-base" weight="duotone" />
        </LighthouseBeam>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-high">
            {t('captain.title')}
          </p>
          <p className="flex items-center gap-1.5 text-xs text-low">
            <span
              className={cn(
                'size-1.5 rounded-full',
                status?.active ? 'bg-success' : 'bg-low/50'
              )}
              aria-hidden
            />
            {status?.active
              ? agent
                ? t('captain.runningOn', { agent })
                : t('captain.running')
              : status?.workspace_id
                ? t('captain.stopped')
                : t('captain.none')}
            {captainSleepingAt &&
              !Number.isNaN(new Date(captainSleepingAt).getTime()) && (
                <span
                  title={
                    captainWorkspace?.pendingWakeupReason ??
                    t('captain.sleepingUntil', {
                      time: new Date(captainSleepingAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      }),
                    })
                  }
                  className="inline-flex items-center gap-0.5 rounded border border-brand/35 bg-brand/10 px-1.5 py-0.5 font-ibm-plex-mono text-[11px] font-medium tabular-nums text-brand"
                >
                  ⏱{' '}
                  {new Date(captainSleepingAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}
          </p>
        </div>
        <button
          type="button"
          onClick={openDialog}
          className={cn(
            'min-h-7 rounded-md border px-2.5 text-xs font-medium transition-colors',
            status?.active
              ? 'border-border text-normal hover:border-brand hover:bg-primary'
              : 'border-brand/50 bg-brand/10 text-brand hover:bg-brand/20'
          )}
        >
          {status?.active ? t('captain.manage') : t('captain.start')}
        </button>
        <button
          type="button"
          onClick={() => onModeChange(isPinned ? 'slideup' : 'pinned')}
          className={cn(
            'rounded-md border p-1.5 transition-colors',
            isPinned
              ? 'border-brand/50 bg-brand/15 text-brand hover:bg-brand/25'
              : 'border-border text-low hover:bg-primary hover:text-high'
          )}
          aria-label={
            isPinned ? 'Bỏ ghim (chuyển về dạng nổi)' : 'Ghim thành cột cố định'
          }
          title={
            isPinned ? 'Bỏ ghim (chuyển về dạng nổi)' : 'Ghim thành cột cố định'
          }
        >
          <PushPinIcon
            className="size-icon-sm"
            weight={isPinned ? 'fill' : 'regular'}
          />
        </button>
        <button
          type="button"
          onClick={() => onModeChange('dock')}
          className="rounded-md border border-border p-1.5 text-low transition-colors hover:bg-primary hover:text-high"
          aria-label={t('captain.hide')}
          title={t('captain.hide')}
        >
          <CaretDownIcon className="size-icon-sm" weight="bold" />
        </button>
      </header>

      {captainBudget && (
        <div className="border-b border-border bg-primary/40 px-3 py-2 space-y-1.5">
          {captainBudget.limit > 0 && captainBudget.pct !== null ? (
            <>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-low">
                  {t('captain.tokenBudget.label')}
                </span>
                <div className="flex items-center gap-1.5 font-ibm-plex-mono tabular-nums">
                  <span className="font-semibold text-high">
                    {formatCompactTokens(captainBudget.used, locale)} /{' '}
                    {formatCompactTokens(captainBudget.limit, locale)}
                  </span>
                  <span
                    className={cn(
                      'rounded border px-1.5 py-0.5 text-[11px] font-semibold',
                      captainBudget.tier === 'exhausted100' ||
                        captainBudget.tier === 'critical95'
                        ? 'border-error/45 bg-error/10 text-error'
                        : captainBudget.tier === 'warning80'
                          ? 'border-amber-500/45 bg-amber-500/10 text-amber-300'
                          : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                    )}
                  >
                    {captainBudget.pct}%
                  </span>
                </div>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    captainBudget.tier === 'exhausted100' ||
                      captainBudget.tier === 'critical95'
                      ? 'bg-error'
                      : captainBudget.tier === 'warning80'
                        ? 'bg-amber-400'
                        : 'bg-brand'
                  )}
                  style={{ width: `${Math.min(100, captainBudget.pct)}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate font-ibm-plex-mono tabular-nums text-low">
                  {captainBudget.tier === 'exhausted100'
                    ? captainBudget.unblockIn
                      ? `${t('captain.tokenBudget.exhausted')} · ${t('captain.tokenBudget.unblockIn', { time: captainBudget.unblockIn })}`
                      : t('captain.tokenBudget.exhausted')
                    : [
                        captainBudget.remaining !== null
                          ? t('captain.tokenBudget.remaining', {
                              value: formatCompactTokens(
                                captainBudget.remaining,
                                locale
                              ),
                            })
                          : null,
                        captainBudget.releaseIn &&
                        captainBudget.nextReleaseTokens > 0
                          ? t('captain.tokenBudget.releaseIn', {
                              tokens: formatCompactTokens(
                                captainBudget.nextReleaseTokens,
                                locale
                              ),
                              time: captainBudget.releaseIn,
                            })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                </span>
                <button
                  type="button"
                  onClick={openTokenUsage}
                  className="inline-flex shrink-0 items-center gap-1 font-medium text-brand hover:underline cursor-pointer"
                >
                  <ChartBarIcon className="size-3" />
                  <span>{t('captain.tokenBudget.details')} →</span>
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-medium text-low">
                  {t('captain.tokenBudget.label')}
                </span>
                <span className="font-ibm-plex-mono font-semibold tabular-nums text-high">
                  {formatCompactTokens(captainBudget.used, locale)}
                </span>
                <span className="shrink-0 whitespace-nowrap rounded border border-border bg-secondary px-1.5 py-0.5 text-[11px] text-low">
                  {t('captain.tokenBudget.unlimited')}
                </span>
              </div>
              <button
                type="button"
                onClick={openTokenUsage}
                className="inline-flex shrink-0 items-center gap-1 font-medium text-brand hover:underline cursor-pointer"
              >
                <ChartBarIcon className="size-3" />
                <span>{t('captain.tokenBudget.details')} →</span>
              </button>
            </div>
          )}
        </div>
      )}

      <NeedsYouStrip
        inReview={attentionIssues}
        projectId={projectId}
        captainWorkspaceId={status?.workspace_id}
      />

      {repos && !hasRepo && (
        <div className="flex items-center gap-2 border-b border-border bg-warning/10 px-base py-half text-xs text-normal">
          <GitBranchIcon className="size-icon-sm shrink-0" />
          <span className="flex-1">{t('captain.noRepo')}</span>
          <button
            type="button"
            onClick={() =>
              void ProjectReposDialog.show({ projectId, projectName })
            }
            className="rounded-sm border border-border px-2 py-0.5 hover:bg-primary"
          >
            {t('captain.linkRepo')}
          </button>
        </div>
      )}

      {repos && repos.length > 0 && isDirectRepo(repos[0]) && (
        <div className="flex items-center gap-2 border-b border-border bg-sky-500/10 px-base py-half text-xs text-sky-200">
          <FolderOpenIcon
            className="size-icon-sm shrink-0 text-sky-400"
            weight="bold"
          />
          <span className="flex-1 truncate">
            Folder trực tiếp:{' '}
            <strong>{repos[0].display_name || repos[0].name}</strong> · Chạy
            tuần tự 1 Card/lần
          </span>
          <button
            type="button"
            onClick={() =>
              void ProjectReposDialog.show({ projectId, projectName })
            }
            className="shrink-0 rounded-sm border border-sky-400/35 px-2 py-0.5 text-[11px] text-sky-200 hover:bg-sky-500/20"
          >
            Đổi
          </button>
        </div>
      )}

      {activeGitRepo &&
        !(repos && repos[0] && isDirectRepo(repos[0])) &&
        releasePreflight?.has_remote &&
        releasePreflight.ready_release_tag && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-brand/[0.06] px-base py-half text-xs text-normal">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <GitBranchIcon
                className="size-icon-xs shrink-0 text-low"
                weight="bold"
              />
              {gitRepos.length > 1 ? (
                <select
                  value={activeGitRepo.id}
                  onChange={(e) => setSelectedGitRepoId(e.target.value)}
                  aria-label="Chọn repository để phát hành"
                  className="max-w-[140px] truncate rounded border border-border bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-high focus:outline-none"
                >
                  {gitRepos.map((repo) => (
                    <option key={repo.id} value={repo.id}>
                      {repo.display_name || repo.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="max-w-[140px] truncate font-medium text-high">
                  {activeGitRepo.display_name || activeGitRepo.name}
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">
                <TagIcon className="size-3" />
                {releasePreflight.latest_tag
                  ? `${releasePreflight.latest_tag} → ${releasePreflight.ready_release_tag}`
                  : releasePreflight.ready_release_tag}
              </span>
              {releasePreflight.commits_ahead > 0 && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
                  ↑{releasePreflight.commits_ahead} chưa push
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() =>
                void ReleaseTagDialog.show({
                  repoId: activeGitRepo.id,
                  repoName: activeGitRepo.display_name || activeGitRepo.name,
                  projectId,
                })
              }
              className="inline-flex shrink-0 items-center gap-1 rounded border border-brand/40 bg-brand/15 px-2 py-0.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/25"
            >
              <TagIcon className="size-3" weight="bold" />
              {`Release ${releasePreflight.ready_release_tag}…`}
            </button>
          </div>
        )}

      <div className="flex min-h-0 flex-1 flex-col">
        {status?.workspace_id ? (
          <WorkspaceSessionPanel
            workspaceId={status.workspace_id}
            fallbackRepoIds={projectRepoIds}
            onClose={() => onModeChange('dock')}
            hideHeader
          />
        ) : (
          <div className="flex flex-1 flex-col items-start justify-center gap-3 px-double text-sm text-low">
            <p className="text-base font-medium text-high">
              {t('captain.emptyTitle')}
            </p>
            <p>{t('captain.emptyBody')}</p>
            <button
              type="button"
              onClick={openDialog}
              className="rounded-sm bg-brand px-3 py-1 text-sm font-medium text-on-brand hover:bg-brand/90"
            >
              {t('captain.start')}
            </button>
          </div>
        )}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('captain.resize')}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={onResizeStart}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        onPointerCancel={onResizeEnd}
        onKeyDown={onResizeKey}
        onDoubleClick={() => commitWidth(DEFAULT_WIDTH)}
        className="absolute inset-y-0 right-0 w-1 cursor-col-resize touch-none hover:bg-brand/50 focus-visible:bg-brand/50 active:bg-brand/50"
      />
    </aside>
  );
}
