import type { ProjectMemory } from 'shared/types';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { memoriesApi, pipelinesApi } from '@/shared/lib/api';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useProjects } from '@/shared/hooks/useProjects';
import { composePipelineBlock } from '@/shared/lib/pipeline/cardPipeline';
import {
  request,
  useSnapshot,
  useOperationsNavigation,
  usePreset,
  type Preset,
} from '@/shared/hooks/useOperations';
import {
  line,
  action,
  primary,
  split,
  stack,
  choice,
  mono,
  muted,
  Badge,
  Panel,
  Stats,
  Detail,
  Loading,
  Empty,
  Tabs,
} from './Elements';

export function MemoryHealth({ project }: { project?: string }) {
  const { data: projects } = useProjects();
  const nav = useAppNavigation(),
    go = useOperationsNavigation();
  const [mode, setMode] = useState(0),
    [selected, setSelected] = useState('');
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
    enabled: !!project && project !== 'global',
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
  const visible = [active, always, clipped][mode];
  const current = visible.find((m) => m.id === selected) ?? visible[0];
  return (
    <>
      <div className={line}>
        <select
          aria-label="Phạm vi"
          value={project ?? ''}
          onChange={(e) => go('memory', e.target.value || undefined)}
          className="bg-secondary border rounded-md p-2"
        >
          <option value="">Tất cả phạm vi</option>
          <option value="global">Toàn cục</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {project && project !== 'global' && (
          <div className="flex gap-2">
            <button className={action} onClick={() => go('playbooks', project)}>
              Project Playbooks
            </button>
            <button
              className={action}
              onClick={() => nav.goToProjectMemories(project)}
            >
              Quản lý bộ nhớ
            </button>
          </div>
        )}
      </div>
      <Stats
        items={[
          [
            !project
              ? 'Đang dùng'
              : project === 'global'
                ? 'Toàn cục'
                : 'Trực tiếp và kế thừa',
            active.length,
          ],
          ['Luôn nạp', always.length],
          ['Khi cần', active.length - always.length],
          ['Có thể bị cắt', clipped.length],
        ]}
      />
      <div className={split}>
        <Panel
          title="Bộ nhớ"
          tools={
            <Tabs
              items={['Tất cả', 'Luôn nạp', 'Cần rà soát']}
              value={mode}
              onChange={setMode}
            />
          }
        >
          {visible.map((m) => (
            <button
              key={m.id}
              className={choice(current?.id === m.id)}
              onClick={() => setSelected(m.id)}
            >
              <span className="min-w-0 break-all">
                <span className={mono}>{m.slug}</span>
                <small className="block text-low">
                  {m.project_id
                    ? projects.find((p) => p.id === m.project_id)?.name
                    : 'Toàn cục'}
                </small>
              </span>
              <Badge>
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
            <Panel title="Chi tiết bộ nhớ">
              <div className="p-4 break-all text-high">{current.slug}</div>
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
              <Detail label="Cách nạp">
                {current.inject_mode === 'always' ? 'Luôn nạp' : 'Khi cần'}
              </Detail>
              {current.possibly_clipped && (
                <p className="p-4 bg-brand/10 text-brand">
                  Nội dung có thể bị cắt. Đối chiếu bản gốc trước khi dùng.
                </p>
              )}
              <div className="p-4 whitespace-pre-wrap break-words">
                {current.content ?? (
                  <button
                    className={action}
                    onClick={() => go('memory', current.project_id ?? 'global')}
                  >
                    Xem trong phạm vi
                  </button>
                )}
              </div>
              {page.data && (
                <>
                  <Detail label="Token luôn nạp ước tính">
                    {page.data.resolved.estimated_always_tokens} /{' '}
                    {page.data.resolved.budget_tokens}
                  </Detail>
                  {page.data.resolved.overflow_always_slugs.includes(
                    current.slug
                  ) && <Empty>Vượt ngân sách ngữ cảnh luôn nạp.</Empty>}
                </>
              )}
            </Panel>
            <Panel title="Khi giao việc">
              <Empty>
                Ghi chú là ngữ cảnh tham khảo. Nội dung không tự cấp quyền hoặc
                thêm điều kiện nghiệm thu.
              </Empty>
            </Panel>
          </div>
        )}
      </div>
    </>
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
  const stale =
    selection &&
    (selection.pipeline !== pipe.id || enabled.length !== ids.length);
  const conflict = draft && draft.revision !== (saved.data?.revision ?? null);
  function change(pipeline: string, stages: string[]) {
    save.reset();
    edit({
      pipeline,
      stages,
      revision: selection?.revision ?? saved.data?.revision ?? null,
    });
  }
  return (
    <>
      <div className={line}>
        <div className="flex items-center gap-2">
          <b>{projectsById.get(project)?.name}</b>
          <Badge>
            {draft ? 'Bản nháp' : saved.data ? 'Đã lưu' : 'Chưa áp dụng'}
          </Badge>
        </div>
        <select
          aria-label="Pipeline"
          disabled={save.isPending}
          value={pipe.id}
          className="bg-secondary border p-2 rounded-md"
          onChange={(e) => {
            const p = pipes.find((p) => p.id === e.target.value)!;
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
      </div>
      {conflict && (
        <p role="alert">
          Playbook đã thay đổi ở cửa sổ khác. Tải lại trước khi lưu.
        </p>
      )}
      {stale && (
        <p role="alert">
          Mẫu hoặc bước đã bị xóa. Chọn lại mẫu hoặc khôi phục mặc định.
        </p>
      )}
      <Panel
        title="Các bước đã bật"
        tools={
          <Badge>
            {enabled.length} / {pipe.stages.length}
          </Badge>
        }
      >
        <div className="flex gap-2 p-4 flex-wrap">
          {enabled.map((s) => (
            <button
              key={s.id}
              className={s.id === current?.id ? primary : action}
              onClick={() => inspect(s.id)}
            >
              {s.id}
            </button>
          ))}
          {!enabled.length && 'Chưa chọn bước nào.'}
        </div>
      </Panel>
      <div className={split}>
        <Panel title={pipe.name}>
          {pipe.stages.map((s) => (
            <button
              key={s.id}
              className={choice(s.id === current?.id)}
              onClick={() => inspect(s.id)}
            >
              {s.label}
              <Badge>{ids.includes(s.id) ? 'Đang bật' : 'Tắt'}</Badge>
            </button>
          ))}
        </Panel>
        <div className={stack}>
          {current && (
            <Panel title={current.id}>
              <div className="space-y-3 p-4">
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={ids.includes(current.id)}
                    disabled={save.isPending || !!conflict || !!stale}
                    onChange={() =>
                      change(
                        pipe.id,
                        pipe.stages
                          .filter((s) =>
                            s.id === current.id
                              ? !ids.includes(s.id)
                              : ids.includes(s.id)
                          )
                          .map((s) => s.id)
                      )
                    }
                  />
                  Bật bước này
                </label>
                <p className="whitespace-pre-wrap break-words max-h-48 overflow-auto">
                  {current.prompt_fragment}
                </p>
                <div className={muted}>Nguồn · {pipe.id}.toml</div>
              </div>
            </Panel>
          )}
          <Panel title="Xem trước giao việc">
            <div className="p-4 space-y-3">
              <p>
                Chọn “Dùng playbook” khi tạo thẻ để áp dụng mẫu. Việc lưu không
                sửa thẻ hiện tại hoặc cấp quyền thực thi.
              </p>
              <details>
                <summary className="cursor-pointer text-brand">
                  Xem nội dung
                </summary>
                <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words">
                  {composePipelineBlock(pipe, ids, '')}
                </pre>
              </details>
              <div className={line}>
                <button
                  className={action}
                  disabled={save.isPending}
                  onClick={() => change(pipe.id, defaults)}
                >
                  Khôi phục mặc định
                </button>
                {draft && (
                  <button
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
                  className={primary}
                  disabled={
                    save.isPending ||
                    !!conflict ||
                    !!stale ||
                    !ids.length ||
                    (!draft && !!saved.data)
                  }
                  onClick={() =>
                    save.mutate({
                      pipeline: pipe.id,
                      stages: ids,
                      revision: saved.data?.revision ?? null,
                    })
                  }
                >
                  Lưu playbook
                </button>
              </div>
              {save.error && <p role="alert">{save.error.message}</p>}
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
