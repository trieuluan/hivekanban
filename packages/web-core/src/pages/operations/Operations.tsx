import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  BrainIcon,
  ChartBarIcon,
  GaugeIcon,
  HardDrivesIcon,
  MagnifyingGlassIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useInvalidationSocket } from '@/shared/hooks/useInvalidationSocket';
import { attentionGroups, type PlanRun } from '@/shared/hooks/usePlanRuns';
import {
  useOperationsNavigation,
  useSnapshot,
  type Board,
  type Card,
  type Screen,
} from '@/shared/hooks/useOperations';
import { cn } from '@/shared/lib/utils';
import { size } from './resourceDisplay';
import {
  action,
  AlertBanner,
  Badge,
  type BadgeTone,
  Detail,
  Empty,
  line,
  Loading,
  mono,
  Panel,
  primary,
  stack,
  statusBadgeTone,
  Tabs,
} from './Elements';
import {
  ResourceDetail,
  ResourceSummary,
  type Inventory,
} from './CrewResources';
import { McpResources } from './McpResources';
import { useTranslation } from 'react-i18next';
import { Models } from './Models';
import { IssueActivity } from './IssueActivity';
import { MemoryHealth, Playbooks } from './Knowledge';

const screenMeta: Record<string, { title: string; subtitle: string }> = {
  mission: {
    title: 'Điều hành tập trung (Mission Control)',
    subtitle:
      'Ưu tiên các quyết định cần bạn phê duyệt, thẻ chờ nghiệm thu và tiến độ Crew trên toàn bộ dự án.',
  },
  resources: {
    title: 'Tài nguyên & Cache (Resource Manager)',
    subtitle:
      'Kiểm tra dung lượng worktree và dọn cache build trung gian an toàn — giữ nguyên mã nguồn, nhánh Git và đăng nhập.',
  },
  models: {
    title: 'Model & Chi phí 24h',
    subtitle:
      'Theo dõi token, giá quy đổi và khoản phí do nhà cung cấp xác nhận cho Captain và Crew.',
  },
  memory: {
    title: 'Bộ nhớ ngữ cảnh (Memory Health)',
    subtitle:
      'Kiểm tra ngân sách token luôn nạp, phạm vi kế thừa và các ghi chú có nguy cơ bị cắt bớt.',
  },
  playbooks: {
    title: 'Quy trình mẫu dự án (Project Playbooks)',
    subtitle:
      'Cấu hình thứ tự và nội dung các bước pipeline mặc định khi giao thẻ mới trong dự án.',
  },
  progress: {
    title: 'Tiến độ tiêu chí thẻ',
    subtitle:
      'Theo dõi mức độ hoàn thành từng tiêu chí nghiệm thu của lượt thực thi và nhận xét từ Captain.',
  },
  timeline: {
    title: 'Dòng thời gian thực thi',
    subtitle:
      'Xem lại toàn bộ lịch sử lượt chạy của Crew và Captain gắn với thẻ đang theo dõi.',
  },
};

const hubTabs: {
  id: Screen;
  label: string;
  Icon: typeof GaugeIcon;
}[] = [
  { id: 'mission', label: 'Điều hành', Icon: GaugeIcon },
  { id: 'resources', label: 'Tài nguyên & Cache', Icon: HardDrivesIcon },
  { id: 'models', label: 'Model & Chi phí 24h', Icon: ChartBarIcon },
  { id: 'memory', label: 'Bộ nhớ ngữ cảnh', Icon: BrainIcon },
];

const subScreens = new Set(['playbooks', 'timeline', 'progress']);

