import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@vibe/ui/components/Popover';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@vibe/ui/components/Switch';
import {
  AnchorIcon,
  UsersIcon,
  UsersThreeIcon,
  KanbanIcon,
  CaretDownIcon,
  FunnelIcon,
  MagnifyingGlassIcon,
  CheckIcon,
  CornersOutIcon,
} from '@phosphor-icons/react';
import type { PluginView } from 'shared/types';
import { useProjects } from '@/shared/hooks/useProjects';
import { pluginsApi } from './pluginsApi';
import { errorText, type Notice } from './pluginNotice';
import {
  boardOptions,
  sameSet,
  scopePatch,
  startDraft,
  type Draft,
} from './pluginScope';
import './plugin-scope.css';

type Resource = {
  kind: 'Skill' | 'MCP';
  scope: PluginView['skills'][number] | PluginView['mcp'][number];
};
const key = (item: Resource) => item.kind + ' · ' + item.scope.name;
const roleName = (roles: string[]) =>
  roles.includes('captain')
    ? roles.includes('crew')
      ? 'Captain + Crew'
      : 'Captain'
    : 'Crew';
const roles = [
  { value: ['captain'], Icon: AnchorIcon },
  { value: ['crew'], Icon: UsersIcon },
  { value: ['captain', 'crew'], Icon: UsersThreeIcon },
];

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
  const [selected, select] = useState('');
  const [editing, setEditing] = useState<{
    target: string;
    draft: Draft;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const items: Resource[] = [
    ...plugin.skills.map((scope) => ({ kind: 'Skill' as const, scope })),
    ...plugin.mcp.map((scope) => ({ kind: 'MCP' as const, scope })),
  ];
  const current = items.find((item) => key(item) === selected) ?? items[0];
  if (!current) return null;
  const { scope, kind } = current;
  const target = key(current);
  const draft = editing?.target === target ? editing.draft : null;
  function setDraft(next: Draft | null) {
    setEditing(next ? { target, draft: next } : null);
  }
  const mixed = items.some(
    ({ scope: other }) =>
      !sameSet(scope.roles, other.roles) ||
      !sameSet(scope.boards, other.boards) ||
      scope.enabled !== other.enabled
  );
  const state = draft ?? startDraft(scope);
  const patch = scopePatch(scope, state);
  const dirty = !patch || Object.keys(patch).length > 0;
  const boardLabel = state.custom
    ? t('settings.plugins.detail.boardCount', { count: state.boards.length })
    : t('settings.plugins.detail.allBoards');
  const summary = state.enabled
    ? roleName(state.roles) + ' · ' + boardLabel
    : t('settings.plugins.detail.inactive');
  function change(values: Partial<Draft>) {
    setDraft({ ...state, ...values });
  }
  function close() {
    setDraft(null);
  }
  async function apply() {
    if (!patch || !dirty || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const update =
        kind === 'Skill' ? pluginsApi.updateSkill : pluginsApi.updateMcp;
      await update(plugin.name, scope.name, patch);
      await onChanged();
      close();
    } catch (error) {
      notify({ kind: 'error', text: errorText(error) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap gap-2 items-center mt-1 text-xs text-low">
      <span className="sr-only">{t('settings.plugins.detail.scope')}</span>
      <Popover
        open={!!draft}
        onOpenChange={(open) => {
          if (!busy) setDraft(open ? startDraft(scope) : null);
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t('settings.plugins.detail.editScope')}
            className="inline-flex items-center gap-1.5 rounded text-low hover:text-high"
          >
            {scope.enabled ? (
              <>
                <UsersIcon size={14} />
                {roleName(scope.roles)} · <KanbanIcon size={14} />
                {scope.boards.length
                  ? t('settings.plugins.detail.boardCount', {
                      count: scope.boards.length,
                    })
                  : t('settings.plugins.detail.allBoards')}
              </>
            ) : (
              t('settings.plugins.detail.inactive')
            )}
            <CaretDownIcon size={12} />
          </button>
        </PopoverTrigger>
        {mixed && <span>{t('settings.plugins.detail.mixed')}</span>}
        <PopoverContent
          align="start"
          aria-label={t('settings.plugins.detail.scope')}
          className="plugin-scope max-h-[min(70dvh,var(--radix-popover-content-available-height))] w-[min(440px,90vw)] overflow-y-auto p-0 text-xs text-high"
        >
          <div className="scope-heading flex flex-wrap items-center gap-2 px-3.5 py-2.5">
            <CornersOutIcon aria-hidden size={16} />
            <strong className="font-semibold text-sm">
              {t('settings.plugins.detail.scope')}
            </strong>
            <span className="scope-slash text-low">/</span>
            {items.length === 1 ? (
              <span
                className="scope-resource min-w-0 flex-1 truncate text-normal"
                title={scope.name}
              >
                {scope.name}
              </span>
            ) : (
              <select
                className="scope-resource scope-input min-w-0 flex-1 px-2 py-1 text-normal"
                aria-label={t('settings.plugins.detail.resource')}
                value={key(current)}
                disabled={busy || dirty}
                onChange={(e) => {
                  const item = items.find((i) => key(i) === e.target.value);
                  if (item) {
                    select(key(item));
                    if (draft)
                      setEditing({
                        target: key(item),
                        draft: startDraft(item.scope),
                      });
                  }
                }}
              >
                {items.map((i) => (
                  <option key={key(i)}>{key(i)}</option>
                ))}
              </select>
            )}
            <Switch
              disabled={busy}
              checked={state.enabled}
              aria-label={t('settings.plugins.detail.itemEnabled', {
                name: scope.name,
              })}
              onCheckedChange={(enabled) => change({ enabled })}
            />
          </div>
          <fieldset
            disabled={busy}
            className="scope-divider min-w-0 space-y-3 p-3.5"
          >
            <div className="scope-row">
              <span>{t('settings.plugins.detail.roles')}</span>
              <div
                className="scope-options"
                role="group"
                aria-label={t('settings.plugins.detail.roles')}
              >
                {roles.map(({ value, Icon }) => (
                  <button
                    key={value.join()}
                    type="button"
                    aria-pressed={sameSet(value, state.roles)}
                    onClick={() => change({ roles: value })}
                  >
                    <Icon size={16} />
                    {value.length > 1
                      ? t('settings.plugins.detail.both')
                      : roleName(value)}
                  </button>
                ))}
              </div>
            </div>
            <div className="scope-row">
              <span>{t('settings.plugins.detail.boards')}</span>
              <div
                className="scope-options"
                role="group"
                aria-label={t('settings.plugins.detail.boards')}
              >
                <button
                  type="button"
                  aria-pressed={!state.custom}
                  onClick={() => change({ custom: false })}
                >
                  <KanbanIcon size={16} />
                  {t('settings.plugins.detail.allBoards')}
                </button>
                <button
                  type="button"
                  aria-pressed={state.custom}
                  onClick={() => change({ custom: true })}
                >
                  <FunnelIcon size={16} />
                  {t('settings.plugins.detail.chooseBoards')}
                </button>
              </div>
              {!state.custom && (
                <p className="text-xs text-low">
                  {t('settings.plugins.detail.allHint')}
                </p>
              )}
            </div>
            {state.custom && (
              <BoardPicker
                key={key(current)}
                ids={state.boards}
                onChange={(boards) => change({ boards })}
              />
            )}
          </fieldset>
          <div className="scope-divider flex flex-wrap items-center gap-2 px-3.5 py-2.5">
            <span
              role="status"
              className="mr-auto inline-flex items-center gap-1.5 text-normal"
            >
              {patch && <CheckIcon size={14} />}
              {patch ? summary : t('settings.plugins.detail.requireBoard')}
            </span>
            <button
              type="button"
              disabled={busy}
              className="scope-button"
              onClick={close}
            >
              {t('settings.plugins.detail.cancelScope')}
            </button>
            <button
              type="button"
              disabled={busy || !patch || !dirty}
              className="scope-button scope-apply"
              onClick={() => void apply()}
            >
              {busy
                ? t('settings.plugins.detail.saving')
                : t('settings.plugins.detail.applyScope')}
            </button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function BoardPicker({
  ids,
  onChange,
}: {
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation('settings');
  const { data, isLoading, isError } = useProjects();
  const [query, setQuery] = useState('');
  const options = boardOptions(data, ids);
  const filtered = options.filter((board) =>
    board.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="scope-input flex flex-1 min-w-32 items-center gap-2 px-2 text-low">
          <MagnifyingGlassIcon size={16} />
          <input
            type="search"
            className="min-w-0 flex-1 bg-transparent py-1.5 text-high outline-none placeholder:text-low"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('settings.plugins.detail.boardSearch')}
            placeholder={t('settings.plugins.detail.boardSearch')}
          />
        </label>
        <span className="text-low">
          {t('settings.plugins.detail.selectedBoards', {
            count: ids.length,
            total: options.length,
          })}
        </span>
        <button
          type="button"
          disabled={!ids.length}
          className="text-brand hover:underline disabled:opacity-50"
          onClick={() => onChange([])}
        >
          {t('settings.plugins.detail.clearBoards')}
        </button>
      </div>
      {isError && (
        <p role="alert" className="text-error">
          {t('settings.plugins.detail.boardError')}
        </p>
      )}
      {!filtered.length && !isError && (
        <p className="text-low">
          {isLoading
            ? t('settings.plugins.detail.loadingSettings')
            : t('settings.plugins.detail.noBoards')}
        </p>
      )}
      <div className="scope-list">
        {filtered.map(({ id, name }) => (
          <label key={id} title={name}>
            <input
              type="checkbox"
              checked={ids.includes(id)}
              onChange={(e) =>
                onChange(
                  e.target.checked ? [...ids, id] : ids.filter((v) => v !== id)
                )
              }
            />
            <span className="truncate">{name}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
