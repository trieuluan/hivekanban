import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  CheckCircleIcon,
  KeyIcon,
  LightningIcon,
  ShieldCheckIcon,
  SpinnerIcon,
  TrashIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import type { Config, SuggestionProvider } from 'shared/types';
import { nineRouterApi } from '@/shared/lib/api';
import { cn } from '@/shared/lib/utils';
import {
  SettingsField,
  SettingsInput,
  SettingsSelect,
  SettingsSwitch,
} from './SettingsComponents';

interface KeyStatus {
  has_key: boolean;
  bound_base_url: string | null;
  matches_current_url: boolean;
}

interface TestResult {
  ok: boolean;
  latency_ms: number;
  sample: string | null;
  resolved_model: string | null;
  error: string | null;
}

type Props = {
  draft: Config;
  update: (patch: Partial<Config>) => void;
  apiKey: string | null;
  setKey: (key: string | null) => void;
};

export function isCliProvider(provider: SuggestionProvider): boolean {
  return provider === 'claude' || provider === 'codex' || provider === 'gemini';
}

export function validSuggestionSettings(d: Config) {
  if (!d.chat_suggestions && !d.next_prompt) return true;
  const provider = d.suggestion_provider;
  if (provider === 'local') return true;
  if (
    d.suggestion_model.trim().startsWith('-') ||
    /\s/.test(d.suggestion_model.trim()) ||
    d.suggestion_model.length > 160
  ) {
    return false;
  }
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
      ) {
        return false;
      }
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
  const { t, i18n } = useTranslation('settings');
  const queryClient = useQueryClient();
  const isVi = (i18n.resolvedLanguage ?? i18n.language).startsWith('vi');
  const enabled = d.chat_suggestions || d.next_prompt;
  const p = d.suggestion_provider;
  const cli = isCliProvider(p);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [removingKey, setRemovingKey] = useState(false);

  const { data: routerStatus } = useQuery({
    queryKey: ['router', 'status', 'for-selector'],
    queryFn: () => nineRouterApi.getStatus(),
    enabled: enabled && p === 'router',
    staleTime: 60000,
    retry: false,
  });

  const { data: keyStatus } = useQuery<KeyStatus>({
    queryKey: ['chat-suggestions', 'key-status'],
    queryFn: async () => {
      const response = await fetch('/api/chat-suggestions/key-status');
      if (!response.ok) {
        return {
          has_key: false,
          bound_base_url: null,
          matches_current_url: false,
        };
      }
      const payload = await response.json();
      return payload.data as KeyStatus;
    },
    staleTime: 10000,
    retry: false,
  });

  const providerLabels: Record<SuggestionProvider, string> = {
    local: t('settings.chat.suggestions.providerLocal'),
    router: 'HiveRouter',
    ollama: 'Ollama',
    openai: 'OpenAI Compatible',
    claude: 'Claude Code CLI',
    codex: 'Codex CLI',
    gemini: 'Gemini CLI',
  };

  const providerSpeedBadges: Record<
    SuggestionProvider,
    { text: string; tone: 'neutral' | 'fast' | 'slow' }
  > = {
    local: {
      text: t('settings.chat.suggestions.speedInstant'),
      tone: 'fast',
    },
    router: {
      text: t('settings.chat.suggestions.speedFast'),
      tone: 'fast',
    },
    ollama: {
      text: t('settings.chat.suggestions.speedOllama'),
      tone: 'neutral',
    },
    openai: {
      text: t('settings.chat.suggestions.speedCloud'),
      tone: 'neutral',
    },
    claude: {
      text: t('settings.chat.suggestions.speedCli'),
      tone: 'slow',
    },
    codex: {
      text: t('settings.chat.suggestions.speedCli'),
      tone: 'slow',
    },
    gemini: {
      text: t('settings.chat.suggestions.speedCli'),
      tone: 'slow',
    },
  };

  const models = {
    router: [
      ...Object.values(d.nine_router.roles),
      ...(routerStatus?.combos ?? []),
    ],
    openai: ['gpt-4.1-mini', 'gpt-4o-mini'],
    ollama: ['llama3.2', 'qwen3:4b'],
    claude: ['haiku', 'sonnet', 'opus'],
    gemini: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    codex: ['gpt-5-mini', 'gpt-5.1-codex-mini'],
    local: [],
  }[p];

  const normalizedDraftUrl = d.suggestion_base_url.trim().replace(/\/+$/, '');
  const matchesDraftUrl =
    !!keyStatus?.has_key &&
    !!keyStatus.bound_base_url &&
    keyStatus.bound_base_url.replace(/\/+$/, '') === normalizedDraftUrl;

  const handleRemoveKeyNow = async () => {
    setRemovingKey(true);
    try {
      const response = await fetch('/api/chat-suggestions/key', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_url: '', key: '' }),
      });
      if (response.ok) {
        setKey(null);
        await queryClient.invalidateQueries({
          queryKey: ['chat-suggestions', 'key-status'],
        });
      }
    } finally {
      setRemovingKey(false);
    }
  };

  const handleTestProvider = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const response = await fetch('/api/chat-suggestions/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: d.suggestion_provider,
          model: d.suggestion_model,
          base_url: d.suggestion_base_url,
          api_key: apiKey?.trim() ? apiKey.trim() : null,
          vi: isVi,
        }),
      });
      if (!response.ok) {
        setTestResult({
          ok: false,
          latency_ms: 0,
          sample: null,
          resolved_model: null,
          error: `HTTP ${response.status}`,
        });
        return;
      }
      const payload = await response.json();
      setTestResult(payload.data as TestResult);
    } catch (err) {
      setTestResult({
        ok: false,
        latency_ms: 0,
        sample: null,
        resolved_model: null,
        error: String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const inputClass =
    'w-full bg-secondary border border-border rounded-sm px-base py-half text-sm text-high focus:outline-none focus:ring-1 focus:ring-brand';

  const badgeInfo = providerSpeedBadges[p];

  return (
    <div className="space-y-4">
      {/* Always-visible reassurance & shortcut legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-secondary/40 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs text-normal">
          <ShieldCheckIcon
            className="size-4 shrink-0 text-success"
            weight="fill"
          />
          <span>{t('settings.chat.suggestions.reassurance')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-low">
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-2xs text-high">
              Tab
            </kbd>
            <span>{t('settings.chat.suggestions.keysTab')}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-2xs text-high">
              →
            </kbd>
            <span>{t('settings.chat.suggestions.keysRight')}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-2xs text-high">
              Esc
            </kbd>
            <span>{t('settings.chat.suggestions.keysEsc')}</span>
          </span>
        </div>
      </div>

      {/* Mode toggles */}
      <div className="space-y-2.5">
        <SettingsSwitch
          id="next-prompt"
          label={t('settings.chat.suggestions.nextLabel')}
          description={t('settings.chat.suggestions.nextDesc')}
          checked={d.next_prompt}
          onChange={(next_prompt) => update({ next_prompt })}
        />
        <SettingsSwitch
          id="chat-suggestions"
          label={t('settings.chat.suggestions.inlineLabel')}
          description={t('settings.chat.suggestions.inlineDesc')}
          checked={d.chat_suggestions}
          onChange={(chat_suggestions) => update({ chat_suggestions })}
        />
      </div>

      {/* Orphaned API key cleanup prompt even when suggestions off or non-openai selected */}
      {keyStatus?.has_key && p !== 'openai' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-secondary/40 px-3 py-2 text-xs text-low">
          <span className="flex items-center gap-1.5">
            <KeyIcon className="size-3.5 shrink-0 text-normal" />
            <span>
              {t('settings.chat.suggestions.keyOrphaned', {
                url: keyStatus.bound_base_url ?? '',
              })}
            </span>
          </span>
          <button
            type="button"
            disabled={removingKey}
            onClick={handleRemoveKeyNow}
            className="inline-flex items-center gap-1 rounded border border-border bg-panel px-2 py-1 text-2xs font-medium text-error hover:bg-secondary disabled:opacity-50"
          >
            <TrashIcon className="size-3" />
            <span>{t('settings.chat.suggestions.removeKeyNow')}</span>
          </button>
        </div>
      )}

      {enabled && (
        <div className="space-y-4 rounded-sm border border-border bg-panel/40 p-3.5">
          {/* Provider + Speed badge + Model */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SettingsField
              label={t('settings.chat.suggestions.provider')}
              description={
                <span
                  className={cn(
                    'inline-flex items-center rounded px-1.5 py-0.5 text-2xs font-medium',
                    badgeInfo.tone === 'fast'
                      ? 'bg-success/15 text-success'
                      : badgeInfo.tone === 'slow'
                        ? 'bg-warning/15 text-warning'
                        : 'bg-secondary text-normal'
                  )}
                >
                  {badgeInfo.text}
                </span>
              }
            >
              <SettingsSelect
                value={p}
                options={(
                  Object.keys(providerLabels) as SuggestionProvider[]
                ).map((value) => ({ value, label: providerLabels[value] }))}
                onChange={(value) => {
                  if (value !== p) {
                    setKey(null);
                    setTestResult(null);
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
              <SettingsField label={t('settings.chat.suggestions.model')}>
                <input
                  aria-label={t('settings.chat.suggestions.model')}
                  className={inputClass}
                  list="chat-suggestion-models"
                  value={d.suggestion_model}
                  placeholder={
                    p === 'router'
                      ? d.nine_router.roles.fast ||
                        t('settings.chat.suggestions.modelRequired')
                      : cli
                        ? t('settings.chat.suggestions.modelDefault')
                        : t('settings.chat.suggestions.modelRequired')
                  }
                  onChange={(e) => {
                    setTestResult(null);
                    update({ suggestion_model: e.target.value });
                  }}
                />
                <datalist id="chat-suggestion-models">
                  {[...new Set(models)].map(
                    (m) => m && <option value={m} key={m} />
                  )}
                </datalist>
              </SettingsField>
            )}
          </div>

          {p === 'claude' && d.next_prompt && !d.suggestion_model.trim() && (
            <p className="text-xs text-low">
              {t('settings.chat.suggestions.nativeClaude')}
            </p>
          )}

          {/* CLI Latency Warning when inline typing is enabled */}
          {cli && d.chat_suggestions && (
            <div className="flex items-start gap-2 rounded-sm border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              <WarningCircleIcon
                className="mt-0.5 size-4 shrink-0"
                weight="fill"
              />
              <span>{t('settings.chat.suggestions.cliWarning')}</span>
            </div>
          )}

          {/* Explicit Strategy Segmented Control */}
          {p !== 'local' && (
            <SettingsField label={t('settings.chat.suggestions.priorityLabel')}>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => update({ suggestion_ai_first: false })}
                  className={cn(
                    'flex flex-col items-start gap-0.5 rounded-sm border px-3 py-2 text-left transition-colors',
                    !d.suggestion_ai_first
                      ? 'border-brand bg-brand/10 text-high'
                      : 'border-border bg-secondary/40 text-normal hover:bg-secondary'
                  )}
                >
                  <span className="text-xs font-semibold">
                    {t('settings.chat.suggestions.priorityLocalFirst')}
                  </span>
                  <span className="text-2xs text-low">
                    {t('settings.chat.suggestions.priorityLocalFirstDesc')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => update({ suggestion_ai_first: true })}
                  className={cn(
                    'flex flex-col items-start gap-0.5 rounded-sm border px-3 py-2 text-left transition-colors',
                    d.suggestion_ai_first
                      ? 'border-brand bg-brand/10 text-high'
                      : 'border-border bg-secondary/40 text-normal hover:bg-secondary'
                  )}
                >
                  <span className="text-xs font-semibold">
                    {t('settings.chat.suggestions.priorityAiFirst')}
                  </span>
                  <span className="text-2xs text-low">
                    {t('settings.chat.suggestions.priorityAiFirstDesc')}
                  </span>
                </button>
              </div>
            </SettingsField>
          )}

          {/* Delay & Length */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {d.chat_suggestions && (
              <SettingsField label={t('settings.chat.suggestions.delay')}>
                <SettingsSelect
                  disabled={cli}
                  value={cli ? '1000' : String(d.chat_suggestion_delay_ms)}
                  options={(cli ? [1000] : [400, 500, 600]).map((ms) => ({
                    label: `${ms} ms`,
                    value: String(ms),
                  }))}
                  onChange={(v) =>
                    update({ chat_suggestion_delay_ms: Number(v) })
                  }
                />
              </SettingsField>
            )}
            <SettingsField label={t('settings.chat.suggestions.length')}>
              <SettingsSelect
                value={d.suggestion_long ? 'long' : 'short'}
                options={[
                  {
                    value: 'short',
                    label: t('settings.chat.suggestions.short'),
                  },
                  { value: 'long', label: t('settings.chat.suggestions.long') },
                ]}
                onChange={(v) => update({ suggestion_long: v === 'long' })}
              />
            </SettingsField>
          </div>

          {/* OpenAI Base URL + API Key Status */}
          {p === 'openai' && (
            <div className="space-y-3 border-t border-border/60 pt-3">
              <SettingsField label={t('settings.chat.suggestions.baseUrl')}>
                <SettingsInput
                  ariaLabel={t('settings.chat.suggestions.baseUrl')}
                  value={d.suggestion_base_url}
                  onChange={(suggestion_base_url) => {
                    setKey(null);
                    setTestResult(null);
                    update({ suggestion_base_url });
                  }}
                />
              </SettingsField>

              <SettingsField
                label={t('settings.chat.suggestions.apiKey')}
                description={t('settings.chat.suggestions.keyHelp')}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-secondary/40 px-2.5 py-1.5 text-xs">
                    {keyStatus?.has_key ? (
                      matchesDraftUrl ? (
                        <span className="flex items-center gap-1.5 text-success">
                          <CheckCircleIcon
                            className="size-3.5 shrink-0"
                            weight="fill"
                          />
                          <span>
                            {t('settings.chat.suggestions.keySavedMatching', {
                              url: keyStatus.bound_base_url ?? '',
                            })}
                          </span>
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5 text-warning">
                          <WarningCircleIcon
                            className="size-3.5 shrink-0"
                            weight="fill"
                          />
                          <span>
                            {t('settings.chat.suggestions.keySavedDifferent', {
                              url: keyStatus.bound_base_url ?? '',
                            })}
                          </span>
                        </span>
                      )
                    ) : (
                      <span className="flex items-center gap-1.5 text-low">
                        <KeyIcon className="size-3.5 shrink-0" />
                        <span>
                          {t('settings.chat.suggestions.keyNoneSaved')}
                        </span>
                      </span>
                    )}

                    {keyStatus?.has_key && (
                      <button
                        type="button"
                        disabled={removingKey}
                        onClick={handleRemoveKeyNow}
                        className="inline-flex items-center gap-1 rounded border border-border bg-panel px-2 py-0.5 text-2xs font-medium text-error hover:bg-secondary disabled:opacity-50"
                      >
                        <TrashIcon className="size-3" />
                        <span>
                          {t('settings.chat.suggestions.removeKeyNow')}
                        </span>
                      </button>
                    )}
                  </div>

                  <input
                    className={inputClass}
                    aria-label={t('settings.chat.suggestions.apiKey')}
                    type="password"
                    autoComplete="new-password"
                    value={apiKey ?? ''}
                    placeholder={
                      matchesDraftUrl ? '••••••••••••••••' : 'sk-...'
                    }
                    onChange={(e) => {
                      setTestResult(null);
                      setKey(e.target.value || null);
                    }}
                  />
                </div>
              </SettingsField>
            </div>
          )}

          {/* Router / Validation hints & privacy */}
          {p === 'router' &&
            !d.suggestion_model.trim() &&
            !d.nine_router.roles.fast && (
              <p className="text-xs text-warning">
                {t('settings.chat.suggestions.routerNoFast')}
              </p>
            )}

          {!validSuggestionSettings(d) && (
            <p className="text-xs text-error">
              {t('settings.chat.suggestions.invalid')}
            </p>
          )}

          {p !== 'local' && (
            <p className="text-xs leading-relaxed text-low">
              {t('settings.chat.suggestions.privacy')}{' '}
              {cli && t('settings.chat.suggestions.cliHelp')}{' '}
              {p === 'gemini' && t('settings.chat.suggestions.geminiHelp')}
            </p>
          )}

          {/* Connection Test Action + Live Output */}
          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={testing || !validSuggestionSettings(d)}
                onClick={handleTestProvider}
                className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-high transition-colors hover:bg-panel disabled:cursor-not-allowed disabled:opacity-50"
              >
                {testing ? (
                  <SpinnerIcon className="size-3.5 animate-spin text-brand" />
                ) : (
                  <LightningIcon
                    className="size-3.5 text-brand"
                    weight="fill"
                  />
                )}
                <span>
                  {testing
                    ? t('settings.chat.suggestions.testingButton')
                    : t('settings.chat.suggestions.testButton')}
                </span>
              </button>
            </div>

            {testResult && (
              <div
                className={cn(
                  'rounded-sm border px-3 py-2 text-xs',
                  testResult.ok
                    ? 'border-success/40 bg-success/10 text-high'
                    : 'border-error/40 bg-error/10 text-error'
                )}
              >
                {testResult.ok ? (
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-success">
                      <CheckCircleIcon
                        className="size-3.5 shrink-0"
                        weight="fill"
                      />
                      <span>
                        {t('settings.chat.suggestions.testOk', {
                          latency: testResult.latency_ms,
                          model: testResult.resolved_model ?? p,
                        })}
                      </span>
                    </div>
                    {testResult.sample && (
                      <div className="font-mono text-2xs text-normal">
                        {isVi ? 'Kiểm tra' : 'Check the'}
                        <span className="text-low">{testResult.sample}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <WarningCircleIcon
                      className="mt-0.5 size-3.5 shrink-0"
                      weight="fill"
                    />
                    <span>
                      {t('settings.chat.suggestions.testError')}{' '}
                      {testResult.error}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
