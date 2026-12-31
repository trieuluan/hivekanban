import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SlidersHorizontalIcon, SparkleIcon } from '@phosphor-icons/react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@vibe/ui/components/Popover';
import type { Config, SuggestionProvider } from 'shared/types';
import { ErrorDialog } from '@vibe/ui/components/ErrorDialog';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';
import { SettingsSwitch } from '@/shared/dialogs/settings/settings/SettingsComponents';
import { cn } from '@/shared/lib/utils';

export function ChatSuggestionQuickToggle({
  hideNextPrompt = false,
  disabled = false,
}: {
  hideNextPrompt?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation('settings');
  const { config, updateAndSaveConfig } = useUserSystem();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  if (!config) return null;

  const active =
    (!hideNextPrompt && config.next_prompt) || config.chat_suggestions;

  const providerNameMap: Record<SuggestionProvider, string> = {
    local: t('settings.chat.suggestions.providerLocal'),
    router: 'HiveRouter',
    ollama: 'Ollama',
    openai: 'OpenAI Compatible',
    claude: 'Claude Code CLI',
    codex: 'Codex CLI',
    gemini: 'Gemini CLI',
  };

  const savePreference = async (updates: Partial<Config>) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (!(await updateAndSaveConfig(updates)))
        void ErrorDialog.show({
          title: t('common:error'),
          message: t('common:errors.generic'),
        });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const openChatSettings = () => {
    setOpen(false);
    void SettingsDialog.show({ initialSection: 'chat' });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={t('settings.chat.quickToggle.tooltip')}
          title={t('settings.chat.quickToggle.tooltip')}
          className={cn(
            'inline-flex h-cta shrink-0 whitespace-nowrap items-center justify-center gap-1.5 rounded-sm border px-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50',
            active
              ? 'border-border bg-primary/80 text-high hover:border-brand/50 hover:bg-secondary'
              : 'border-transparent bg-transparent text-low hover:border-border hover:bg-secondary hover:text-normal'
          )}
        >
          <SparkleIcon
            className={cn(
              'size-3.5 shrink-0',
              active ? 'text-brand' : 'text-current'
            )}
            weight={active ? 'fill' : 'regular'}
          />
          <span className="hidden @[520px]:inline whitespace-nowrap">
            {t('settings.chat.quickToggle.label')}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-3">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-high">
              <SparkleIcon className="size-3.5 text-brand" weight="fill" />
              <span>{t('settings.chat.suggestions.title')}</span>
            </span>
            <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-low">
              {t('settings.chat.quickToggle.headerSource', {
                source: providerNameMap[config.suggestion_provider],
              })}
            </span>
          </div>

          <div className="space-y-1">
            {!hideNextPrompt && (
              <SettingsSwitch
                id="quick-next-prompt"
                compact
                label={t('settings.chat.suggestions.nextLabel')}
                checked={config.next_prompt}
                disabled={saving}
                onChange={(next_prompt) => {
                  void savePreference({ next_prompt });
                }}
              />
            )}
            <SettingsSwitch
              id="quick-chat-suggestions"
              compact
              label={t('settings.chat.suggestions.inlineLabel')}
              checked={config.chat_suggestions}
              disabled={saving}
              onChange={(chat_suggestions) => {
                void savePreference({ chat_suggestions });
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2">
            <span className="text-2xs text-low">Tab · → · Esc</span>
            <button
              type="button"
              onClick={openChatSettings}
              className="inline-flex items-center gap-1 rounded-sm border border-border bg-secondary px-2 py-1 text-2xs font-medium text-high transition-colors hover:bg-panel"
            >
              <SlidersHorizontalIcon className="size-3" />
              <span>{t('settings.chat.quickToggle.openSettings')}</span>
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
