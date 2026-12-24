import {
  displayBudget,
  parseBudget,
  units,
  type BudgetDraft,
} from './tokenBudget';
import { CaptainPromptWarning } from './CaptainPromptWarning';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isEqual } from 'lodash';
import { CaptainProfileFields } from '../../orchestrator/CaptainProfileFields';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import {
  profileModel,
  launchPolicyKey,
} from '../../orchestrator/captainProfile';
import {
  SpawnOrchestratorDialog,
  orchestratorExecutorsKey,
} from '../../orchestrator/SpawnOrchestratorDialog';
import { workspacesApi } from '@/shared/lib/api';
import { PlayIcon } from '@phosphor-icons/react';
import { BaseCodingAgent, type ExecutorProfileId } from 'shared/types';
import { getAgentName } from '@/shared/components/AgentIcon';
import { useSettingsDirty } from './SettingsDirtyContext';
import { useModelSelectorConfig } from '@/shared/hooks/useExecutorDiscovery';
import { useHiveRouterRouting } from '@/shared/lib/hiveRouterRouting';
import { setPhaseModel, type PhaseModels } from './phaseModels';

const roles = ['design', 'implementation', 'review', 'qa'] as const;
type Toggle = 'enabled' | 'proactive' | 'handoff' | 'quota' | 'mockup_approval';
type Remediation = Record<
  'card_tokens' | 'captain_tokens' | 'crew_tokens',
  number
>;
const tabs = ['routing', 'cards', 'contextTab', 'repair'] as const;
export type CaptainSettingsTab = (typeof tabs)[number];
type Rules = {
  models?: PhaseModels;
  variants: Partial<Record<(typeof roles)[number], string>>;
  max_files: number;
  followups: number;
} & Record<
  'economy' | 'escalate' | 'overrides' | 'tag' | 'run_log' | 'notes',
  boolean
>;
type Policy = Record<(typeof roles)[number], BaseCodingAgent | null> &
  Record<Toggle, boolean> & {
    planning_mode: 'auto' | 'always' | 'manual';
    launch: ExecutorProfileId | null;
    escalation: ExecutorProfileId | null;
    rules: Rules;
    threshold: number;
    limit: number;
    remediation: Remediation;
  };
type Settings = {
  current: Policy;
  defaults: Policy;
  targets: BaseCodingAgent[];
  profiles: Record<string, string[]>;
  system_default: BaseCodingAgent;
};

async function request<T>(options: RequestInit): Promise<T> {
  const response = await fetch('/api/captain-policy', options);
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.message);
  return result.data;
}
const card =
  'rounded-xl border border-border bg-secondary px-4 divide-y divide-border';
const row = 'flex items-center justify-between gap-3 py-2';
const field =
  'rounded-md border border-border bg-primary px-2 py-1.5 text-normal';
const heading = 'text-xs font-semibold uppercase tracking-wide text-brand';

