import { useState } from 'react';
import type { PluginView } from 'shared/types';
import { pluginsApi } from './pluginsApi';
import { errorText, type Notice } from './pluginNotice';
import { useTranslation } from 'react-i18next';
import { Switch } from '@vibe/ui/components/Switch';
import { useProjects } from '@/shared/hooks/useProjects';
import { SettingsCheckbox } from '../SettingsComponents';
import type { ScopePatch } from './pluginsApi';
import {
  UsersIcon,
  CaretDownIcon,
  KanbanIcon,
  PencilSimpleIcon,
} from '@phosphor-icons/react';

const ROLES = ['captain', 'crew'] as const;

export function PluginScopeEditor({
  plugin,
  onChanged,
  notify,
}: {
  plugin: PluginView;
  onChanged: () => Promise<void>;
  notify: (notice: Notice) => void;
}) {
  const { t } = useTranslation('settings');
  const { data: boards } = useProjects();
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState('');
  const items = [
    ...plugin.skills.map((scope) => ({ kind: 'Skill', scope })),
    ...plugin.mcp.map((scope) => ({ kind: 'MCP', scope })),
  ];
  const key = (entry: (typeof items)[number]) =>
    entry.kind + ' · ' + entry.scope.name;
  const current = items.find((item) => key(item) === selected) ?? items[0];
  if (!current) return null;
  const { scope, kind } = current;
  const name = scope.name;
  const id = plugin.name + '-' + kind + '-' + name;
  const mixed = items.some(({ scope: item }) =>
    [item.roles, item.boards].some((list, i) => {
      const other = i === 0 ? scope.roles : scope.boards;
      return (
        list.length !== other.length || list.some((v) => !other.includes(v))
      );
    })
  );
  const toggle = (list: string[], item: string, on: boolean) =>
    on ? [...list, item] : list.filter((v) => v !== item);
  async function onChange(patch: ScopePatch) {
    setBusy(true);
    try {
      await (kind === 'Skill' ? pluginsApi.updateSkill : pluginsApi.updateMcp)(
        plugin.name,
        name,
        patch
      );
      await onChanged();
    } catch (e) {
      notify({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }
  const chip =
    'inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary px-2 py-1 text-xs text-high hover:border-brand/50';
  return (
    <details className="group w-full min-w-0 text-xs">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-normal">
        <span>{t('settings.plugins.detail.scope')}</span>
        <span className={chip}>
          <UsersIcon size={14} />
          {mixed
            ? t('settings.plugins.detail.mixed')
            : scope.roles
                .map((r) => (r === 'captain' ? 'Captain' : 'Crew'))
                .join(' + ')}
          <CaretDownIcon className="group-open:rotate-180" />
        </span>
        {!mixed && (
          <>
            <span className="text-low">/</span>
            <span className={chip}>
              <KanbanIcon size={14} />
              {scope.boards.length
                ? scope.boards.length + ' board'
                : t('settings.plugins.detail.allBoards')}
              <CaretDownIcon className="group-open:rotate-180" />
            </span>
          </>
        )}
        <span className="plugin-extra ml-auto inline-flex items-center gap-1 text-2xs text-low">
          <PencilSimpleIcon />
          {t('settings.plugins.detail.editScope')}
        </span>
      </summary>
      <div className="mt-3 space-y-3">
        <div className="flex items-center gap-2">
          {items.length > 1 && (
            <select
              aria-label={t('settings.plugins.detail.scope')}
              disabled={busy}
              className="min-w-0 flex-1 rounded-md border border-border bg-primary p-2"
              value={key(current)}
              onChange={(e) => select(e.target.value)}
            >
              {items.map((item) => (
                <option key={key(item)}>{key(item)}</option>
              ))}
            </select>
          )}
          <Switch
            checked={scope.enabled}
            disabled={busy}
            aria-label={t('settings.plugins.detail.itemEnabled', { name })}
            onCheckedChange={(enabled) => onChange({ enabled })}
          />
          <span className="truncate">{items.length === 1 ? name : null}</span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <fieldset className="space-y-1 max-h-40 overflow-auto">
            <legend className="text-sm text-normal">
              {t('settings.plugins.detail.roles')}
            </legend>
            {ROLES.map((role) => (
              <SettingsCheckbox
                key={role}
                id={`${id}-role-${role}`}
                label={t(
                  role === 'captain'
                    ? 'settings.plugins.detail.rolesCaptain'
                    : 'settings.plugins.detail.rolesCrew'
                )}
                checked={scope.roles.includes(role)}
                disabled={
                  busy ||
                  (scope.roles.length === 1 && scope.roles.includes(role))
                }
                onChange={(on) =>
                  onChange({ roles: toggle(scope.roles, role, on) })
                }
              />
            ))}
          </fieldset>
          <fieldset className="space-y-1 max-h-40 overflow-auto">
            <legend className="text-sm text-normal">
              {t('settings.plugins.detail.boards')}
            </legend>
            {boards.map((board) => (
              <SettingsCheckbox
                key={board.id}
                id={`${id}-board-${board.id}`}
                label={board.name}
                checked={scope.boards.includes(board.id)}
                disabled={busy}
                onChange={(on) =>
                  onChange({ boards: toggle(scope.boards, board.id, on) })
                }
              />
            ))}
          </fieldset>
        </div>
      </div>
    </details>
  );
}
