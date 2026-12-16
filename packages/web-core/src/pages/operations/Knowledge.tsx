import type { ProjectMemory } from 'shared/types';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowSquareOutIcon } from '@phosphor-icons/react';
import { memoriesApi, pipelinesApi } from '@/shared/lib/api';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useProjects } from '@/shared/hooks/useProjects';
import { composePipelineBlock } from '@/shared/lib/pipeline/cardPipeline';
import { cn } from '@/shared/lib/utils';
import {
  request,
  useSnapshot,
  useOperationsNavigation,
  usePreset,
  type Preset,
} from '@/shared/hooks/useOperations';
import {
  action,
  AlertBanner,
  Badge,
  Detail,
  Empty,
  line,
  Loading,
  mono,
  muted,
  Panel,
  primary,
  split,
  stack,
  SwitchToggle,
  Tabs,
} from './Elements';

export function MemoryHealth({ project }: { project?: string }) {
  const { data: projects } = useProjects();
  const nav = useAppNavigation();
  const go = useOperationsNavigation();
  const [mode, setMode] = useState(0);
  const [selected, setSelected] = useState('');

  const all = useSnapshot<
    Array<
      Pick<
        ProjectMemory,
        | 'id'
        | 'project_id'
        | 'slug'
        | 'inject_mode'
        | 'possibly_clipped'
        | 'source'
        | 'updated_at'
      > & { content?: string }
    >
  >('memories', !project);

  const page = useQuery({
    queryKey: ['memories', 'project-page', project],
    queryFn: () => memoriesApi.getProjectPage(project!),
    enabled: Boolean(project) && project !== 'global',
    refetchInterval: 15000,
  });

  const global = useQuery({
    queryKey: ['memories', 'global-list'],
    queryFn: () => memoriesApi.listGlobal({ status: 'active' }),
    enabled: project === 'global',
    refetchInterval: 15000,
  });

  const query = !project ? all : project === 'global' ? global : page;
  if (query.error || !query.data) return <Loading error={query.error} />;

  const memories = !project
    ? (all.data ?? [])
    : project !== 'global'
      ? [
          ...(page.data?.direct ?? []),
          ...(page.data?.inherited ?? []).map((m) => m.memory),
        ]
      : (global.data ?? []);

  const active = memories
    .filter((m) => !('status' in m) || m.status === 'active')
    .sort((a, b) => Number(b.possibly_clipped) - Number(a.possibly_clipped));
  const clipped = active.filter((m) => m.possibly_clipped);
  const always = active.filter((m) => m.inject_mode === 'always');
  const visible = [active, always, clipped][mode] ?? active;
  const current = visible.find((m) => m.id === selected) ?? visible[0];

  const resolved = page.data?.resolved;
  const budgetPct =
    resolved && resolved.budget_tokens > 0
      ? Math.min(
          100,
          Math.round(
            (resolved.estimated_always_tokens / resolved.budget_tokens) * 100
          )
        )
      : 0;
  const isBudgetOver = Boolean(
    resolved &&
      (resolved.estimated_always_tokens > resolved.budget_tokens ||
        resolved.overflow_always_slugs.length > 0)
  );

  return (
    <div className="space-y-5">
      <div className={line}>
        <label className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-high">Phạm vi:</span>
          <select
            aria-label="Phạm vi"
            value={project ?? ''}
            onChange={(e) => go('memory', e.target.value || undefined)}
            className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs text-high outline-none focus:border-brand"
          >
            <option value="">Tất cả phạm vi (Toàn máy)</option>
            <option value="global">Toàn cục (Global)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                Dự án: {p.name}
              </option>
            ))}
          </select>
        </label>

        {project && project !== 'global' && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={action}
              onClick={() => go('playbooks', project)}
            >
              Project Playbooks
            </button>
            <button
              type="button"
              className={action}
              onClick={() => nav.goToProjectMemories(project)}
            >
              <span>Quản lý bộ nhớ</span>
              <ArrowSquareOutIcon className="size-3.5" />
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
        <div className="rounded-xl border border-border bg-secondary/45 px-4 py-3">
          <div className={muted}>
            {!project
              ? 'Đang hoạt động'
              : project === 'global'
                ? 'Toàn cục'
                : 'Trực tiếp & kế thừa'}
          </div>
          <strong className="mt-1 block font-ibm-plex-mono text-lg font-semibold text-high">
            {active.length}
          </strong>
        </div>
        <div className="rounded-xl border border-border bg-secondary/45 px-4 py-3">
          <div className={muted}>Luôn nạp</div>
          <strong className="mt-1 block font-ibm-plex-mono text-lg font-semibold text-sky-300">
            {always.length}
          </strong>
        </div>
        <div className="rounded-xl border border-border bg-secondary/45 px-4 py-3">
          <div className={muted}>Nạp khi cần</div>
          <strong className="mt-1 block font-ibm-plex-mono text-lg font-semibold text-high">
            {active.length - always.length}
          </strong>
        </div>
        <div className="rounded-xl border border-border bg-secondary/45 px-4 py-3">
          <div className={muted}>Có thể bị cắt</div>
          <strong
            className={cn(
              'mt-1 block font-ibm-plex-mono text-lg font-semibold',
              clipped.length > 0 ? 'text-error' : 'text-emerald-300'
            )}
          >
            {clipped.length}
          </strong>
        </div>
      </div>

      {resolved && (
        <div className="space-y-2 rounded-2xl border border-border bg-secondary/40 p-4">
          <div className={line}>
            <span className="text-xs font-semibold text-high">
              Ngân sách Token Luôn nạp (Always-loaded budget)
            </span>
            <span
              className={cn(
                mono,
                'font-semibold',
                isBudgetOver ? 'text-error' : 'text-high'
              )}
            >
              {resolved.estimated_always_tokens.toLocaleString('vi-VN')} /{' '}
              {resolved.budget_tokens.toLocaleString('vi-VN')} token (
              {budgetPct}
              %)
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-primary">
            <div
              className={cn(
                'h-full rounded-full transition-all',
                isBudgetOver ? 'bg-error' : 'bg-brand'
              )}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          {isBudgetOver && (
            <AlertBanner tone="error">
              Ngân sách Luôn nạp đã vượt giới hạn cho phép
              {resolved.overflow_always_slugs.length > 0
                ? `: ${resolved.overflow_always_slugs.join(', ')}`
                : '.'}
            </AlertBanner>
          )}
        </div>
      )}

      <div className={split}>
        <Panel
          title="Danh sách bộ nhớ"
          tools={
            <Tabs
              items={[
                `Tất cả (${active.length})`,
                `Luôn nạp (${always.length})`,
                `Cần rà soát (${clipped.length})`,
              ]}
              value={mode}
              onChange={setMode}
            />
          }
        >
          {visible.map((m) => (
            <button
              key={m.id}
              type="button"
              className={cn(
                'flex w-full items-center justify-between gap-2 border-b border-border/70 p-3.5 text-left transition-colors hover:bg-secondary/60 last:border-b-0',
                current?.id === m.id && 'bg-brand/[0.08]'
              )}
              onClick={() => setSelected(m.id)}
            >
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block break-words font-ibm-plex-mono text-xs font-semibold text-high [overflow-wrap:anywhere]">
                  {m.slug}
                </span>
                <small className="block text-xs text-low">
                  {m.project_id
                    ? projects.find((p) => p.id === m.project_id)?.name
                    : 'Toàn cục'}
                </small>
              </span>
              <Badge
                tone={
                  m.possibly_clipped
                    ? 'error'
                    : m.inject_mode === 'always'
                      ? 'info'
                      : 'neutral'
                }
              >
                {m.possibly_clipped
                  ? 'Cần rà soát'
                  : m.inject_mode === 'always'
                    ? 'Luôn nạp'
                    : 'Khi cần'}
              </Badge>
            </button>
          ))}
          {!visible.length && <Empty>Không có bản ghi trong nhóm này.</Empty>}
        </Panel>

        {current && (
          <div className={stack}>
            <Panel
              title="Chi tiết bản ghi"
              tools={
                <Badge
                  tone={
                    current.possibly_clipped
                      ? 'warning'
                      : current.inject_mode === 'always'
                        ? 'info'
                        : 'neutral'
                  }
                >
                  {current.inject_mode === 'always' ? 'Luôn nạp' : 'Khi cần'}
                </Badge>
              }
            >
              <div className="border-b border-border/70 px-4 py-3 font-ibm-plex-mono text-sm font-semibold text-high break-words [overflow-wrap:anywhere]">
                {current.slug}
              </div>
              <Detail label="Phạm vi">
                {current.project_id
                  ? (projects.find((p) => p.id === current.project_id)?.name ??
                    current.project_id)
                  : 'Toàn cục'}
              </Detail>
              <Detail label="Nguồn">{current.source}</Detail>
              <Detail label="Cập nhật">
                {new Date(current.updated_at).toLocaleString()}
              </Detail>

              <div className="space-y-3 p-4">
                {current.possibly_clipped && (
                  <AlertBanner tone="warning">
                    Nội dung vượt ngưỡng độ dài và có thể đã bị cắt bớt. Đối
                    chiếu bản gốc trước khi dùng.
                  </AlertBanner>
                )}

                {resolved?.overflow_always_slugs.includes(current.slug) && (
                  <AlertBanner tone="error">
                    Bản ghi này nằm trong danh sách bị tràn khỏi ngân sách luôn
                    nạp.
                  </AlertBanner>
                )}

                {current.content !== undefined ? (
                  <div className="max-h-72 overflow-y-auto rounded-xl border border-border bg-secondary/40 p-3 text-xs leading-relaxed whitespace-pre-wrap break-words text-high">
                    {current.content}
                  </div>
                ) : (
                  <AlertBanner
                    tone="info"
                    actions={
                      <button
                        type="button"
                        className={action}
                        onClick={() =>
                          go('memory', current.project_id ?? 'global')
                        }
                      >
                        Xem trong phạm vi →
                      </button>
                    }
                  >
                    Chế độ xem toàn máy không tải nội dung chi tiết giữa các dự
                    án. Chọn phạm vi dự án để đọc đầy đủ.
                  </AlertBanner>
                )}
              </div>
            </Panel>

            <AlertBanner tone="info" title="Lưu ý khi giao việc">
              Ghi chú chỉ đóng vai trò ngữ cảnh tham khảo, không tự động cấp
              quyền thực thi hoặc thay đổi điều kiện nghiệm thu.
            </AlertBanner>
          </div>
        )}
      </div>
    </div>
  );
}

