import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  Boxes,
  FolderOpen,
  HardDrive,
  Radar,
  Route,
  Settings,
  X,
} from 'lucide-react';
import {
  useSnapshot,
  useOperationsNavigation,
  type Board,
} from '@/shared/hooks/useOperations';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { nineRouterApi, handleApiResponse } from '@/shared/lib/api';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';

import { GraphicsSelect } from '../GraphicsSelect';

export const modules = [
  ['Mission', Radar],
  ['Spaces', Boxes],
  ['Artifacts', FolderOpen],
  ['Resources', HardDrive],
  ['Router', Route],
  ['Settings', Settings],
] as const;

type Inventory = {
  rows: {
    id: string;
    running: boolean;
    project_name: string | null;
    issue: string | null;
    status: string | null;
  }[];
};
type Summary = { issue_id: string; count: number; total: number };
export function Hub({
  index,
  board,
  close,
  labels,
  toggle,
  radio,
}: {
  index: number;
  board?: Board;
  close: () => void;
  labels: boolean;
  toggle: () => void;
  radio: (project: string, id: string) => void;
}) {
  const [title, Icon] = modules[index];
  const nav = useAppNavigation(),
    go = useOperationsNavigation(),
    navigate = useNavigate();
  const { activeWorkspaces } = useWorkspaceContext();
  const [query, search] = useState('');
  const inventory = useSnapshot<Inventory>('resources', index === 3);
  const router = useQuery({
    queryKey: ['galaxy', 'router'],
    queryFn: () => nineRouterApi.getStatus(),
    enabled: index === 4,
    refetchInterval: 15000,
  });
  const artifacts = useQuery({
    queryKey: ['artifacts', 'summary'],
    queryFn: async () =>
      handleApiResponse<Summary[]>(
        await makeLocalApiRequest('/api/artifacts/summary')
      ),
    enabled: index === 2,
    staleTime: 30000,
  });
  const status = [undefined, undefined, artifacts, inventory, router][index];
  const match = (s: string) =>
    s.toLowerCase().includes(query.trim().toLowerCase());
  const cards = board?.cards ?? [];
  const projects = new Map(board?.projects.map((p) => [p.id, p.name]));
  const jobs = new Map(
    cards.flatMap(
      (c) =>
        board?.reviews[c.id]?.attention?.workspaces.map(
          (id) => [id, c] as const
        ) ?? []
    )
  );
  const names = new Map(
    activeWorkspaces.map((w) => [w.id, w.name || w.branch])
  );
  const spaces = activeWorkspaces.filter((w) =>
    match([w.name, w.branch, jobs.get(w.id)?.simple_id].join(' '))
  );
  const missions = cards.filter((c) =>
    match([c.simple_id, c.title, projects.get(c.project)].join(' '))
  );
  return (
    <aside className="g2-panel" aria-label={title}>
      <header>
        <Icon size={20} />
        <strong>{title}</strong>
        <button aria-label="Đóng" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {index < 2 && (
        <input
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder={'Tìm trong ' + title}
          aria-label={'Tìm trong ' + title}
        />
      )}
      <div className="g2-list">
        {status?.isLoading ? (
          <p>Đang tải…</p>
        ) : status?.isError ? (
          <button onClick={() => void status.refetch()}>
            Không tải được · Thử lại
          </button>
        ) : null}
        {index === 0 &&
          missions.map((c) => (
            <button
              key={c.id}
              onClick={() => nav.goToProjectIssue(c.project, c.id)}
            >
              <small>
                {projects.get(c.project)} · {c.simple_id} ·{' '}
                {board?.reviews[c.id]?.attention?.group === 'decision'
                  ? 'Cần duyệt'
                  : c.status}
              </small>
              {c.title}
            </button>
          ))}
        {index === 1 &&
          spaces.slice(0, 80).map((w) => {
            const c = jobs.get(w.id);
            return (
              <div key={w.id}>
                <button onClick={() => nav.goToWorkspace(w.id)}>
                  <small>
                    {w.hasPendingApproval
                      ? 'Cần duyệt'
                      : w.isRunning
                        ? 'Đang chạy'
                        : 'Nhàn rỗi'}{' '}
                    · {w.branch}
                  </small>
                  {w.name || c?.simple_id || w.id}
                </button>
                {c && (
                  <button onClick={() => radio(c.project, w.id)}>Radio</button>
                )}
              </div>
            );
          })}
        {index === 2 && artifacts.data && (
          <>
            <strong>
              {artifacts.data.reduce((n, a) => n + a.count, 0)} tệp ·{' '}
              {artifacts.data.length} card
            </strong>
            {artifacts.data.slice(0, 40).map((a) => {
              const c = cards.find((c) => c.id === a.issue_id);
              return (
                <button
                  key={a.issue_id}
                  onClick={() =>
                    c
                      ? nav.goToProjectIssue(c.project, c.id)
                      : void navigate({ to: '/artifacts' })
                  }
                >
                  <small>
                    {a.count} tệp · {(a.total / 1024).toFixed(1)} KB
                  </small>
                  {c
                    ? c.simple_id + ' · ' + c.title
                    : 'Card ' + a.issue_id.slice(0, 8)}
                </button>
              );
            })}
          </>
        )}
        {index === 3 && inventory.data && (
          <>
            <strong>
              {inventory.data.rows.filter((w) => w.running).length} đang chạy ·{' '}
              {inventory.data.rows.length} workspace
            </strong>
            {inventory.data.rows.slice(0, 60).map((w) => (
              <button key={w.id} onClick={() => nav.goToWorkspace(w.id)}>
                <small>
                  {w.project_name || 'Workspace'} ·{' '}
                  {w.running ? 'Đang chạy' : w.status || 'Nhàn rỗi'}
                </small>
                {names.get(w.id) || w.issue || w.id.slice(0, 8)}
              </button>
            ))}
          </>
        )}
        {index === 4 && router.data && (
          <>
            <strong>HiveRouter · {router.data.state}</strong>
            <p>{router.data.base_url}</p>
            <button onClick={() => void router.refetch()}>
              Cập nhật trạng thái
            </button>
          </>
        )}
        {index === 5 && (
          <>
            <GraphicsSelect />
            <button aria-pressed={labels} onClick={toggle}>
              {labels ? 'Ẩn' : 'Hiện'} tên module trên trạm
            </button>
          </>
        )}
      </div>
      <button
        className="g2-main"
        onClick={() =>
          [
            () => go('mission'),
            () => nav.goToWorkspaces(),
            () => void navigate({ to: '/artifacts' }),
            () => go('resources'),
            () => nav.goToRouter(),
            () => void SettingsDialog.show(),
          ][index]()
        }
      >
        Mở {title} ↗
      </button>
    </aside>
  );
}
