import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { Config, SuggestionProvider } from 'shared/types';
import { nineRouterApi } from '@/shared/lib/api';
import {
  SettingsCheckbox,
  SettingsField,
  SettingsSelect,
  SettingsInput,
} from './SettingsComponents';

type Props = {
  draft: Config;
  update: (patch: Partial<Config>) => void;
  apiKey: string | null;
  setKey: (key: string | null) => void;
};

export function validSuggestionSettings(d: Config) {
  if (!d.chat_suggestions && !d.next_prompt) return true;
  const provider = d.suggestion_provider;
  if (provider === 'local') return true;
  if (
    d.suggestion_model.trim().startsWith('-') ||
    /\s/.test(d.suggestion_model.trim()) ||
    d.suggestion_model.length > 160
  )
    return false;
  if (provider === 'openai') {
    try {
      const u = new URL(d.suggestion_base_url);
      if (
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        !(
          u.protocol === 'https:' ||
          (u.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
        )
      )
        return false;
    } catch {
      return false;
    }
  }
  return (
    !['openai', 'ollama'].includes(provider) || !!d.suggestion_model.trim()
  );
}

export function ChatSuggestionSettings({
  draft: d,
  update,
  apiKey,
  setKey,
}: Props) {
  const { t } = useTranslation('settings', {
    keyPrefix: 'settings.general.messageInput',
  });
  const enabled = d.chat_suggestions || d.next_prompt;
  const p = d.suggestion_provider;
  const cli = ['claude', 'codex', 'gemini'].includes(p);
  const { data } = useQuery({
    queryKey: ['router', 'status', 'for-selector'],
    queryFn: () => nineRouterApi.getStatus(),
    enabled: enabled && p === 'router',
    staleTime: 60000,
    retry: false,
  });
  const labels: Record<SuggestionProvider, string> = {
    local: t('local'),
    router: 'HiveRouter',
    openai: 'OpenAI Compatible',
    ollama: 'Ollama',
    claude: 'Claude Code CLI',
    codex: 'Codex CLI',
    gemini: 'Gemini CLI',
  };
  const models = {
    router: [...Object.values(d.nine_router.roles), ...(data?.combos ?? [])],
    openai: ['gpt-4.1-mini', 'gpt-4o-mini'],
    ollama: ['llama3.2', 'qwen3:4b'],
    claude: ['haiku', 'sonnet', 'opus'],
    gemini: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    codex: ['gpt-5-mini', 'gpt-5.1-codex-mini'],
    local: [],
  }[p];
  const inputClass =
    'w-full bg-secondary border rounded-sm px-base py-half text-sm text-high';
  return (
    <div className="space-y-4 border-t pt-4">
      <SettingsCheckbox
        id="next-prompt"
        label={t('next')}
        description={t('nextHelp')}
        checked={d.next_prompt}
        onChange={(next_prompt) => update({ next_prompt })}
      />
      <SettingsCheckbox
        id="chat-suggestions"
        label={t('suggestions')}
        description={t('suggestionHelp')}
        checked={d.chat_suggestions}
        onChange={(chat_suggestions) => update({ chat_suggestions })}
      />
      {enabled && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <SettingsField label={t('provider')}>
              <SettingsSelect
                value={p}
                options={(Object.keys(labels) as SuggestionProvider[]).map(
                  (value) => ({ value, label: labels[value] })
                )}
                onChange={(value) => {
                  if (value !== p) {
                    setKey(null);
                    update({
                      suggestion_provider: value,
                      suggestion_model: '',
                      suggestion_base_url:
                        value === 'openai' ? 'https://api.openai.com/v1' : '',
                    });
                  }
                }}
              />
            </SettingsField>
            {p !== 'local' && (
              <SettingsField label={t('model')}>
                <input
                  aria-label={t('model')}
                  className={inputClass}
                  list="chat-suggestion-models"
                  value={d.suggestion_model}
                  placeholder={
                    p === 'router'
                      ? d.nine_router.roles.fast || t('modelRequired')
                      : cli
                        ? t('modelDefault')
                        : t('modelRequired')
                  }
                  onChange={(e) => update({ suggestion_model: e.target.value })}
                />
                <datalist id="chat-suggestion-models">
                  {[...new Set(models)].map(
                    (m) => m && <option value={m} key={m} />
                  )}
                </datalist>
              </SettingsField>
            )}
            {d.chat_suggestions && (
              <SettingsField label={t('suggestionDelay')}>
                <SettingsSelect
                  disabled={cli}
                  value={cli ? '1000' : String(d.chat_suggestion_delay_ms)}
                  options={(cli ? [1000] : [400, 500, 600]).map((ms) => ({
                    label: ms + ' ms',
                    value: String(ms),
                  }))}
                  onChange={(v) =>
                    update({ chat_suggestion_delay_ms: Number(v) })
                  }
                />
              </SettingsField>
            )}
            <SettingsField label={t('length')}>
              <SettingsSelect
                value={d.suggestion_long ? 'long' : 'short'}
                options={[
                  { value: 'short', label: t('short') },
                  { value: 'long', label: t('long') },
                ]}
                onChange={(v) => update({ suggestion_long: v === 'long' })}
              />
            </SettingsField>
          </div>
          {p === 'openai' && (
            <>
              <SettingsField label="Base URL">
                <SettingsInput
                  ariaLabel="Base URL"
                  value={d.suggestion_base_url}
                  onChange={(suggestion_base_url) => {
                    setKey(null);
                    update({ suggestion_base_url });
                  }}
                />
              </SettingsField>
              <SettingsField label="API key" description={t('keyHelp')}>
                <input
                  className={inputClass}
                  aria-label="API key"
                  type="password"
                  autoComplete="new-password"
                  disabled={apiKey === ''}
                  value={apiKey ?? ''}
                  onChange={(e) => setKey(e.target.value || null)}
                />
              </SettingsField>
              <SettingsCheckbox
                id="forget-suggestion-key"
                label={t('removeKey')}
                checked={apiKey === ''}
                onChange={(v) => setKey(v ? '' : null)}
              />
            </>
          )}
          {p !== 'local' && (
            <>
              <SettingsCheckbox
                id="local-first"
                checked={!d.suggestion_ai_first}
                label={t('localFirst')}
                onChange={(v) => update({ suggestion_ai_first: !v })}
              />
              <p className="text-sm text-low">
                {t('suggestionPrivacy')} {cli && t('cliHelp')}{' '}
                {p === 'gemini' && t('geminiHelp')}
              </p>
            </>
          )}
          {p === 'router' &&
            !d.suggestion_model.trim() &&
            !d.nine_router.roles.fast && (
              <p className="text-sm text-low">{t('suggestionNoModel')}</p>
            )}
          {!validSuggestionSettings(d) && (
            <p className="text-sm text-error">{t('invalid')}</p>
          )}
          <p className="text-sm text-low">{t('keys')}</p>
        </>
      )}
    </div>
  );
}
