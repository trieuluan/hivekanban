import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowClockwiseIcon,
  ArrowLeftIcon,
  CaretRightIcon,
  PulseIcon,
  TerminalIcon,
} from '@phosphor-icons/react';
import { FinishedCleanupDialog } from '@/shared/dialogs/FinishedCleanupDialog';
import { useMcpProcesses, type McpGroup } from '@/shared/hooks/useMcpProcesses';
import {
  McpStop,
  McpStatus,
  McpDetails,
  elapsed,
} from '@/shared/components/McpGroups';
import { action, Panel, AlertBanner, Tabs, Empty } from './Elements';
const states = ['all', 'idle', 'active', 'unknown'] as const;
export function McpResources({
  projectId,
  workspace,
}: {
  projectId?: string;
  workspace?: string;
}) {
  const { t } = useTranslation('common');
  const manager = useMcpProcesses();
  const { groups, query } = manager;
  const [project, setProject] = useState(projectId ?? '');
  const [filter, setFilter] = useState(0);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(workspace);
  const projects = new Map(
    groups
      .filter((g) => g.project)
      .map((g) => [g.project!, g.name ?? g.project!])
  );
  const matches = groups.filter(
    (g) =>
      (!project || g.project === project) &&
      [
        g.issue,
        g.branch,
        g.name,
        g.launcher,
        g.child,
        g.supervised ? 'stdio MCP' : 'CodeMap MCP npm node',
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase())
  );
  const visible = matches.filter((g) => !filter || g.state === states[filter]);
  const rows = new Map<string, McpGroup[]>();
  for (const g of visible) {
    const key = g.workspace + g.state + String(g.supervised);
    const items = rows.get(key) ?? [];
    items.push(g);
    rows.set(key, items);
  }
  const check = () => void query.refetch();
  const input =
    'min-w-0 rounded-lg border border-border bg-primary px-2.5 py-1.5 text-xs text-normal';
  return (
    <div className="space-y-4">
      <AlertBanner
        tone="info"
        title={t('mcp.rule')}
        actions={
          <button
            type="button"
            className={action}
            onClick={async () => {
              await FinishedCleanupDialog.show({
                projectId: project || null,
                projectName: projects.get(project),
                fromResources: true,
              });
              check();
            }}
          >
            <ArrowLeftIcon />
            {t('mcp.cleanup')}
          </button>
        }
      >
        {t('mcp.noDelete')}
      </AlertBanner>
      <Panel
        title={
          <span className="flex items-center gap-2">
            <PulseIcon />
            {t('mcp.title')}
          </span>
        }
        subtitle={t('mcp.summary', {
          workspaces: new Set(visible.map((g) => g.workspace)).size,
          groups: visible.length,
          count: visible.length * 2,
        })}
        tools={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={manager.busy}
              onClick={check}
              className={action}
            >
              <ArrowClockwiseIcon />
              {t('mcp.refresh')}
            </button>
            <McpStop manager={manager} groups={visible} bulk />
          </div>
        }
      >
        {manager.message && (
          <p role="status" className="px-4 py-2 text-xs text-high">
            {manager.message}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
          <Tabs
            items={states.map(
              (s, index) =>
                t('mcp.' + s) +
                ' (' +
                matches.filter((g) => !index || g.state === s).length +
                ')'
            )}
            value={filter}
            onChange={setFilter}
          />
          <div className="flex min-w-0 flex-wrap gap-2">
            <select
              className={input}
              aria-label={t('cleanup.allProjects')}
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">{t('cleanup.allProjects')}</option>
              {project && !projects.has(project) && (
                <option value={project}>{t('mcp.current')}</option>
              )}
              {Array.from(projects).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <input
              type="search"
              placeholder={t('mcp.search')}
              aria-label={t('mcp.search')}
              className={input}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-normal">
            <thead className="bg-secondary text-low">
              <tr>
                {[
                  'workspace',
                  'server',
                  'groups',
                  'age',
                  'state',
                  'actions',
                ].map((key, index) => (
                  <th
                    key={key}
                    className={
                      'px-3 py-2 font-medium ' +
                      (index === 2
                        ? 'hidden sm:table-cell'
                        : index === 1 || index === 3
                          ? 'hidden md:table-cell'
                          : '')
                    }
                  >
                    {t('mcp.columns.' + key)}
                  </th>
                ))}
              </tr>
            </thead>
            {Array.from(rows)
              .sort(
                ([, a], [, b]) =>
                  Number(b[0].workspace === workspace) -
                  Number(a[0].workspace === workspace)
              )
              .map(([key, items]) => {
                const g = items[0],
                  expanded = open === key || open === g.workspace;
                const toggle = () => setOpen(expanded ? undefined : key);
                return (
                  <tbody key={key} className="border-t border-border">
                    <tr className="hover:bg-secondary/60">
                      <td className="p-2 sm:p-3">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          className="flex items-center gap-2 text-left"
                          onClick={toggle}
                        >
                          <CaretRightIcon
                            className={expanded ? 'rotate-90' : ''}
                          />
                          <span>
                            <strong className="block whitespace-nowrap font-mono text-high">
                              {g.issue ?? g.branch}
                            </strong>
                            <span className="block max-w-24 truncate md:max-w-48">
                              {g.name}
                            </span>
                          </span>
                        </button>
                      </td>
                      <td className="hidden p-3 md:table-cell">
                        <TerminalIcon className="mr-1 inline" />
                        {g.supervised ? 'MCP stdio' : 'CodeMap MCP'}
                      </td>
                      <td className="hidden p-3 sm:table-cell">
                        {items.length}
                      </td>
                      <td className="hidden p-3 md:table-cell">
                        {elapsed(Math.min(...items.map((x) => x.started)))}
                      </td>
                      <td className="p-2 sm:p-3">
                        <McpStatus state={g.state} />
                      </td>
                      <td className="p-2 sm:p-3">
                        {g.state === 'idle' ? (
                          <McpStop groups={items} manager={manager} />
                        ) : (
                          <button
                            type="button"
                            onClick={toggle}
                            className={action}
                          >
                            {t(expanded ? 'mcp.collapse' : 'mcp.details')}
                          </button>
                        )}
                      </td>
                    </tr>
                    {expanded && (
                      <tr>
                        <td
                          colSpan={6}
                          className="border-t border-dashed border-border bg-secondary/50 px-6 py-3"
                        >
                          <McpDetails groups={items} />
                          <code className="break-all text-low">{g.branch}</code>
                        </td>
                      </tr>
                    )}
                  </tbody>
                );
              })}
          </table>
        </div>
        {!visible.length && (
          <Empty>
            {t(
              query.isError
                ? 'mcp.error'
                : query.isFetching
                  ? 'mcp.scanning'
                  : query.data?.supported
                    ? 'mcp.empty'
                    : 'mcp.unsupported'
            )}
          </Empty>
        )}
        <p className="border-t border-border px-4 py-3 text-xs text-low">
          {t('mcp.hint')}
        </p>
      </Panel>
    </div>
  );
}
