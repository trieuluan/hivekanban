import { CaptainInspectionRules } from './CaptainInspectionRules';
import { CaptainPromptWarning } from './CaptainPromptWarning';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { isEqual } from 'lodash';
import type { BaseCodingAgent } from 'shared/types';
import { getAgentName } from '@/shared/components/AgentIcon';
import { useSettingsDirty } from './SettingsDirtyContext';

const roles = ['design', 'implementation', 'review', 'qa'] as const;
type Toggle = 'enabled' | 'proactive' | 'handoff' | 'quota' | 'mockup_approval';
const bounds = {
  fixes: [0, 2],
  evidence: [0, 1],
  blockers: [1, 10],
  lines: [50, 5000],
  files: [1, 100],
} as const;
type Remediation = Record<keyof typeof bounds | 'compact', number> &
  Record<'enabled' | 'medium' | 'delta' | 'targeted', boolean> & {
    card_tokens?: number;
    captain_tokens?: number;
    crew_tokens?: number;
    recovery_turns: number;
    fallback: BaseCodingAgent[];
    clean_workspace: boolean;
  };
const tabs = ['routing', 'cards', 'contextTab', 'repair'] as const;
type Rules = {
  variants: Partial<Record<(typeof roles)[number], string>>;
  max_files: number;
  followups: number;
} & Record<
  'economy' | 'escalate' | 'overrides' | 'tag' | 'run_log' | 'notes',
  boolean
