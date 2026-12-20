import {
  Children,
  useCallback,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQuery, useQueries, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import type { Issue } from 'shared/remote-types';
import { useProjects } from '@/shared/hooks/useProjects';
import { makeRequest } from '@/shared/lib/remoteApi';
import {
  fileUrl,
  ArtifactLightbox,
  type Artifact,
  previewKind,
  size,
} from '@/shared/components/IssueArtifacts';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { artifactGroups, executionGroups, type ArtifactFile } from './groups';

import {
  deleteBatches,
  entries,
  keyOf,
  toggle,
  type Entry,
  type Picks,
} from './bulk';
function ExecutionFiles({
  children,
  view,
  label,
  headerLeft,
}: {
  children: ReactNode;
  view: 'grid' | 'list';
  label: string;
  headerLeft?: ReactNode;
}) {
  const { t } = useTranslation('common');
  const rail = useRef<HTMLDivElement>(null);
  const savedPosition = useRef(0);
  const fileCount = Children.count(children);
  const [expanded, setExpanded] = useState(false);
  const [edges, setEdges] = useState({
    overflow: false,
    start: true,
    end: true,
  });

  useLayoutEffect(() => {
    const element = rail.current;
    if (!element || view !== 'grid' || expanded) return;
    element.scrollLeft = savedPosition.current;
    const update = () => {
      const next = {
        overflow: element.scrollWidth > element.clientWidth + 1,
        start: element.scrollLeft <= 1,
        end:
          element.scrollLeft + element.clientWidth >= element.scrollWidth - 1,
      };
      setEdges((prev) =>
        prev.start === next.start &&
        prev.end === next.end &&
        prev.overflow === next.overflow
          ? prev
          : next
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    element.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [view, expanded, fileCount]);

  if (view === 'list') {
    return (
      <div className="space-y-2.5">
        {headerLeft && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {headerLeft}
          </div>
        )}
        <div className="-mx-base divide-y divide-border/70 border-t border-border/70 sm:-mx-base">
          {children}
        </div>
      </div>
    );
  }

  const scroll = (direction: number) => {
    const element = rail.current;
    if (!element) return;
    element.scrollBy({
      left: direction * element.clientWidth,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  };

  return (
    <div className="min-w-0 space-y-base">
      {(headerLeft || edges.overflow || expanded) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
          <div className="min-w-0 flex-1">{headerLeft}</div>
          {(edges.overflow || expanded) && (
            <div className="flex shrink-0 items-center gap-half">
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => {
                  if (!expanded)
                    savedPosition.current = rail.current?.scrollLeft ?? 0;
                  setExpanded(!expanded);
                }}
                className="rounded px-half py-half text-xs text-low hover:text-high focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
              >
                {t(expanded ? 'artifactRail.collapse' : 'artifactRail.showAll')}
              </button>
              {!expanded && (
                <div className="hidden gap-half sm:flex">
                  <button
                    type="button"
                    aria-label={t('artifactRail.previous')}
                    disabled={edges.start}
                    onClick={() => scroll(-1)}
                    className="rounded border border-border bg-secondary/50 p-1 text-high disabled:opacity-30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
                  >
                    <CaretLeft className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('artifactRail.next')}
                    disabled={edges.end}
                    onClick={() => scroll(1)}
                    className="rounded border border-border bg-secondary/50 p-1 text-high disabled:opacity-30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
                  >
                    <CaretRight className="size-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <div
        ref={rail}
        aria-label={`${t('artifactRail.files')} · ${label}`}
        tabIndex={expanded ? undefined : 0}
        className={
          expanded
            ? 'grid grid-cols-2 gap-base md:grid-cols-4'
            : 'grid auto-cols-[69%] grid-flow-col snap-x snap-mandatory gap-base overflow-x-auto sm:auto-cols-[calc((100%-2.25rem)/4)] [&>div]:snap-start'
        }
      >
        {children}
      </div>
    </div>
  );
}

function Check({
  items,
  picks,
  onToggle,
  label,
  disabled,
  className = '',
  range,
}: {
  items: Entry[];
  picks: Picks;
  onToggle: (items: Entry[], checked: boolean) => void;
  label: string;
  disabled: boolean;
  className?: string;
  range?: (checked: boolean, shift: boolean) => void;
}) {
  const count = items.filter((f) => picks.has(keyOf(f))).length;
  return (
    <input
      type="checkbox"
      ref={(el) => {
        if (el) el.indeterminate = count > 0 && count < items.length;
      }}
      aria-label={label}
      title={label}
      disabled={disabled}
      checked={count === items.length}
      onChange={(e) => {
        const checked = e.currentTarget.checked;
        if (range)
          range(
            checked,
            'shiftKey' in e.nativeEvent && !!e.nativeEvent.shiftKey
          );
        else onToggle(items, checked);
      }}
      className={'size-4 shrink-0 cursor-pointer accent-brand ' + className}
    />
  );
}

function IssueArtifactCard({
  filteredView,
  issueId,
  files,
  issue,
  projectName,
  label,
  view,
  busy,
  onDelete,
  onOpenFile,
  picks,
  onToggle,
}: {
  filteredView: boolean;
  issueId: string;
  files: ArtifactFile[];
  issue: Issue | undefined;
  projectName?: string;
  label: string;
  view: 'grid' | 'list';
  busy: boolean;
  onDelete: (items: Entry[], label: string) => void;
  onOpenFile: (issueId: string, file: Artifact, trigger: HTMLElement) => void;
  picks: Picks;
  onToggle: (items: Entry[], checked: boolean) => void;
}) {
  const runs = Array.from(executionGroups(files));
  const [run, setRun] = useState('latest');
  const active =
    run === 'all' || runs.slice(1).some(([id]) => id === run) ? run : 'latest';
  const visible =
    active === 'all'
      ? files
      : (runs.find(([id]) => id === active) ?? runs[0])[1];
  const all = entries(issueId, files);
  const current = entries(issueId, visible);
  const count = all.filter((f) => picks.has(keyOf(f))).length;
  const check = { picks, onToggle, disabled: busy };
  const [offset, setOffset] = useState(0);
  const start = offset >= visible.length ? 0 : offset;
  const anchor = useRef<string | null>(null);
  const executionHeader = (
    <div className="flex flex-wrap items-center gap-2 text-xs text-low">
      <Check
        {...check}
        items={current}
        label={active === 'all' ? 'Chọn mọi lần chạy' : 'Chọn lần chạy này'}
      />
      <select
        aria-label="Lần chạy"
        className="max-w-full rounded border border-border bg-panel px-2 py-1 text-normal"
        value={active}
        onChange={(e) => {
          setRun(e.target.value);
          setOffset(0);
          anchor.current = null;
        }}
      >
        {runs.map(([id, list], i) => (
          <option key={id} value={i === 0 ? 'latest' : id}>
            {i === 0 ? 'Mới nhất · ' : ''}
            {id.slice(0, 8)} · {list.length} tệp ·{' '}
            {new Date(list[0].created_at).toLocaleString()}
          </option>
        ))}
        {runs.length > 1 && (
          <option value="all">Tất cả lần chạy ({files.length} tệp)</option>
        )}
      </select>
      {visible.length > 60 && (
        <>
          <button
            disabled={!start}
            onClick={() => setOffset(start - 60)}
            aria-label="60 tệp trước"
            className="disabled:opacity-30"
          >
            <CaretLeft />
          </button>
          {start + 1}–{Math.min(start + 60, visible.length)} / {visible.length}
          <button
            disabled={start + 60 >= visible.length}
            onClick={() => setOffset(start + 60)}
            aria-label="60 tệp sau"
            className="disabled:opacity-30"
          >
            <CaretRight />
          </button>
        </>
      )}
    </div>
  );
  return (
    <article
      className={`space-y-2 rounded-lg border bg-panel p-base ${count ? 'border-brand/60' : 'border-border'}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Check
            {...check}
            items={all}
            label={`Chọn các tệp đang lọc của card · ${label} · ${all.length} tệp`}
          />
          {issue && (
            <a
              title={projectName}
              className="shrink-0 rounded bg-brand/10 px-1.5 font-mono text-xs font-semibold text-brand"
              href={`/projects/${issue.project_id}/issues/${issue.id}?tab=artifacts`}
            >
              {issue.simple_id} ↗
            </a>
          )}
          <h2
            className="truncate text-sm font-semibold text-high"
            title={label}
          >
            {issue?.title ?? label}
          </h2>
          <span className="hidden truncate text-xs text-low md:block">
            {projectName}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-low">
          <span className={count ? 'text-brand' : ''}>
            {count ? `Đã chọn ${count}/` : ''}
            {files.length} tệp · {size(all.reduce((n, f) => n + f.size, 0))}
          </span>
          {!filteredView && !picks.size && (
            <>
              {runs.length > 1 && (
                <button
                  disabled={busy}
                  className="hover:text-error"
                  onClick={() =>
                    onDelete(
                      entries(
                        issueId,
                        runs.slice(1).flatMap(([, list]) => list)
                      ),
                      'các lần chạy cũ của ' + label
                    )
                  }
                >
                  Chỉ giữ bản mới nhất
                </button>
              )}
              <button
                disabled={busy}
                className="hover:text-error"
                onClick={() => onDelete(all, label)}
              >
                Xoá tệp của card
              </button>
            </>
          )}
        </div>
      </header>
      <ExecutionFiles
        key={active + start}
        view={view}
        label={label}
        headerLeft={executionHeader}
      >
        {visible.slice(start, start + 60).map((file, index) => {
          const kind = previewKind(file);
          const item = current[start + index];
          const selected = picks.has(keyOf(item));
          return (
            <div
              key={file.path}
              className={`relative flex min-w-0 overflow-hidden ${view === 'list' ? 'items-center gap-base px-double py-2' : 'flex-col rounded-lg border'} ${selected ? 'border-brand bg-brand/10' : 'border-border bg-primary/50 hover:bg-secondary/40'}`}
            >
              <Check
                {...check}
                items={[item]}
                label={'Chọn ' + file.name}
                className={
                  view === 'grid' ? 'absolute left-2 top-2 z-10 shadow' : ''
                }
                range={(checked, shift) => {
                  const from = current.findIndex(
                    (f) => keyOf(f) === anchor.current
                  );
                  const to = start + index;
                  onToggle(
                    shift && from >= 0
                      ? current.slice(
                          Math.min(from, to),
                          Math.max(from, to) + 1
                        )
                      : [item],
                    checked
                  );
                  anchor.current = keyOf(item);
                }}
              />
              <button
                type="button"
                aria-label={`Open ${file.name}`}
                onClick={(event) =>
                  onOpenFile(issueId, file, event.currentTarget)
                }
                className={
                  view === 'list'
                    ? 'flex min-w-0 flex-1 items-center gap-base text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand'
                    : 'block w-full min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand'
                }
              >
                <span
                  className={`flex shrink-0 items-center justify-center overflow-hidden bg-secondary text-low ${view === 'list' ? 'h-10 w-14 rounded' : 'h-24 w-full border-b border-border/50'}`}
                >
                  {kind === 'image' ? (
                    <img
                      loading="lazy"
                      decoding="async"
                      src={
                        ['image/png', 'image/jpeg', 'image/webp'].includes(
                          file.mime
                        )
                          ? '/api/issues/' +
                            issueId +
                            '/artifacts/thumbnail?' +
                            new URLSearchParams({
                              path: file.path,
                              v: file.created_at,
                            })
                          : fileUrl(issueId, file.path)
                      }
                      onError={(e) => {
                        if (
                          e.currentTarget.src.includes('/artifacts/thumbnail?')
                        )
                          e.currentTarget.src = fileUrl(issueId, file.path);
                      }}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span
                      className={
                        view === 'list'
                          ? 'text-xs font-semibold'
                          : 'text-lg font-semibold'
                      }
                    >
                      {kind === 'markdown'
                        ? 'MD'
                        : kind === 'html'
                          ? 'HTML'
                          : kind === 'video'
                            ? 'VIDEO'
                            : kind === 'audio'
                              ? 'AUDIO'
                              : kind === 'text'
                                ? /\.(?:patch|diff)$/i.test(file.name)
                                  ? 'DIFF'
                                  : 'CODE'
                                : 'FILE'}
                    </span>
                  )}
                </span>
                <span
                  className={
                    view === 'list'
                      ? 'block min-w-0'
                      : 'block min-w-0 px-2.5 pt-2'
                  }
                >
                  <span
                    title={file.name}
                    className={
                      view === 'list'
                        ? 'block truncate text-sm font-medium text-high'
                        : 'block truncate text-xs font-semibold text-high'
                    }
                  >
                    {file.name}
                  </span>
                  <span className="block truncate text-xs text-low">
                    {kind.toUpperCase()} · {size(file.size)}
                    {file.execution_id
                      ? ` · ${file.execution_id.slice(0, 8)}`
                      : ''}
                  </span>
                </span>
              </button>
              <div
                className={
                  view === 'list'
                    ? 'flex shrink-0 items-center gap-2'
                    : 'flex shrink-0 items-center justify-between gap-base px-2.5 pb-2.5 pt-1'
                }
              >
                {view === 'list' && (
                  <>
                    <span className="hidden rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-low sm:inline-block">
                      {kind.toUpperCase()}
                    </span>
                    <button
                      type="button"
                      onClick={(event) =>
                        onOpenFile(issueId, file, event.currentTarget)
                      }
                      className="rounded border border-border bg-secondary/60 px-2 py-0.5 text-xs text-normal hover:bg-secondary hover:text-high"
                    >
                      Xem
                    </button>
                  </>
                )}
                <a
                  href={fileUrl(issueId, file.path)}
                  download={file.name}
                  aria-label={`Download ${file.name}`}
                  className="text-xs text-low hover:text-high"
                >
                  Tải xuống
                </a>
              </div>
            </div>
          );
        })}
      </ExecutionFiles>
    </article>
  );
}

type Summary = {
  issue_id: string;
  count: number;
  total: number;
  latest: string;
  version: string;
};
async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error();
  const body = await res.json();
  if (!body.success) throw new Error();
  return body.data;
}
export function ArtifactsDashboard() {
  const projects = useProjects();
  const client = useQueryClient();
  const [sort, setSort] = useState<'date' | 'size'>('date');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [project, setProject] = useState('all');
  const [text, setText] = useState('');
  const [kind, setKind] = useState('all');
  const [page, setPage] = useState(0);
  const [picks, setPicks] = useState<Picks>(new Map());
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const busy = !!progress;
  const [selection, setSelection] = useState<{
    issueId: string;
    file: Artifact;
    files: Artifact[];
  } | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const selectPreview = useCallback(
    (file: Artifact | null) =>
      setSelection((prev) => (prev && file ? { ...prev, file } : null)),
    []
  );
  const search = text.trim().toLowerCase();
  const filtering = !!search || kind !== 'all';
  const summary = useQuery({
    queryKey: ['artifacts', 'summary'],
    queryFn: () => read<Summary[]>('/api/artifacts/summary'),
    enabled: !filtering,
    staleTime: 30000,
    refetchOnWindowFocus: !picks.size,
    refetchInterval: busy || picks.size ? false : 60000,
  });
  const full = useQuery({
    queryKey: ['artifacts', 'search'],
    queryFn: () => read<Record<string, Artifact[]>>('/api/artifacts'),
    enabled: filtering,
    staleTime: 30000,
    refetchOnWindowFocus: !picks.size,
    refetchInterval: filtering && !busy && !picks.size ? 60000 : false,
  });
  const issueQueries = useQueries({
    combine: (queries) => ({
      data: queries.flatMap((q) => q.data ?? []),
      pending: queries.some((q) => q.isLoading),
      error: queries.some((q) => q.isError),
    }),
    queries: projects.data.map((p) => ({
      queryKey: ['artifact-issues', p.id],
      staleTime: 60000,
      queryFn: async (): Promise<Issue[]> => {
        const res = await makeRequest(
          '/v1/fallback/issues?' + new URLSearchParams({ project_id: p.id })
        );
        if (!res.ok) throw new Error();
        const body = await res.json();
        if (!Array.isArray(body.issues)) throw new Error();
        return body.issues;
      },
    })),
  });
  const issues = useMemo(
    () => new Map(issueQueries.data.map((i) => [i.id, i])),
    [issueQueries.data]
  );
  const metadataError = projects.isError || issueQueries.error;
  const pending = projects.isLoading || issueQueries.pending;
  const { groups, matched } = useMemo(() => {
    const matched: Record<string, Artifact[]> = {};
    if (filtering) {
      for (const [id, files] of Object.entries(full.data ?? {})) {
        const issue = issues.get(id);
        const matchCard =
          !search ||
          [id, issue?.simple_id, issue?.title].some((v) =>
            v?.toLowerCase().includes(search)
          );
        const list = files.filter(
          (f) =>
            (matchCard || f.path.toLowerCase().includes(search)) &&
            (kind === 'all' || previewKind(f) === kind)
        );
        if (list.length) matched[id] = list;
      }
    }
    const groups: Summary[] = filtering
      ? artifactGroups(matched, sort).map((g) => ({
          issue_id: g.issueId,
          count: g.files.length,
          total: g.total,
          latest: g.latest,
          version: '',
        }))
      : [...(summary.data ?? [])].sort((a, b) =>
          sort === 'size'
            ? b.total - a.total
            : Date.parse(b.latest) - Date.parse(a.latest)
        );
    return { groups, matched };
  }, [filtering, full.data, issues, kind, search, sort, summary.data]);
  const filtered = groups.filter(
    (g) => project === 'all' || issues.get(g.issue_id)?.project_id === project
  );
  const total = filtered.reduce((n, g) => n + g.total, 0);
  const count = filtered.reduce((n, g) => n + g.count, 0);
  const pages = Math.max(1, Math.ceil(filtered.length / 8));
  const current = Math.min(page, pages - 1);
  const visible = filtered.slice(current * 8, current * 8 + 8);
  const details = useQueries({
    queries: visible.map((g) => ({
      queryKey: ['artifacts', g.issue_id, g.version],
      enabled: !filtering,
      queryFn: () =>
        read<Artifact[]>('/api/issues/' + g.issue_id + '/artifacts'),
      staleTime: Infinity,
      gcTime: 60000,
    })),
  });
  const main = useRef<HTMLElement>(null);
  const loading = filtering ? full.isLoading : summary.isLoading;
  const failed = filtering ? full.isError : summary.isError;
  function reset() {
    setPicks(new Map());
    setPage(0);
    setError('');
  }
  function onToggle(items: Entry[], checked: boolean) {
    setPicks((prev) => toggle(prev, items, checked));
    setError('');
  }
  async function selectAll() {
    setProgress('Đang chọn…');
    setError('');
    try {
      const source = filtering
        ? matched
        : await read<Record<string, Artifact[]>>('/api/artifacts/selection', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(
              Object.fromEntries(filtered.map((g) => [g.issue_id, g.version]))
            ),
          });
      const items = filtered.flatMap((g) =>
        entries(g.issue_id, source[g.issue_id] ?? [])
      );
      if (items.length !== count) {
        throw new Error();
      }
      setPicks(toggle(new Map(), items, true));
    } catch {
      if (!filtering) void summary.refetch();
      setError(
        'Danh sách đã thay đổi hoặc tải không thành công. Vui lòng thử lại.'
      );
    } finally {
      setProgress('');
    }
  }
  async function remove(items: Entry[], label: string) {
    const amount = size(items.reduce((n, f) => n + f.size, 0));
    const cards = new Set(items.map((f) => f.issue_id)).size;
    const confirmed = await ConfirmDialog.show({
      title: `Xoá vĩnh viễn ${items.length} tệp?`,
      message: `${label} · ${cards} card · ${amount}. Thao tác này không thể hoàn tác.`,
      variant: 'destructive',
      confirmText: 'Xoá tệp',
      cancelText: 'Huỷ',
    });
    if (confirmed !== 'confirmed') return;
    setProgress('Đang xoá…');
    setError('');
    try {
      const missed = await deleteBatches(items, (n) =>
        setProgress(`Đã xử lý ${n}/${items.length} tệp`)
      );
      setPicks(new Map());
      if (missed.length)
        setError(
          `${missed.length} tệp chưa xác nhận xoá. Hãy kiểm tra lại danh sách trước khi chọn lại.`
        );
      await client.invalidateQueries({ queryKey: ['artifacts'] });
    } finally {
      setProgress('');
    }
  }
  const control =
    'rounded-md border border-border bg-panel px-2 py-1.5 text-xs text-normal disabled:opacity-40';
  const pager = (
    <nav className="flex items-center justify-end gap-2 text-xs text-low">
      <button
        className={control}
        disabled={!current || busy}
        aria-label="Trang trước"
        onClick={() => {
          setPage(current - 1);
          main.current?.scrollTo(0, 0);
        }}
      >
        <CaretLeft />
      </button>
      {current + 1} / {pages}
      <button
        className={control}
        disabled={current + 1 >= pages || busy}
        aria-label="Trang sau"
        onClick={() => {
          setPage(current + 1);
          main.current?.scrollTo(0, 0);
        }}
      >
        <CaretRight />
      </button>
    </nav>
  );
  return (
    <main
      ref={main}
      className="h-full overflow-y-auto p-base text-normal sm:p-double"
    >
      <div className="mx-auto max-w-6xl space-y-base">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold text-high">Artifacts</h1>
          <span className="text-sm text-low">
            {filtered.length} card · {count} tệp · {size(total)}
          </span>
        </header>
        <fieldset
          disabled={busy}
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          <select
            aria-label="Dự án"
            className={control + ' max-w-full'}
            value={project}
            onChange={(e) => {
              reset();
              setProject(e.target.value);
            }}
          >
            <option value="all">Tất cả dự án</option>
            {projects.data.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <input
            type="search"
            aria-label="Tìm tệp, card, lần chạy"
            placeholder="Tìm tệp, card, lần chạy…"
            value={text}
            onChange={(e) => {
              reset();
              setText(e.target.value);
            }}
            className={control + ' min-w-0 flex-auto'}
          />
          <select
            aria-label="Loại tệp"
            className={control}
            value={kind}
            onChange={(e) => {
              reset();
              setKind(e.target.value);
            }}
          >
            <option value="all">Mọi loại tệp</option>
            {[
              'image',
              'video',
              'audio',
              'markdown',
              'html',
              'text',
              'unsupported',
            ].map((k) => (
              <option key={k} value={k}>
                {k === 'unsupported' ? 'Khác' : k.toUpperCase()}
              </option>
            ))}
          </select>
          <select
            className={control}
            aria-label="Sắp xếp"
            value={sort}
            onChange={(e) => {
              setPage(0);
              setSort(e.target.value as typeof sort);
            }}
          >
            <option value="date">Mới nhất</option>
            <option value="size">Dung lượng</option>
          </select>
          {(['grid', 'list'] as const).map((m) => (
            <button
              key={m}
              aria-pressed={view === m}
              className={
                control + ' aria-pressed:border-brand aria-pressed:text-brand'
              }
              onClick={() => setView(m)}
            >
              {m === 'grid' ? 'Lưới' : 'Danh sách'}
            </button>
          ))}
          <button
            className={control}
            onClick={() =>
              void client.invalidateQueries({ queryKey: ['artifacts'] })
            }
          >
            Làm mới
          </button>
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-panel px-base py-1 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-brand"
              disabled={busy || !count || pending || failed || metadataError}
              ref={(el) => {
                if (el)
                  el.indeterminate = picks.size > 0 && picks.size !== count;
              }}
              checked={!!count && picks.size === count}
              onChange={(e) =>
                e.target.checked ? void selectAll() : setPicks(new Map())
              }
            />
            Chọn toàn bộ {count} tệp theo bộ lọc (mọi trang)
          </label>
          {pager}
        </div>
        {loading && <p>Đang tải…</p>}
        {(failed || metadataError || error) && (
          <p role="alert" className="sticky top-0 z-20 bg-panel p-2 text-error">
            {error || 'Không tải được dữ liệu. Vui lòng làm mới.'}
          </p>
        )}
        {!loading && !failed && !pending && !filtered.length && (
          <p>Không có tệp phù hợp.</p>
        )}
        <ul className="space-y-base">
          {visible.map((g, i) => {
            const id = g.issue_id;
            const files = filtering ? matched[id] : details[i]?.data;
            const issue = issues.get(id);
            return (
              <li key={id}>
                {files?.length ? (
                  <IssueArtifactCard
                    filteredView={filtering}
                    issueId={id}
                    files={files}
                    issue={issue}
                    projectName={
                      issue
                        ? projects.projectsById.get(issue.project_id)?.name
                        : undefined
                    }
                    label={issue ? issue.simple_id + ' ' + issue.title : id}
                    view={view}
                    busy={busy}
                    picks={picks}
                    onToggle={onToggle}
                    onDelete={(items, label) => void remove(items, label)}
                    onOpenFile={(issueId, file, trigger) => {
                      returnFocus.current = trigger;
                      setSelection({ issueId, file, files });
                    }}
                  />
                ) : (
                  <p>
                    {details[i]?.isLoading
                      ? 'Đang tải…'
                      : 'Không tải được tệp. Vui lòng làm mới.'}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        {pages > 1 && pager}
        {(busy || picks.size > 0) && (
          <div className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand/60 bg-panel p-base text-sm shadow-lg">
            <span role="status">
              {progress ||
                `Đã chọn ${picks.size} tệp · ${size(Array.from(picks.values()).reduce((n, f) => n + f.size, 0))}`}
            </span>
            {!busy && (
              <div className="flex items-center gap-base">
                <button onClick={() => setPicks(new Map())}>Huỷ chọn</button>
                <button
                  className="rounded-md bg-error px-3 py-1.5 font-medium text-white"
                  onClick={() =>
                    void remove(
                      [...picks.values()],
                      'Các tệp đã chọn trên mọi trang'
                    )
                  }
                >
                  Xoá {picks.size} tệp
                </button>
              </div>
            )}
          </div>
        )}
        <ArtifactLightbox
          issueId={selection?.issueId ?? ''}
          selected={selection?.file ?? null}
          navigableFiles={selection?.files ?? []}
          returnFocus={returnFocus}
          setSelected={selectPreview}
        />
      </div>
    </main>
  );
}
