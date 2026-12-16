import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { cloneDeep, isEqual, merge } from 'lodash';
import { CheckCircleIcon, SpinnerIcon } from '@phosphor-icons/react';
import type { Config, SendMessageShortcut } from 'shared/types';
import { getModifierKey } from '@/shared/lib/platform';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { cn } from '@/shared/lib/utils';
import {
  ChatSuggestionSettings,
  validSuggestionSettings,
} from './ChatSuggestionSettings';
import { SettingsCard, SettingsSaveBar } from './SettingsComponents';
import { useSettingsDirty } from './SettingsDirtyContext';

export function ChatSettingsSection() {
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();
  const { setDirty: setContextDirty } = useSettingsDirty();
  const { config, loading, updateAndSaveConfig } = useUserSystem();

  const [draft, setDraft] = useState<Config | null>(() =>
    config ? cloneDeep(config) : null
  );
  const [suggestionKey, setSuggestionKey] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!config) return;
    if (!dirty) {
      setDraft(cloneDeep(config));
    }
  }, [config, dirty]);

  const hasUnsavedChanges = useMemo(() => {
    if (!draft || !config) return false;
    return suggestionKey !== null || !isEqual(draft, config);
  }, [draft, config, suggestionKey]);

  useEffect(() => {
    setContextDirty('chat', hasUnsavedChanges);
    return () => setContextDirty('chat', false);
  }, [hasUnsavedChanges, setContextDirty]);

  const updateDraft = useCallback(
    (patch: Partial<Config>) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next = merge({}, prev, patch);
        if (!isEqual(next, config)) {
          setDirty(true);
        }
        return next;
      });
    },
    [config]
  );

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      if (suggestionKey !== null && draft.suggestion_provider === 'openai') {
        const response = await fetch('/api/chat-suggestions/key', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base_url: draft.suggestion_base_url,
            key: suggestionKey,
          }),
        });
        if (!response.ok || !(await response.json()).data) {
          throw new Error('Could not save credential');
        }
        setSuggestionKey(null);
        await queryClient.invalidateQueries({
          queryKey: ['chat-suggestions', 'key-status'],
        });
      }
      await updateAndSaveConfig(draft);
      setDirty(false);
    } catch (err) {
      setError(t('settings.chat.save.error'));
      console.error('Error saving chat settings:', err);
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    setSuggestionKey(null);
    setError(null);
    if (!config) return;
    setDraft(cloneDeep(config));
    setDirty(false);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-8">
        <SpinnerIcon
          className="size-icon-lg animate-spin text-brand"
          weight="bold"
        />
        <span className="text-normal">{t('settings.general.loading')}</span>
      </div>
    );
  }

  if (!config || !draft) {
    return (
      <div className="py-8">
        <div className="rounded-sm border border-error/50 bg-error/10 p-4 text-error">
          {t('settings.general.loadError')}
        </div>
      </div>
    );
  }

  const shortcutOptions: {
    value: SendMessageShortcut;
    title: string;
    description: string;
  }[] = [
    {
      value: 'ModifierEnter',
      title: `${getModifierKey()}+Enter`,
      description: t('settings.chat.shortcut.modifierDesc'),
    },
    {
      value: 'Enter',
      title: t('settings.chat.shortcut.enterTitle'),
      description: t('settings.chat.shortcut.enterDesc'),
    },
  ];

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded-sm border border-error/50 bg-error/10 p-3 text-sm text-error"
        >
          {error}
        </div>
      )}

      {/* Send Message Shortcut */}
      <SettingsCard
        title={t('settings.chat.shortcut.title')}
        description={t('settings.chat.shortcut.description')}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {shortcutOptions.map((opt) => {
            const active = draft.send_message_shortcut === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() =>
                  updateDraft({ send_message_shortcut: opt.value })
                }
                className={cn(
                  'flex flex-col items-start gap-1.5 rounded-sm border p-3 text-left transition-colors',
                  active
                    ? 'border-brand bg-brand/10 text-high'
                    : 'border-border bg-panel/60 text-normal hover:bg-secondary'
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <kbd className="rounded border border-border bg-secondary px-2 py-0.5 font-mono text-xs font-semibold text-high">
                    {opt.title}
                  </kbd>
                  {active && (
                    <CheckCircleIcon
                      className="size-4 shrink-0 text-brand"
                      weight="fill"
                    />
                  )}
                </div>
                <p className="text-xs leading-relaxed text-low">
                  {opt.description}
                </p>
              </button>
            );
          })}
        </div>
      </SettingsCard>

      {/* Prompt Suggestions */}
      <SettingsCard
        title={t('settings.chat.suggestions.title')}
        description={t('settings.chat.suggestions.description')}
      >
        <ChatSuggestionSettings
          draft={draft}
          update={updateDraft}
          apiKey={suggestionKey}
          setKey={setSuggestionKey}
        />
      </SettingsCard>

      <SettingsSaveBar
        show={hasUnsavedChanges}
        saving={saving}
        saveDisabled={
          !!(suggestionKey && !suggestionKey.trim()) ||
          !validSuggestionSettings(draft)
        }
        onSave={handleSave}
        onDiscard={handleDiscard}
      />
    </div>
  );
}