>;
type Policy = Record<(typeof roles)[number], BaseCodingAgent | null> &
  Record<Toggle, boolean> & {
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
const row = 'flex items-center justify-between gap-3 py-3';
const field =
  'rounded-md border border-border bg-primary px-2 py-1.5 text-normal';
const heading = 'text-xs font-semibold uppercase tracking-wide text-brand';

export function CaptainSettingsSection() {
  const { t, i18n } = useTranslation('settings', {
    keyPrefix: 'settings.captain',
  });
  const vi = i18n.language.startsWith('vi');
  const { setDirty } = useSettingsDirty();
  const client = useQueryClient();
  const [settings, setSettings] = useState<Settings>();
  const [form, setForm] = useState<Policy>();
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<(typeof tabs)[number]>('routing');
  const [prompt, setPrompt] = useState<string>();
  const [attempt, retry] = useState(0);
  const dirty = !isEqual(form, settings?.current);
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
  const updateRem = (patch: Partial<Remediation>) =>
    change({ remediation: { ...rem, ...patch } });
  const counter = (key: keyof typeof bounds) => {
    const [min, max] = bounds[key];
    return (
      <label className="min-w-0 text-xs text-low">
        {t(key)}
        <input
          className={field + ' mt-1 block w-full text-sm'}
          type="number"
          min={min}
          max={max}
          required
          value={Number.isNaN(rem[key]) ? '' : rem[key]}
          onChange={(e) => updateRem({ [key]: e.target.valueAsNumber })}
        />
      </label>
    );
  };
  const remToggle = (key: 'enabled' | 'delta' | 'medium' | 'targeted') => (
    <label className={row}>
      {t(key === 'enabled' ? 'remediation' : key)}
      <input
        role="switch"
        className="peer sr-only"
        type="checkbox"
        checked={rem[key]}
        onChange={(e) => updateRem({ [key]: e.target.checked })}
      />
      <span className="flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-low p-0.5 peer-checked:justify-end peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand">
        <span className="size-4 rounded-full bg-white" />
      </span>
    </label>
  );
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
  const single = !form.enabled || !form.handoff;
  return (
    <form
      className="mx-auto max-w-3xl space-y-4 text-sm text-normal"
      onInvalidCapture={(e) => {
        const panel = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-panel]'
        );
        const key = tabs.find((k) => k === panel?.dataset.panel);
        if (key) setTab(key);
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!dirty || saving) return;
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
          void client.invalidateQueries({ queryKey: ['session-context'] });
        } catch {
          setError(true);
        } finally {
          setSaving(false);
        }
      }}
    >
      <header>
        <h2 className="text-xl font-semibold text-high">Captain</h2>
        <p className="mt-1 text-low">{t('intro')}</p>
      </header>
      <fieldset disabled={saving} className="min-w-0 space-y-4">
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
          <h3 className={heading}>{t('phases')}</h3>
          <section className={card}>
            <div className="hidden grid-cols-3 gap-2 py-2 text-xs text-low sm:grid">
              <span>{t('phase')}</span>
              <span>Executor</span>
              <span>Variant</span>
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
                  className="grid grid-cols-2 items-center gap-2 py-3 sm:grid-cols-3"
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
                </div>
              );
            })}
            <p className="py-2 text-xs text-low">{t('autoHint')}</p>
          </section>
          <div className="grid gap-3 sm:grid-cols-2">
            {(['economy', 'escalate'] as const).map((key) => {
              const fast = key === 'economy';
              const count = fast ? 'max_files' : 'followups';
              return (
                <section
                  className="rounded-xl border border-border bg-secondary px-4 pb-3"
                  key={key}
                >
                  {ruleToggle(key)}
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
                          agent: getAgentName(settings.system_default),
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
            {toggle('mockup_approval', !form.enabled)}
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
          {tab === 'repair' && <CaptainInspectionRules vi={vi} />}
          <h3 className={heading}>{t('efficiency')}</h3>
          <section className={card}>
            {remToggle('enabled')}
            <p className="py-2 text-xs text-low">{t('hold')}</p>
            <fieldset
              disabled={!rem.enabled}
              className="min-w-0 divide-y divide-border disabled:opacity-60"
            >
              <div className="grid grid-cols-2 gap-3 py-3">
                {counter('fixes')}
                {counter('evidence')}
              </div>
              {remToggle('delta')}
              <label className="block py-3">
                {t('fresh')}{' '}
                <span className="float-right font-mono text-brand">
                  {rem.compact}%
                </span>
                <input
                  className="mt-2 w-full accent-brand"
                  type="range"
                  min={20}
                  max={80}
                  step={5}
                  value={rem.compact}
                  onChange={(e) =>
                    updateRem({ compact: e.target.valueAsNumber })
                  }
                />
              </label>
              {remToggle('medium')}
              {remToggle('targeted')}
              <div className="space-y-2 py-3">
                <h4 className={heading}>
                  {vi
                    ? 'Ngân sách token trong 24 giờ'
                    : 'Rolling 24h token budgets'}
                </h4>
                <p className="text-xs text-low">
                  {vi
                    ? '0 là không giới hạn. Kiểm tra giữa các lượt theo số liệu đã nhận, bỏ qua cache đọc. Lượt Captain cho nhiều thẻ chỉ tính vào workspace.'
                    : '0 means unlimited. Checked between turns using reported usage, excluding cache reads. Multi-card Captain turns count only toward the workspace.'}
                </p>
                {(
                  [
                    ['card_tokens', vi ? 'Tổng mỗi thẻ' : 'Per card'],
                    ['crew_tokens', vi ? 'Crew mỗi thẻ' : 'Crew per card'],
                    ['captain_tokens', 'Captain / workspace'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className={row}>
                    {label}
                    <input
                      type="number"
                      min={0}
                      max={1000000000}
                      value={rem[key] ?? 0}
                      className="float-right w-32 rounded border border-border bg-secondary px-2"
                      onChange={(e) =>
                        updateRem({
                          [key]: Math.min(
                            1000000000,
                            Math.max(0, Math.floor(Number(e.target.value) || 0))
                          ),
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="space-y-3 py-3">
                <h4 className={heading}>
                  {vi ? 'Khi Crew bế tắc' : 'Crew recovery'}
                </h4>
                <label className={row}>
                  {vi
                    ? 'Tổng lượt offline mỗi lần duyệt'
                    : 'Offline turns per approval'}
                  <select
                    className={field}
                    value={rem.recovery_turns}
                    onChange={(e) =>
                      updateRem({ recovery_turns: Number(e.target.value) })
                    }
                  >
                    {[1, 2, 3].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset
                  disabled={!form.enabled || !form.handoff}
                  className="space-y-2 disabled:opacity-60"
                >
                  <legend className="pb-1">
                    {vi ? 'Thứ tự agent dự phòng' : 'Fallback order'}
                  </legend>
                  <p className="text-xs text-low">
                    {vi
                      ? 'Chỉ chuyển sang agent được chọn và có sẵn. Để trống để giữ agent hiện tại.'
                      : 'Only selected, available agents can take over. Leave empty to keep the current agent.'}
                  </p>
                  {rem.fallback.map((agent, i) => (
                    <div key={agent} className="flex items-center gap-2">
                      <span className="font-mono text-brand">{i + 1}</span>
                      <span className="flex-1">{getAgentName(agent)}</span>
                      {i > 0 && (
                        <button
                          type="button"
                          className={field}
                          onClick={() => {
                            const order = [...rem.fallback];
                            order.splice(i, 1);
                            order.splice(i - 1, 0, agent);
                            updateRem({ fallback: order });
                          }}
                        >
                          {vi ? 'Lên' : 'Move up'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          updateRem({
                            fallback: rem.fallback.filter((a) => a !== agent),
                          })
                        }
                        className={field}
                      >
                        {vi ? 'Bỏ' : 'Remove'}
                      </button>
                    </div>
                  ))}
                  <select
                    aria-label={
                      vi ? 'Thêm agent dự phòng' : 'Add fallback agent'
                    }
                    value=""
                    className={field}
                    onChange={(e) =>
                      updateRem({
                        fallback: [
                          ...rem.fallback,
                          e.target.value as BaseCodingAgent,
                        ],
                      })
                    }
                  >
                    <option value="" disabled>
                      {vi ? 'Thêm agent dự phòng' : 'Add fallback agent'}
                    </option>
                    {settings.targets
                      .filter((a) => !rem.fallback.includes(a))
                      .map((a) => (
                        <option key={a} value={a}>
                          {getAgentName(a)}
                        </option>
                      ))}
                  </select>
                  <label className={row}>
                    {vi
                      ? 'Cho phép workspace sạch khi checkout lỗi'
                      : 'Allow clean workspace on checkout failure'}
                    <input
                      type="checkbox"
                      className="accent-brand"
                      checked={rem.clean_workspace}
                      onChange={(e) =>
                        updateRem({ clean_workspace: e.target.checked })
                      }
                    />
                  </label>
                </fieldset>
              </div>
              <div className="py-3">
                <span>{t('scope')}</span>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {counter('blockers')}
                  {counter('lines')}
                  {counter('files')}
                </div>
              </div>
            </fieldset>
          </section>
        </div>
        <footer className={row}>
          <button
            type="button"
            className="text-low hover:text-normal"
            onClick={() => change(settings.defaults)}
          >
            {t('reset')}
          </button>
          {saved && (
            <span role="status" className="text-success">
              {t('saved')}
            </span>
          )}
          <button
            type="submit"
            disabled={!dirty}
            className="rounded-md bg-brand px-4 py-2 font-medium text-on-brand disabled:opacity-50"
          >
            {t('save')}
          </button>
        </footer>
        {error && (
          <p role="alert" className="text-error">
            {t('error')}
          </p>
        )}
      </fieldset>
    </form>
  );
}
