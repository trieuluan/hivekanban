import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
} from '@vibe/ui/components/DropdownMenu';
import './plugin-settings.css';
import {
  ArrowLeftIcon,
  TrashIcon,
  DotsThreeIcon,
  ArrowClockwiseIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@vibe/ui/components/Switch';

import { PluginScopeEditor } from './PluginScopeEditor';

export function PluginHeader({
  plugin,
  onBack,
  onToggle,
  onRemove,
  busy,
  latest,
  onUpgrade,
  checking,
  onCheck,
  ...scope
}: React.ComponentProps<typeof PluginScopeEditor> & {
  busy: boolean;
  checking: boolean;
  onCheck: () => void;
  latest?: string;
  onBack: () => void;
  onToggle: (enabled: boolean) => void;
  onUpgrade: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('settings');
  const icon =
    'grid size-7 shrink-0 place-items-center rounded-md border border-border text-normal hover:bg-secondary hover:text-high disabled:opacity-50';
  const packaged = !['mcp-single', 'skill-single'].includes(plugin.source);
  return (
    <header className="flex flex-wrap items-center gap-3 text-xs">
      <button
        type="button"
        className={icon}
        title={t('settings.plugins.detail.back')}
        onClick={onBack}
      >
        <ArrowLeftIcon size={16} />
        <span className="sr-only">{t('settings.plugins.detail.back')}</span>
      </button>
      <div className="flex flex-1 min-w-0 flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-40">
          <div className="flex items-baseline gap-2">
            <h3
              className="truncate text-base font-semibold text-high"
              title={plugin.name + ' · ' + plugin.source}
            >
              {plugin.name}
            </h3>
            {packaged && (
              <span className="rounded bg-secondary px-1.5 font-mono text-xs text-low">
                {plugin.version}
              </span>
            )}
          </div>
          <PluginScopeEditor
            key={plugin.name + plugin.asset_hash}
            plugin={plugin}
            {...scope}
          />
        </div>
        <div className="flex items-center gap-2">
          {packaged && (
            <button
              type="button"
              disabled={checking || busy}
              onClick={latest ? onUpgrade : onCheck}
              className={
                'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-medium disabled:opacity-50 ' +
                (latest
                  ? 'border-brand/40 text-brand bg-brand/10 hover:bg-brand/20'
                  : 'border-border text-normal hover:bg-secondary')
              }
            >
              <ArrowClockwiseIcon
                size={14}
                className={checking || busy ? 'animate-spin' : ''}
              />
              {checking
                ? t('settings.plugins.checking')
                : latest
                  ? t('settings.plugins.upgrade', { tag: latest })
                  : t('settings.plugins.checkUpdate')}
            </button>
          )}
          <Switch
            disabled={busy}
            checked={plugin.enabled}
            aria-label={t('settings.plugins.toggleAria', { name: plugin.name })}
            onCheckedChange={onToggle}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title={t('settings.plugins.pluginActions')}
                aria-label={t('settings.plugins.pluginActions')}
                className={icon}
                disabled={busy}
              >
                <DotsThreeIcon size={18} weight="bold" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {packaged && (
                <DropdownMenuItem disabled={checking} onSelect={onCheck}>
                  <ArrowClockwiseIcon size={15} />
                  {t('settings.plugins.checkUpdate')}
                </DropdownMenuItem>
              )}
              <div className="max-w-64 break-all px-2 py-1 text-xs text-low">
                {packaged
                  ? (plugin.tag || plugin.commit ? 'Git · ' : 'Local · ') +
                    plugin.source
                  : plugin.source === 'skill-single'
                    ? 'Skill'
                    : 'MCP · ' + plugin.mcp[0]?.transport}
              </div>
              <DropdownMenuItem className="text-error" onSelect={onRemove}>
                <TrashIcon size={15} />
                {t('settings.plugins.remove')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