function PhaseModelField({
  agent,
  phase,
  variant,
  models,
  onChange,
}: {
  agent: BaseCodingAgent | null;
  phase: string;
  variant: string;
  models?: PhaseModels;
  onChange: (models: PhaseModels) => void;
}) {
  const { t } = useTranslation('settings', { keyPrefix: 'settings.captain' });
  const router = useHiveRouterRouting(agent);
  const native = useModelSelectorConfig(router.isRouted ? null : agent);
  const mode = router.isRouted ? 'router' : 'native';
  const value = agent ? (models?.[phase]?.[agent]?.[mode] ?? '') : '';
  const options = router.isRouted
    ? router.combos.map((id) => ({ id, name: id }))
    : (native.config?.models ?? [])
        .filter((m) => m.id !== 'default')
        .map((m) => ({
          id: m.provider_id ? m.provider_id + '/' + m.id : m.id,
          name: m.provider_id ? m.provider_id + ' / ' + m.name : m.name || m.id,
        }));
  const loaded = router.isRouted
    ? router.available
    : native.isInitialized && !native.loadingModels && !native.error;
  const { profiles, config } = useUserSystem();
  const pinned =
    agent &&
    profileModel(profiles, { executor: agent, variant: variant || 'DEFAULT' });
  const review = phase === 'review';
  const combo = review ? router.defaultReviewerCombo : router.defaultCoderCombo;
  const mapped =
    config?.nine_router.roles[review ? 'reviewer' : 'coder']?.trim();
  const fallback = pinned || combo || t('cliDefault');
  const auto =
    !agent || (router.isRouted && !loaded && !pinned)
      ? t('auto')
      : [
          t('auto'),
          router.isRouted && !pinned && mapped && !combo
            ? mapped + ' (' + t('missing') + ') → ' + fallback
            : fallback,
        ].join(' · ');
  const missing = value && !options.some((m) => m.id === value);
  return (
    <select
      aria-label={t(phase) + ' model'}
      title={value || auto}
      disabled={!agent || (!value && !options.length)}
      className={
        field + ' col-span-2 min-w-0 truncate disabled:opacity-50 sm:col-span-1'
      }
      value={value}
      onChange={(e) =>
        agent &&
        onChange(setPhaseModel(models, phase, agent, mode, e.target.value))
      }
    >
      <option value="">{auto}</option>
      {missing && (
        <option disabled value={value}>
          {value}
          {loaded ? ' · ' + t('missing') : ''}
        </option>
      )}
      {options.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  );
}

export function CaptainSettingsSection({
  initialState,
  onEditProfile,
}: {
  onEditProfile?: (profile: { executor: string; variant: string }) => void;
  initialState?: { tab?: CaptainSettingsTab };
} = {}) {
  const { t, i18n } = useTranslation('settings', {
    keyPrefix: 'settings.captain',
  });
  const { setDirty } = useSettingsDirty();
  const client = useQueryClient();
  const {
    data: executors = [],
    isError: agentsError,
    refetch: retryAgents,
  } = useQuery({
    queryKey: orchestratorExecutorsKey,
    queryFn: () => workspacesApi.orchestratorExecutors(),
  });
  const [settings, setSettings] = useState<Settings>();
  const [form, setForm] = useState<Policy>();
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<CaptainSettingsTab>(
    initialState?.tab ?? 'routing'
  );
  useEffect(() => {
    if (initialState?.tab) {
      setTab(initialState.tab);
    }
  }, [initialState?.tab]);
  const [prompt, setPrompt] = useState<string>();
  const [attempt, retry] = useState(0);
  const [drafts, setDrafts] = useState<
    Partial<Record<keyof Remediation, BudgetDraft>>
  >({});
  const invalidBudget = Object.values(drafts).some(
    (d) => parseBudget(d) === null
  );
  const dirty = invalidBudget || !isEqual(form, settings?.current);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    fetch('/api/orchestrator-prompt/global', { signal: controller.signal })
      .then((response) => response.json())
      .then((result) => {
        if (!controller.signal.aborted)
          setPrompt(result.data?.orchestrator_prompt ?? '');
      })
      .catch(() => {
        if (!controller.signal.aborted) setPrompt('');
      });
    request<Settings>({ signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return;
        setForm(value.current);
        setSettings(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    setDirty('captain', dirty);
    return () => setDirty('captain', false);
  }, [setDirty, dirty]);
  if (!form || !settings)
    return error ? (
      <div role="alert">
        {t('error')}{' '}
        <button
          type="button"
          className="text-brand"
          onClick={() => retry(attempt + 1)}
        >
          {t('retry')}
        </button>
      </div>
    ) : (
      <div aria-busy="true">…</div>
    );
  const change = (patch: Partial<Policy>) => {
    setForm({ ...form, ...patch });
    setSaved(false);
    setError(false);
  };
  const toggle = (key: Toggle, disabled = false) => (
    <label className={row + (disabled ? ' opacity-50' : '')}>
      <span>
        {t(key)}
        {key === 'enabled' && (
          <span className="mt-1 block text-xs text-low">{t('hint')}</span>
        )}
      </span>
      <input
        type="checkbox"
        role="switch"
        disabled={disabled}
        checked={!disabled && form[key]}
        onChange={(e) => change({ [key]: e.target.checked })}
        className="peer sr-only"
      />
      <span className="flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-low p-0.5 peer-checked:justify-end peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand">
        <span className="size-4 rounded-full bg-white" />
      </span>
    </label>
  );
  const numeric = (
    key: 'threshold' | 'limit',
    min: number,
    max: number,
    disabled = false
  ) => (
    <label className={row + (disabled ? ' opacity-50' : '')}>
      {t(key)}
      <input
        type="number"
        required
        min={min}
        max={max}
        disabled={disabled}
        value={form[key] || ''}
        onChange={(e) => change({ [key]: Number(e.target.value) })}
        className={field + ' w-20 text-right'}
      />
    </label>
  );
  const rem = form.remediation;
  const editBudget = (key: keyof Remediation, draft: BudgetDraft) => {
    setDrafts((prev) => ({ ...prev, [key]: draft }));
    const tokens = parseBudget(draft);
    if (tokens !== null) change({ remediation: { ...rem, [key]: tokens } });
    else setSaved(false);
  };
  const numberFormat = new Intl.NumberFormat(i18n.language);
  const rules = form.rules;
  const patchRules = (patch: Partial<Rules>) =>
    change({ rules: { ...rules, ...patch } });
  const ruleToggle = (
    key: 'economy' | 'escalate' | 'overrides' | 'tag' | 'run_log' | 'notes'
  ) => (
    <label className={row}>
      <span className="font-medium">{t(key)}</span>
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        checked={rules[key]}
        onChange={(e) => patchRules({ [key]: e.target.checked })}
      />
      <span className="flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-low p-0.5 peer-checked:justify-end peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand">
        <span className="size-4 rounded-full bg-white" />
      </span>
    </label>
  );
  const variants = settings.profiles;
  const launch = form.launch ?? {
    executor: BaseCodingAgent.CLAUDE_CODE,
    variant: 'DEFAULT',
  };
  const escalation = form.escalation ?? {
    executor: settings.system_default,
    variant: 'DEFAULT',
  };
  const single = !form.enabled || !form.handoff;
  return (
    <form
      className="mx-auto max-w-3xl space-y-3 text-sm text-normal"
      onInvalidCapture={(e) => {
        const panel = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-panel]'
        );
        const key = tabs.find((k) => k === panel?.dataset.panel);
        if (key) setTab(key);
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!dirty || saving || invalidBudget) return;
        setSaving(true);
        setError(false);
        try {
          const current = await request<Policy>({
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form),
          });
          setForm(current);
          setSettings({ ...settings, current });
          setSaved(true);
          void client.invalidateQueries({ queryKey: launchPolicyKey });
          void client.invalidateQueries({ queryKey: ['session-context'] });
          void client.invalidateQueries({ queryKey: ['project-token-usage'] });
          void client.invalidateQueries({ queryKey: ['plan-runs'] });
        } catch {
          setError(true);
        } finally {
          setSaving(false);
        }
      }}
    >
      <header>
        <h2 className="text-xl font-semibold text-high">Captain</h2>
        <p className="mt-1 text-xs text-low">{t('intro')}</p>
      </header>
      <fieldset disabled={saving} className="min-w-0 space-y-3">
        <section className={card}>
          <div>
            <div className={row}>
              <div>
                <h3 className="font-semibold text-high">{t('launch')}</h3>
                <p className="text-xs text-low">{t('launchHint')}</p>
              </div>
              <button
                type="button"
                className="flex shrink-0 items-center gap-1 rounded-md border border-border bg-panel px-3 py-1.5 hover:text-high"
                onClick={() =>
                  void SpawnOrchestratorDialog.show({ preview: launch })
                }
              >
                <PlayIcon />
                {t('preview')}
              </button>
            </div>
          </div>
          {agentsError && (
            <button type="button" onClick={() => void retryAgents()}>
              {t('retry')}
            </button>
          )}
          <CaptainProfileFields
            value={launch}
            agents={executors
              .filter((e) => e.supports_captain)
              .map((e) => e.executor)}
            variants={variants[launch.executor] ?? []}
            fallback={!form.launch ? t('legacy') : undefined}
            onChange={(profile) => change({ launch: profile })}
            onEdit={
              !dirty && onEditProfile
                ? () =>
                    onEditProfile({
                      executor: launch.executor,
                      variant: launch.variant ?? 'DEFAULT',
                    })
                : undefined
            }
          />
          {dirty && <p className="py-1 text-xs text-low">{t('saveFirst')}</p>}
        </section>
        <section className={card}>{toggle('enabled')}</section>
        <nav
          aria-label="Captain"
          className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-secondary p-1 sm:grid-cols-4"
        >
          {tabs.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={key === tab}
              onClick={() => setTab(key)}
              className={
                'rounded-md px-2 py-2 text-xs font-medium ' +
                (key === tab
                  ? 'bg-brand text-on-brand'
                  : 'text-low hover:text-high')
              }
            >
              {t(key)}
            </button>
          ))}
        </nav>
        <fieldset
          hidden={tab !== 'routing'}
          data-panel="routing"
          disabled={!form.enabled}
          className="min-w-0 space-y-3 disabled:opacity-60"
        >
          <section className={card}>
            <div className="py-2">
              <label className={row}>
                <span className="font-medium text-high">
                  {t('planningMode')}
                </span>
                <select
                  className={field}
                  value={form.planning_mode}
                  onChange={(event) =>
                    change({
                      planning_mode: event.target
                        .value as Policy['planning_mode'],
                    })
                  }
                >
                  {(['auto', 'always', 'manual'] as const).map((mode) => (
                    <option key={mode} value={mode}>
                      {t(`planningModes.${mode}`)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-low">
                {t(`planningHints.${form.planning_mode}`)}{' '}
                {t('planningPriority')}
              </p>
            </div>
            <div className="pb-3">
              {toggle('mockup_approval', !form.enabled)}
              <p className="text-xs text-low">{t('mockupHint')}</p>
            </div>
          </section>
          <h3 className="font-semibold text-high">{t('phases')}</h3>
          <section className={card}>
            <div className="hidden grid-cols-4 gap-2 py-2 text-xs text-low sm:grid">
              <span>{t('phase')}</span>
              <span>Agent</span>
              <span>Profile</span>
              <span>Model</span>
            </div>
            {roles.map((role, i) => {
              const agent = form[role];
              const options = agent ? (variants[agent] ?? []) : [];
              const selected = rules.variants[role] ?? '';
              const missing =
                !!selected &&
                selected !== 'DEFAULT' &&
                !options.includes(selected);
              return (
                <div
                  key={role}
                  className="grid grid-cols-2 items-center gap-2 py-1.5 sm:grid-cols-4"
                >
                  <span className="col-span-2 flex items-center gap-2 font-medium sm:col-span-1">
                    <span className="rounded bg-brand/10 p-1 font-mono text-xs text-brand">
                      0{i + 1}
                    </span>
                    {t(role)}
                  </span>
                  <select
                    aria-label={t(role) + ' executor'}
                    className={field + ' min-w-0 truncate'}
                    value={agent ?? ''}
                    onChange={(e) => {
                      const next = { ...rules.variants };
                      delete next[role];
                      change({
                        [role]: e.target.value || null,
                        rules: { ...rules, variants: next },
                      });
                    }}
                  >
                    <option value="">{t('auto')}</option>
                    {settings.targets.map((a) => (
                      <option key={a} value={a}>
                        {getAgentName(a)}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={t(role) + ' variant'}
                    disabled={!agent}
                    className={field + ' min-w-0 truncate disabled:opacity-50'}
                    value={selected}
                    onChange={(e) => {
                      const next = { ...rules.variants };
                      if (e.target.value) next[role] = e.target.value;
                      else delete next[role];
                      patchRules({ variants: next });
                    }}
                  >
                    <option value="">{t('auto')}</option>
                    <option value="DEFAULT">DEFAULT</option>
                    {missing && (
                      <option disabled value={selected}>
                        {selected} · {t('missing')}
                      </option>
                    )}
                    {options.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                  {tab === 'routing' && (
                    <PhaseModelField
                      key={agent}
                      agent={agent}
                      phase={role}
                      variant={selected}
                      models={rules.models}
                      onChange={(models) => patchRules({ models })}
                    />
                  )}
                </div>
              );
            })}
            <p className="py-2 text-xs text-low">
              {t('autoHint')} {t('modelHint')}
            </p>
          </section>
          <div className="grid gap-3">
            {(['economy', 'escalate'] as const).map((key) => {
              const fast = key === 'economy';
              const count = fast ? 'max_files' : 'followups';
              return (
                <section
                  className="rounded-xl border border-border bg-secondary px-4 pb-3"
                  key={key}
                >
                  {ruleToggle(key)}
                  {!fast && (
                    <fieldset
                      disabled={!rules.escalate}
                      className="min-w-0 disabled:opacity-60"
                    >
                      <CaptainProfileFields
                        value={escalation}
                        agents={settings.targets}
                        variants={variants[escalation.executor] ?? []}
                        onChange={(profile) => change({ escalation: profile })}
                      />
                    </fieldset>
                  )}
                  <label className="flex items-center gap-2 text-xs">
                    {t(count)}
                    <select
                      className={field}
                      disabled={!rules[key]}
                      value={rules[count]}
                      onChange={(e) =>
                        patchRules({ [count]: Number(e.target.value) })
                      }
                    >
                      {Array.from(
                        { length: fast ? 10 : 3 },
                        (_, i) => i + (fast ? 1 : 0)
                      ).map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                  <p className="mt-2 text-xs text-low">
                    {fast
                      ? t('economyHint')
                      : t('escalateHint', {
                          agent: getAgentName(escalation.executor),
                        })}
                  </p>
                  {rules[key] &&
                    !(fast
                      ? variants.CLAUDE_CODE?.includes('FAST')
                      : variants.ANTIGRAVITY?.includes('PLAN')) && (
                      <p className="mt-2 text-xs text-brand">
                        {fast ? t('noFast') : t('noPlan')}
                      </p>
                    )}
                </section>
              );
            })}
          </div>
        </fieldset>
        <fieldset
          hidden={tab !== 'cards'}
          data-panel="cards"
          disabled={!form.enabled}
          className="min-w-0 space-y-3 disabled:opacity-60"
        >
          <h3 className={heading}>{t('cards')}</h3>
          <section className={card}>
            {(['overrides', 'tag', 'run_log', 'notes'] as const).map((key) => (
              <div key={key} className="pb-3">
                {ruleToggle(key)}
                <p className="text-xs text-low">{t(`${key}Hint`)}</p>
              </div>
            ))}
          </section>
        </fieldset>
        {form.enabled && prompt && (tab === 'routing' || tab === 'cards') && (
          <CaptainPromptWarning text={prompt} />
        )}
        <div
          hidden={tab !== 'contextTab'}
          data-panel="contextTab"
          className="space-y-3"
        >
          <h3 className={heading}>{t('context')}</h3>
          <section className={card}>
            {toggle('proactive', !form.enabled || form.threshold <= 70)}
            {numeric('threshold', 70, 95)}
            {toggle('handoff', !form.enabled)}
            {toggle('quota', single)}
          </section>
          <h3 className={heading}>{t('guard')}</h3>
          <section className={card}>
            {numeric('limit', 1, 10, single)}
            <div className={row}>
              {t('final')}
              <span className="text-xs text-low">{t('required')}</span>
            </div>
          </section>
        </div>
        <div
          hidden={tab !== 'repair'}
          data-panel="repair"
          className="space-y-3"
        >
          <h3 className={heading}>{t('budgetTitle')}</h3>
          <section className={card}>
            {(['card_tokens', 'crew_tokens', 'captain_tokens'] as const).map(
              (key) => {
                const draft = drafts[key] ?? displayBudget(rem[key] ?? 0);
                const tokens = parseBudget(draft);
                const id = 'budget-' + key;
                return (
                  <div key={key} className={row + ' flex-wrap'}>
                    <div className="min-w-0 flex-[999_1_12rem]">
                      <label
                        htmlFor={id + '-unit'}
                        className="block text-normal"
                      >
                        {t(key)}
                      </label>
                      <p className="mt-1 text-xs text-low">{t(`${key}Hint`)}</p>
                    </div>
                    <div className="min-w-0 flex-[1_1_14rem]">
                      <div className="flex items-center gap-2">
                        {draft.unit !== 'unlimited' && (
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={t(key)}
                            aria-describedby={id + '-result'}
                            aria-invalid={tokens === null}
                            placeholder="0"
                            className={
                              field +
                              ' min-w-0 flex-1 text-right tabular-nums focus-visible:ring-2 focus-visible:ring-brand aria-invalid:border-error'
                            }
                            value={draft.amount}
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) =>
                              editBudget(key, {
                                ...draft,
                                amount: e.target.value,
                              })
                            }
                          />
                        )}
                        <select
                          id={id + '-unit'}
                          value={draft.unit}
                          aria-label={t('unitFor', { label: t(key) })}
                          className={
                            field +
                            (draft.unit === 'unlimited'
                              ? ' w-full'
                              : ' w-28 shrink-0')
                          }
                          onChange={(e) => {
                            const unit = units.find(
                              (u) => u === e.target.value
                            );
                            if (unit)
                              editBudget(
                                key,
                                tokens === null && unit !== 'unlimited'
                                  ? { ...draft, unit }
                                  : displayBudget(tokens ?? 0, unit)
                              );
                          }}
                        >
                          {units.map((u) => (
                            <option key={u} value={u}>
                              {t(`budgetUnits.${u}`)}
                            </option>
                          ))}
                        </select>
                      </div>
                      {draft.unit !== 'unlimited' && (
                        <p
                          id={id + '-result'}
                          aria-live="polite"
                          className={
                            'mt-1 text-right text-xs tabular-nums ' +
                            (tokens === null ? 'text-error' : 'text-low')
                          }
                        >
                          {tokens === null
                            ? t('budgetInvalid')
                            : t('budgetValue', {
                                value: numberFormat.format(tokens),
                              })}
                        </p>
                      )}
                    </div>
                  </div>
                );
              }
            )}
          </section>
          <p
            id="captain-budget-hint"
            className="text-xs leading-relaxed text-low"
          >
            {t('budgetHint')}
          </p>
        </div>
        {invalidBudget && tab !== 'repair' && (
          <button
            type="button"
            className="text-xs text-error underline"
            onClick={() => setTab('repair')}
          >
            {t('budgetFix')}
          </button>
        )}
        <footer
          className={
            row + ' sticky bottom-0 z-10 border-t border-border bg-panel'
          }
        >
          {dirty && (
            <button
              type="button"
              className="text-normal"
              onClick={() => {
                setDrafts({});
                change(settings.current);
              }}
            >
              {t('undo')}
            </button>
          )}
          <button
            type="button"
            className="text-low hover:text-normal"
            onClick={() => {
              setDrafts({});
              change(settings.defaults);
            }}
          >
            {t('reset')}
          </button>
          {error && (
            <span role="alert" className="text-xs text-error">
              {t('error')}
            </span>
          )}
          {saved && (
            <span role="status" className="text-success">
              {t('saved')}
            </span>
          )}
          <button
            type="submit"
            disabled={!dirty || invalidBudget}
            className="rounded-md bg-brand px-4 py-2 font-medium text-on-brand disabled:opacity-50"
          >
            {t('save')}
          </button>
        </footer>
      </fieldset>
    </form>
  );
}