export function Playbooks({ project }: { project: string }) {
  const { projectsById } = useProjects();
  const client = useQueryClient();
  const saved = usePreset(project);
  const list = useQuery({
    queryKey: ['operations', 'pipelines'],
    queryFn: () => pipelinesApi.list(),
    refetchInterval: 15000,
  });
  const [draft, edit] = useState<Preset>();
  const [stage, inspect] = useState('');
  const save = useMutation({
    mutationFn: (p: Preset) =>
      request<Preset>('playbooks/' + encodeURIComponent(project), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(p),
      }),
    onSuccess: (p) => {
      client.setQueryData(['operations', 'playbooks/' + project], p);
      edit(undefined);
      void saved.refetch();
    },
    onError: () => void saved.refetch(),
  });

  if (saved.error || list.error || saved.isPending || !list.data)
    return <Loading error={saved.error || list.error} />;

  const pipes = list.data;
  if (!pipes.length)
    return <Empty>Chưa có pipeline. Tạo mẫu trong Settings → Pipeline.</Empty>;

  const initial = pipes.find((p) => p.id === 'basic') ?? pipes[0];
  const selection = draft ?? saved.data;
  const pipe = pipes.find((p) => p.id === selection?.pipeline) ?? initial;
  const current = pipe.stages.find((s) => s.id === stage) ?? pipe.stages[0];
  const defaults = pipe.stages
    .filter((s) => s.default_enabled)
    .map((s) => s.id);
  const ids = selection?.stages ?? defaults;
  const enabled = pipe.stages.filter((s) => ids.includes(s.id));
  const stale = Boolean(
    selection &&
      (selection.pipeline !== pipe.id || enabled.length !== ids.length)
  );
  const conflict = Boolean(
    draft && draft.revision !== (saved.data?.revision ?? null)
  );

  function change(pipeline: string, stages: string[]) {
    save.reset();
    edit({
      pipeline,
      stages,
      revision: selection?.revision ?? saved.data?.revision ?? null,
    });
  }

  return (
    <div className="space-y-5">
      <div className={line}>
        <div className="flex flex-wrap items-center gap-2.5">
          <strong className="text-base text-high">
            {projectsById.get(project)?.name ?? project}
          </strong>
          <Badge tone={draft ? 'warning' : saved.data ? 'success' : 'neutral'}>
            {draft
              ? 'Bản nháp chưa lưu'
              : saved.data
                ? 'Đã lưu'
                : 'Chưa áp dụng'}
          </Badge>
        </div>

        <label className="flex items-center gap-2 text-xs">
          <span className="text-low">Mẫu Pipeline:</span>
          <select
            aria-label="Pipeline"
            disabled={save.isPending}
            value={pipe.id}
            className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs text-high outline-none focus:border-brand"
            onChange={(e) => {
              const p = pipes.find((item) => item.id === e.target.value)!;
              inspect('');
              change(
                p.id,
                p.stages.filter((s) => s.default_enabled).map((s) => s.id)
              );
            }}
          >
            {pipes.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {conflict && (
        <AlertBanner tone="error">
          Playbook đã thay đổi ở cửa sổ khác. Hãy tải lại trước khi lưu đè.
        </AlertBanner>
      )}
      {stale && (
        <AlertBanner tone="error">
          Mẫu hoặc bước đã bị xóa trong cấu hình gốc. Hãy chọn lại mẫu hoặc khôi
          phục mặc định.
        </AlertBanner>
      )}

      <div className={split}>
        <Panel
          title={pipe.name}
          subtitle="Bật/tắt trực tiếp từng bước bằng công tắc bên phải hoặc nhấp để xem chi tiết"
          tools={
            <Badge tone="brand">
              {enabled.length} / {pipe.stages.length} bước bật
            </Badge>
          }
        >
          {pipe.stages.map((s, idx) => {
            const isOn = ids.includes(s.id);
            const isInspected = s.id === current?.id;
            return (
              <div
                key={s.id}
                className={cn(
                  'flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3 transition-colors last:border-b-0',
                  isInspected && 'bg-brand/[0.08]'
                )}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => inspect(s.id)}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-ibm-plex-mono text-xs text-low">
                      {idx + 1}.
                    </span>
                    <span
                      className={cn(
                        'truncate text-xs font-semibold',
                        isInspected ? 'text-brand' : 'text-high'
                      )}
                    >
                      {s.label}
                    </span>
                  </div>
                  <div className="mt-0.5 pl-5 font-ibm-plex-mono text-xs text-low">
                    {s.id}
                  </div>
                </button>

                <SwitchToggle
                  ariaLabel={`Bật/tắt ${s.label}`}
                  checked={isOn}
                  disabled={save.isPending || conflict || stale}
                  onChange={() =>
                    change(
                      pipe.id,
                      pipe.stages
                        .filter((item) =>
                          item.id === s.id
                            ? !ids.includes(item.id)
                            : ids.includes(item.id)
                        )
                        .map((item) => item.id)
                    )
                  }
                />
              </div>
            );
          })}
        </Panel>

        <div className={stack}>
          {current && (
            <Panel
              title={current.label}
              subtitle={`Nguồn: ${pipe.id}.toml · ID: ${current.id}`}
              tools={
                <Badge tone={ids.includes(current.id) ? 'success' : 'neutral'}>
                  {ids.includes(current.id) ? 'Đang bật' : 'Đang tắt'}
                </Badge>
              }
            >
              <div className="space-y-3 p-4">
                <p className="max-h-56 overflow-auto rounded-xl border border-border bg-secondary/40 p-3 text-xs leading-relaxed whitespace-pre-wrap break-words text-high">
                  {current.prompt_fragment}
                </p>
              </div>
            </Panel>
          )}

          <Panel
            title="Xem trước khối lệnh giao việc"
            subtitle="Chọn “Dùng playbook” khi tạo thẻ để áp dụng mẫu; việc lưu không sửa thẻ hiện có."
          >
            <div className="space-y-3 p-4">
              <pre className="max-h-56 overflow-auto rounded-xl border border-border bg-secondary/40 p-3 font-ibm-plex-mono text-xs whitespace-pre-wrap break-words text-low">
                {composePipelineBlock(pipe, ids, '')}
              </pre>
              <div className={line}>
                <button
                  type="button"
                  className={action}
                  disabled={save.isPending}
                  onClick={() => change(pipe.id, defaults)}
                >
                  Khôi phục mặc định
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  {draft && (
                    <button
                      type="button"
                      className={action}
                      disabled={save.isPending}
                      onClick={() => {
                        edit(undefined);
                        save.reset();
                      }}
                    >
                      Bỏ bản nháp
                    </button>
                  )}
                  <button
                    type="button"
                    className={primary}
                    disabled={
                      save.isPending ||
                      conflict ||
                      stale ||
                      !ids.length ||
                      (!draft && Boolean(saved.data))
                    }
                    onClick={() =>
                      save.mutate({
                        pipeline: pipe.id,
                        stages: ids,
                        revision: saved.data?.revision ?? null,
                      })
                    }
                  >
                    {save.isPending ? 'Đang lưu…' : 'Lưu playbook'}
                  </button>
                </div>
              </div>
              {save.error && (
                <AlertBanner tone="error">{save.error.message}</AlertBanner>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