export function Operations({
  screen,
  id,
  run,
}: {
  screen: string;
  id?: string;
  run?: string;
}) {
  const { t } = useTranslation('common');
  const client = useQueryClient();
  const go = useOperationsNavigation();
  const refresh = () => {
    void client.invalidateQueries(
      { queryKey: ['operations'] },
      { cancelRefetch: false }
    );
    if (screen === 'memory')
      void client.invalidateQueries(
        { queryKey: ['memories'] },
        { cancelRefetch: false }
      );
  };
  useInvalidationSocket('/api/operations/stream/ws', refresh, true);

  const meta = screenMeta[screen] ?? {
    title: 'HiveDeck Operations',
    subtitle: 'Trung tâm theo dõi vận hành dự án và tài nguyên máy.',
  };
  const isSubScreen = subScreens.has(screen);

  return (
    <div className="@container h-full overflow-auto bg-primary text-sm text-normal">
      <div className="mx-auto flex max-w-[1560px] flex-col gap-5 p-4 @2xl:p-6">
        <header className="space-y-3 border-b border-border pb-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-high">
              {meta.title}
            </h1>
            <p className="text-xs text-low">{meta.subtitle}</p>
          </div>

          <nav
            aria-label="Điều hướng Operations Hub"
            className="flex flex-wrap items-center gap-1.5"
          >
            {hubTabs.map(({ id: tabId, label, Icon }) => {
              const active = screen === tabId;
              return (
                <button
                  key={tabId}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => go(tabId)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors',
                    active
                      ? 'border-brand/45 bg-brand/[0.12] text-high shadow-sm'
                      : 'border-transparent bg-secondary/40 text-low hover:bg-secondary/80 hover:text-high'
                  )}
                >
                  <Icon
                    className={cn('size-4 shrink-0', active && 'text-brand')}
                  />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          {isSubScreen && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-secondary/40 px-3.5 py-2 text-xs">
              <button
                type="button"
                onClick={() => go('mission')}
                className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline"
              >
                <ArrowLeftIcon className="size-3.5" />
                <span>Quay lại Điều hành</span>
              </button>
              <span className="text-low">/</span>
              <span className="font-medium text-high">{meta.title}</span>
            </div>
          )}
        </header>

        {screen === 'mission' ? (
          <Mission />
        ) : screen === 'resources' ? (
          <div className="space-y-4">
            <Tabs
              items={[t('mcp.storage'), t('mcp.title')]}
              value={run?.startsWith('mcp') ? 1 : 0}
              onChange={(tab) =>
                go('resources', undefined, tab ? 'mcp' : undefined)
              }
            />
            {run?.startsWith('mcp') ? (
              <McpResources projectId={id} workspace={run.split(':')[1]} />
            ) : (
              <Resources />
            )}
          </div>
        ) : screen === 'models' ? (
          <Models />
        ) : screen === 'memory' ? (
          <MemoryHealth project={id} />
        ) : screen === 'playbooks' && id ? (
          <Playbooks project={id} />
        ) : (screen === 'timeline' || screen === 'progress') && id ? (
          <IssueActivity
            initialRun={run}
            issue={id}
            timeline={screen === 'timeline'}
          />
        ) : (
          <Empty>Thiếu thông tin màn hình hoặc thẻ.</Empty>
        )}
      </div>
    </div>
  );
}

function deriveCardReason(
  cardId: string,
  planRun: PlanRun | undefined,
  pendingWorkspaces: Set<string>,
  runningWorkspaces: Set<string>,
  isDecision: boolean,
  isReview: boolean
): { text: string; tone: BadgeTone } | null {
  const workspaces = planRun?.attention?.workspaces ?? [];
  if (workspaces.some((wId) => pendingWorkspaces.has(wId))) {
    return { text: 'Chờ phê duyệt công cụ / câu hỏi', tone: 'error' };
  }
  switch (planRun?.continuation) {
    case 'awaiting_plan':
      return { text: 'Chờ duyệt bản Plan', tone: 'warning' };
    case 'awaiting_owner':
      return { text: 'Chờ quyết định từ bạn', tone: 'error' };
    case 'blocked':
      return { text: 'Crew đang bị chặn', tone: 'error' };
    case 'turn_failed':
      return { text: 'Lượt chạy gần nhất gặp lỗi', tone: 'error' };
    case 'budget':
      return { text: 'Tạm dừng do chạm hạn mức token', tone: 'warning' };
    case 'reviewing':
      return { text: 'Captain đang kiểm tra', tone: 'info' };
    default:
      break;
  }
  if (workspaces.some((wId) => runningWorkspaces.has(wId))) {
    return { text: 'Crew đang thực thi', tone: 'info' };
  }
  if (isDecision) return { text: 'Cần bạn xử lý để tiếp tục', tone: 'error' };
  if (isReview) return { text: 'Captain đề xuất nghiệm thu', tone: 'warning' };
  if (cardId) return null;
  return null;
}

function Mission() {
  const nav = useAppNavigation();
  const go = useOperationsNavigation();
  const { activeWorkspaces } = useWorkspaceContext();
  const { data, error } = useSnapshot<Board>('mission');
  const [filter, setFilter] = useState(0);
  const [focus, setFocus] = useState('');
  const [cardMode, setCardMode] = useState<
    'all' | 'decision' | 'review' | 'running'
  >('all');
  const [search, setSearch] = useState('');

  const pendingWorkspaces = useMemo(
    () =>
      new Set(
        activeWorkspaces.filter((w) => w.hasPendingApproval).map((w) => w.id)
      ),
    [activeWorkspaces]
  );
  const runningWorkspaces = useMemo(
    () => new Set(activeWorkspaces.filter((w) => w.isRunning).map((w) => w.id)),
    [activeWorkspaces]
  );

  if (error || !data) return <Loading error={error} />;

  const { projects, cards, reviews } = data;
  const groups = attentionGroups(reviews, pendingWorkspaces);
  const decisions = new Set(groups.decision.map((c) => c.id));
  const review = new Set(groups.review.map((c) => c.id));
  const selectedProject = projects.find((p) => p.id === focus);
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  const runningCards = cards.filter((c) =>
    (reviews[c.id]?.attention?.workspaces ?? []).some((wId) =>
      runningWorkspaces.has(wId)
    )
  );
  const totalCardsAllProjects = projects.reduce((n, p) => n + p.total, 0);

  const filterByProjectAndSearch = (list: Card[]) => {
    const q = search.trim().toLowerCase();
    return list.filter((c) => {
      if (selectedProject && c.project !== focus) return false;
      if (!q) return true;
      const projName = projectMap.get(c.project)?.name ?? '';
      return (
        c.simple_id.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        projName.toLowerCase().includes(q)
      );
    });
  };

  const decisionCards = filterByProjectAndSearch(
    cards.filter((c) => decisions.has(c.id))
  );
  const reviewCards = filterByProjectAndSearch(
    cards.filter((c) => review.has(c.id))
  );
  const remainingCards = filterByProjectAndSearch(
    cardMode === 'running'
      ? runningCards
      : cards.filter((c) => !decisions.has(c.id) && !review.has(c.id))
  );

  const renderIssueRow = (c: Card, urgent: boolean) => {
    const planRun = reviews[c.id];
    const reason = deriveCardReason(
      c.id,
      planRun,
      pendingWorkspaces,
      runningWorkspaces,
      decisions.has(c.id),
      review.has(c.id)
    );
    const projName = projectMap.get(c.project)?.name ?? c.project;

    return (
      <div
        key={c.id}
        className="space-y-2.5 border-b border-border/70 p-4 last:border-b-0"
      >
        <div className={line}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-ibm-plex-mono text-xs font-semibold text-high">
              {c.simple_id}
            </span>
            <Badge tone="neutral">{projName}</Badge>
          </div>
          <Badge tone={statusBadgeTone(c.status)}>{c.status}</Badge>
        </div>

        <button
          type="button"
          className="block text-left text-sm font-semibold text-high transition-colors hover:text-brand"
          onClick={() => nav.goToProjectIssue(c.project, c.id)}
        >
          {c.title}
        </button>

        {reason && (
          <div>
            <Badge tone={reason.tone}>{reason.text}</Badge>
          </div>
        )}

        {planRun?.review_summary && (
          <p className="line-clamp-3 break-words text-xs leading-relaxed text-low">
            {planRun.review_summary}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            className={urgent ? primary : action}
            onClick={() => nav.goToProjectIssue(c.project, c.id)}
          >
            <span>{urgent ? 'Mở thẻ & Xử lý' : 'Mở thẻ'}</span>
            <ArrowSquareOutIcon className="size-3.5" />
          </button>
          <button
            type="button"
            className={action}
            onClick={() => go('progress', c.id)}
          >
            Tiến độ
          </button>
          <button
            type="button"
            className={action}
            onClick={() => go('timeline', c.id)}
          >
            Lịch sử
          </button>
        </div>
      </div>
    );
  };

  const kpiCards: {
    id: typeof cardMode;
    label: string;
    value: string | number;
    sub: string;
    tone: BadgeTone;
  }[] = [
    {
      id: 'all',
      label: 'Thẻ đang mở',
      value: `${cards.length} / ${totalCardsAllProjects}`,
      sub: `Trên ${projects.length} dự án`,
      tone: 'brand',
    },
    {
      id: 'decision',
      label: 'Cần bạn quyết định',
      value: decisions.size,
      sub: 'Chờ duyệt quyền hoặc bị chặn',
      tone: 'error',
    },
    {
      id: 'review',
      label: 'Chờ duyệt nghiệm thu',
      value: review.size,
      sub: 'Captain đã review xong',
      tone: 'warning',
    },
    {
      id: 'running',
      label: 'Crew đang chạy',
      value: runningCards.length,
      sub: 'Nhấp để lọc thẻ đang chạy',
      tone: 'info',
    },
  ];

  const showDecisions = cardMode === 'all' || cardMode === 'decision';
  const showReviews = cardMode === 'all' || cardMode === 'review';
  const showBottomMatrix = cardMode === 'all' || cardMode === 'running';

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
        {kpiCards.map((k) => {
          const active = cardMode === k.id;
          return (
            <button
              key={k.id}
              type="button"
              onClick={() =>
                setCardMode((prev) => (prev === k.id ? 'all' : k.id))
              }
              className={cn(
                'rounded-2xl border p-3.5 text-left transition-all',
                active
                  ? 'border-brand/60 bg-brand/[0.08] shadow-sm'
                  : 'border-border bg-secondary/45 hover:border-border-strong'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-low">{k.label}</span>
                {k.id !== 'all' && (
                  <Badge tone={k.tone}>{active ? 'Đang lọc' : 'Lọc'}</Badge>
                )}
              </div>
              <strong className="mt-1 block font-ibm-plex-mono text-xl font-semibold tabular-nums text-high">
                {k.value}
              </strong>
              <span className="mt-0.5 block text-xs text-low">{k.sub}</span>
            </button>
          );
        })}
      </div>

      {(showDecisions || showReviews) && (
        <section className="space-y-3">
          <div className={line}>
            <h2 className="text-sm font-semibold text-high">
              Ưu tiên 1 · Cần bạn xử lý ngay
            </h2>
            {selectedProject && (
              <button
                type="button"
                onClick={() => setFocus('')}
                className="inline-flex items-center gap-1 rounded-full border border-brand/40 bg-brand/15 px-2.5 py-0.5 text-xs font-medium text-brand hover:bg-brand/25"
              >
                <span>Đang lọc dự án: {selectedProject.name}</span>
                <XIcon className="size-3" />
              </button>
            )}
          </div>

          {decisionCards.length === 0 && reviewCards.length === 0 ? (
            <AlertBanner tone="success">
              Không có thẻ nào đang chờ quyết định hoặc chờ duyệt nghiệm thu
              {selectedProject ? ` trong dự án ${selectedProject.name}` : ''}.
            </AlertBanner>
          ) : (
            <div
              className={cn(
                'grid gap-4 items-start',
                showDecisions && showReviews
                  ? '@4xl:grid-cols-2'
                  : 'grid-cols-1'
              )}
            >
              {showDecisions && (
                <Panel
                  title="Cần bạn quyết định"
                  subtitle="Đang chờ phê duyệt công cụ, Plan hoặc bị chặn"
                  tools={<Badge tone="error">{decisionCards.length}</Badge>}
                >
                  {decisionCards.length ? (
                    decisionCards.map((c) => renderIssueRow(c, true))
                  ) : (
                    <Empty>Không có thẻ nào cần quyết định.</Empty>
                  )}
                </Panel>
              )}

              {showReviews && (
                <Panel
                  title="Chờ duyệt nghiệm thu"
                  subtitle="Captain đã hoàn tất đánh giá và chờ xác nhận từ bạn"
                  tools={<Badge tone="warning">{reviewCards.length}</Badge>}
                >
                  {reviewCards.length ? (
                    reviewCards.map((c) => renderIssueRow(c, true))
                  ) : (
                    <Empty>Không có thẻ nào đang chờ duyệt.</Empty>
                  )}
                </Panel>
              )}
            </div>
          )}
        </section>
      )}

      {showBottomMatrix && (
        <div className="grid items-start gap-4 @4xl:grid-cols-12">
          <div className="@4xl:col-span-6">
            <Panel
              title="Công việc theo dự án"
              subtitle="Nhấp vào tên dự án để lọc danh sách thẻ bên cạnh"
              tools={
                <Tabs
                  items={['Tất cả', 'Có thẻ mở']}
                  value={filter}
                  onChange={(i) => {
                    setFilter(i);
                    setFocus('');
                  }}
                />
              }
            >
              {projects.map((p) => {
                const open = cards.filter((c) => c.project === p.id);
                if (filter && !open.length) return null;
                const statuses = [...new Set(open.map((c) => c.status))];
                const doneCount = Math.max(0, p.total - open.length);
                const pct =
                  p.total > 0 ? Math.round((doneCount / p.total) * 100) : 0;
                const isFocused = focus === p.id;

                return (
                  <div
                    key={p.id}
                    className={cn(
                      'space-y-2.5 border-b border-border/70 p-4 last:border-b-0 transition-colors',
                      isFocused && 'bg-brand/[0.08]'
                    )}
                  >
                    <div className={line}>
                      <button
                        type="button"
                        className={cn(
                          'min-w-0 flex-1 break-words text-left text-sm font-semibold transition-colors hover:text-brand',
                          isFocused ? 'text-brand' : 'text-high'
                        )}
                        aria-pressed={isFocused}
                        onClick={() => setFocus(isFocused ? '' : p.id)}
                      >
                        {p.name}
                        {isFocused && (
                          <span className="ml-2 text-xs font-normal text-brand">
                            (Đang lọc)
                          </span>
                        )}
                      </button>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          className={action}
                          onClick={() => nav.goToProject(p.id)}
                        >
                          <span>Board</span>
                          <ArrowSquareOutIcon className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          className={action}
                          onClick={() => go('playbooks', p.id)}
                        >
                          Playbook
                        </button>
                      </div>
                    </div>

                    <div className={line}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {statuses.map((s) => (
                          <Badge key={s} tone={statusBadgeTone(s)}>
                            {s} · {open.filter((c) => c.status === s).length}
                          </Badge>
                        ))}
                        {open.length === 0 && (
                          <Badge tone="success">Không có thẻ mở</Badge>
                        )}
                      </div>
                      <span className={mono}>
                        {doneCount}/{p.total} xong ({pct}%)
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {!projects.some(
                (p) => !filter || cards.some((c) => c.project === p.id)
              ) && <Empty>Không có dự án phù hợp.</Empty>}
            </Panel>
          </div>

          <div className="@4xl:col-span-6">
            <Panel
              title={
                cardMode === 'running'
                  ? 'Thẻ Crew đang thực thi'
                  : 'Thẻ đang triển khai khác'
              }
              tools={<Badge tone="neutral">{remainingCards.length}</Badge>}
            >
              <div className="flex flex-wrap items-center gap-2 border-b border-border bg-primary/40 px-3.5 py-2.5">
                <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-primary px-2.5 py-1.5 focus-within:border-brand">
                  <MagnifyingGlassIcon className="size-3.5 shrink-0 text-low" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Tìm mã thẻ, tiêu đề hoặc dự án..."
                    className="w-full min-w-0 bg-transparent text-xs text-high placeholder:text-low outline-none"
                  />
                </label>
                {selectedProject && (
                  <button
                    type="button"
                    onClick={() => setFocus('')}
                    className="inline-flex items-center gap-1 rounded-full border border-brand/40 bg-brand/15 px-2.5 py-1 text-xs font-medium text-brand hover:bg-brand/25"
                  >
                    <span>{selectedProject.name}</span>
                    <XIcon className="size-3" />
                  </button>
                )}
              </div>
              {remainingCards.length ? (
                remainingCards.map((c) => renderIssueRow(c, false))
              ) : (
                <Empty>Không có thẻ nào khớp bộ lọc.</Empty>
              )}
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}

function Resources() {
  const nav = useAppNavigation();
  const { activeWorkspaces, archivedWorkspaces, isWorkspacesListLoading } =
    useWorkspaceContext();
  const [tab, setTab] = useState(0);
  const [id, setId] = useState('');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'size' | 'recent'>('size');
  const [projectFilter, setProjectFilter] = useState('');
  const inventory = useSnapshot<Inventory>('resources');

  const all = useMemo(
    () => [...activeWorkspaces, ...archivedWorkspaces],
    [activeWorkspaces, archivedWorkspaces]
  );

  const rowMap = useMemo(
    () => new Map((inventory.data?.rows ?? []).map((r) => [r.id, r])),
    [inventory.data?.rows]
  );

  if (isWorkspacesListLoading) return <Loading error={null} />;

  const archivedCrewCount = all.filter(
    (w) => !w.kind && Boolean(w.isArchived)
  ).length;
  const activeCrewCount = all.filter((w) => !w.kind && !w.isArchived).length;
  const systemCount = all.filter((w) => Boolean(w.kind)).length;

  const q = search.trim().toLowerCase();
  const list = all
    .filter((w) =>
      tab === 2
        ? Boolean(w.kind)
        : !w.kind && Boolean(w.isArchived) === (tab === 0)
    )
    .filter((w) => {
      const row = rowMap.get(w.id);
      if (projectFilter && row?.project !== projectFilter) return false;
      if (!q) return true;
      return (
        (w.name ?? '').toLowerCase().includes(q) ||
        w.branch.toLowerCase().includes(q) ||
        (row?.issue ?? '').toLowerCase().includes(q) ||
        (row?.project_name ?? '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (sortBy === 'size') {
        const sizeA = inventory.data?.usage.sizes[a.id]?.bytes ?? -1;
        const sizeB = inventory.data?.usage.sizes[b.id]?.bytes ?? -1;
        if (sizeB !== sizeA) return sizeB - sizeA;
      }
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });

  const selected = list.find((x) => x.id === id) ?? list[0];
  const projectFilterName = projectFilter
    ? (inventory.data?.rows.find((r) => r.project === projectFilter)
        ?.project_name ?? projectFilter)
    : '';

  return (
    <div className="space-y-5">
      <AlertBanner
        tone="info"
        title="Dọn Cache an toàn vs Quản lý Worktree"
        actions={
          <button
            type="button"
            className={action}
            onClick={() => nav.goToWorkspaces()}
          >
            <span>Quản lý / Xoá ở Spaces</span>
            <ArrowSquareOutIcon className="size-3.5" />
          </button>
        }
      >
        Trang này chỉ dọn thư mục build/cache tạm có kiểm tra Docker và tiến
        trình. Mã nguồn, nhánh Git, thư viện đã cài và phiên đăng nhập luôn được
        giữ nguyên.
      </AlertBanner>

      {inventory.error && <Loading error={inventory.error} />}
      {inventory.data ? (
        <ResourceSummary
          data={inventory.data}
          onSelectProject={(projId) => {
            setProjectFilter(projId);
            setTab(0);
          }}
        />
      ) : (
        !inventory.error && (
          <Empty>Đang đo dung lượng các worktree trên máy…</Empty>
        )
      )}

      <div className="grid items-start gap-4 @4xl:grid-cols-12">
        <div className="@4xl:col-span-5">
          <Panel
            title={`Workspace (${list.length})`}
            subtitle={
              sortBy === 'size'
                ? 'Đang xếp dung lượng lớn nhất lên đầu'
                : 'Đang xếp mới cập nhật lên đầu'
            }
            tools={
              <button
                type="button"
                className={action}
                onClick={() =>
                  setSortBy((prev) => (prev === 'size' ? 'recent' : 'size'))
                }
              >
                {sortBy === 'size' ? 'Dung lượng ↓' : 'Mới nhất ↓'}
              </button>
            }
          >
            <div className="space-y-2.5 border-b border-border bg-primary/40 p-3">
              <Tabs
                items={[
                  `Đã lưu trữ (${archivedCrewCount})`,
                  `Đang mở (${activeCrewCount})`,
                  `Captain (${systemCount})`,
                ]}
                value={tab}
                onChange={setTab}
              />
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-primary px-2.5 py-1.5 focus-within:border-brand">
                  <MagnifyingGlassIcon className="size-3.5 shrink-0 text-low" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Tìm mã thẻ, tên workspace, dự án..."
                    className="w-full min-w-0 bg-transparent text-xs text-high placeholder:text-low outline-none"
                  />
                </label>
                {projectFilter && (
                  <button
                    type="button"
                    onClick={() => setProjectFilter('')}
                    className="inline-flex items-center gap-1 rounded-full border border-brand/40 bg-brand/15 px-2.5 py-1 text-xs font-medium text-brand hover:bg-brand/25"
                  >
                    <span>{projectFilterName}</span>
                    <XIcon className="size-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-[540px] divide-y divide-border/70 overflow-y-auto">
              {list.map((x) => {
                const row = rowMap.get(x.id);
                const usage = inventory.data?.usage.sizes[x.id];
                const isSelected = selected?.id === x.id;
                return (
                  <button
                    key={x.id}
                    type="button"
                    className={cn(
                      'w-full space-y-1.5 p-3.5 text-left transition-colors hover:bg-secondary/60',
                      isSelected && 'bg-brand/[0.08]'
                    )}
                    onClick={() => setId(x.id)}
                  >
                    <div className={line}>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {row?.issue && (
                          <span className="font-ibm-plex-mono text-xs font-semibold text-brand">
                            {row.issue}
                          </span>
                        )}
                        {row?.status && (
                          <Badge tone={statusBadgeTone(row.status)}>
                            {row.status}
                          </Badge>
                        )}
                        {x.isRunning && <Badge tone="info">Đang chạy</Badge>}
                      </div>
                      <span className="font-ibm-plex-mono text-xs font-semibold text-high">
                        {usage ? size(usage.bytes) : '—'}
                      </span>
                    </div>

                    <div className="truncate text-xs font-medium text-high">
                      {x.name || x.branch}
                    </div>

                    <div className={line}>
                      <span className="truncate text-xs text-low">
                        {[row?.project_name, x.branch]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <span className="shrink-0 text-xs text-low">
                        {new Date(x.updatedAt).toLocaleDateString()}
                      </span>
                    </div>
                  </button>
                );
              })}
              {!list.length && (
                <Empty>Không có workspace nào khớp bộ lọc.</Empty>
              )}
            </div>
          </Panel>
        </div>

        <div className="@4xl:col-span-7">
          {selected ? (
            <div className={stack}>
              <Panel
                title={selected.name || selected.branch}
                subtitle={`Nhánh: ${selected.branch}`}
                tools={
                  <button
                    type="button"
                    className={action}
                    onClick={() => nav.goToWorkspace(selected.id)}
                  >
                    <span>Mở workspace</span>
                    <ArrowSquareOutIcon className="size-3.5" />
                  </button>
                }
              >
                <div className="grid grid-cols-2 border-b border-border/70 @lg:grid-cols-4">
                  <div className="border-b border-r border-border/70 px-4 py-2.5 text-xs @lg:border-b-0">
                    <div className="text-low">Loại</div>
                    <div className="mt-0.5 font-medium text-high">
                      {selected.kind ?? 'Crew'}
                    </div>
                  </div>
                  <div className="border-b border-border/70 px-4 py-2.5 text-xs @lg:border-b-0 @lg:border-r">
                    <div className="text-low">Trạng thái</div>
                    <div className="mt-0.5 font-medium text-high">
                      {selected.isRunning ? 'Đang chạy' : 'Rảnh'}
                    </div>
                  </div>
                  <div className="border-r border-border/70 px-4 py-2.5 text-xs">
                    <div className="text-low">Ghim</div>
                    <div className="mt-0.5 font-medium text-high">
                      {selected.isPinned ? 'Đang ghim' : 'Không'}
                    </div>
                  </div>
                  <div className="px-4 py-2.5 text-xs">
                    <div className="text-low">File thay đổi</div>
                    <div className="mt-0.5 font-ibm-plex-mono font-medium text-high">
                      {selected.filesChanged ?? 'Chưa đo'}
                    </div>
                  </div>
                </div>
                {rowMap.get(selected.id)?.project_name && (
                  <Detail label="Dự án">
                    {rowMap.get(selected.id)?.project_name}
                  </Detail>
                )}
              </Panel>

              <ResourceDetail
                key={selected.id}
                id={selected.id}
                data={inventory.data}
              />
            </div>
          ) : (
            <Panel title="Chi tiết workspace">
              <Empty>
                Chọn một workspace ở danh sách bên trái để kiểm tra.
              </Empty>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
