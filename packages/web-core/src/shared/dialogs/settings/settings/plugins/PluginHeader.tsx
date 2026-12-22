import './plugin-settings.css';
import { ArrowLeftIcon, TrashIcon, HardDriveIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@vibe/ui/components/Switch';
import { PluginAvatar } from './PluginAvatar';
import { PluginScopeEditor } from './PluginScopeEditor';

export function PluginHeader({
  plugin,
  onBack,
  onToggle,
  onRemove,
  busy,
  latest,
  onUpgrade,
  ...scope
}: React.ComponentProps<typeof PluginScopeEditor> & {
  busy: boolean;
  latest?: string;
  onBack: () => void;
  onToggle: (enabled: boolean) => void;
  onUpgrade: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('settings');
  const icon =
    'grid size-7 shrink-0 place-items-center rounded-md border border-border text-normal hover:bg-secondary hover:text-high disabled:opacity-50';
  const source =
    plugin.source === 'mcp-single'
      ? (plugin.mcp[0]?.transport === 'http' ? 'HTTP' : 'stdio') + ' · MCP'
      : plugin.source;
  return (
    <header className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            className={icon}
            aria-label={t('settings.plugins.detail.back')}
            title={t('settings.plugins.detail.back')}
            onClick={onBack}
          >
            <ArrowLeftIcon size={16} />
          </button>
          <PluginAvatar
            name={plugin.name}
            source={plugin.source}
            size="sm"
            priority
          />
          <h3
            title={plugin.name}
            className="truncate text-sm font-semibold text-high"
          >
            {plugin.name}
          </h3>
          {plugin.source !== 'mcp-single' && (
            <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-2xs text-normal">
              {plugin.tag || plugin.commit?.slice(0, 8) || plugin.version}
            </span>
          )}
          <span
            className="plugin-extra inline-flex max-w-[24%] rounded border border-border bg-secondary px-1.5 py-0.5 shrink-0 items-center gap-1 text-2xs text-low"
            title={[source, plugin.tag, plugin.commit]
              .filter(Boolean)
              .join(' · ')}
          >
            <HardDriveIcon className="shrink-0" size={13} />
            <span className="truncate">{source}</span>
          </span>{' '}
        </div>
        <div className="flex items-center gap-2">
          {latest && (
            <button
              type="button"
              disabled={busy}
              onClick={onUpgrade}
              className="text-brand"
            >
              {t('settings.plugins.upgrade', { tag: latest })}
            </button>
          )}
          <span className="plugin-extra text-normal">
            {plugin.enabled
              ? t('settings.plugins.detail.active')
              : t('settings.plugins.detail.inactive')}
          </span>
          <Switch
            disabled={busy}
            checked={plugin.enabled}
            aria-label={t('settings.plugins.toggleAria', { name: plugin.name })}
            onCheckedChange={onToggle}
          />
          <button
            type="button"
            disabled={busy}
            className={icon + ' hover:text-error'}
            aria-label={t('settings.plugins.remove')}
            title={t('settings.plugins.remove')}
            onClick={onRemove}
          >
            <TrashIcon size={15} />
          </button>
        </div>
      </div>
      {plugin.skills.length + plugin.mcp.length > 0 && (
        <div className="plugin-well flex items-center justify-between gap-2 px-2 py-1">
          <PluginScopeEditor plugin={plugin} {...scope} />
        </div>
      )}
    </header>
  );
}
