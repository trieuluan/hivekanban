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
  Record<'enabled' | 'medium' | 'delta' | 'targeted', boolean>;
type Policy = Record<(typeof roles)[number], BaseCodingAgent | null> &
  Record<Toggle, boolean> & {
    threshold: number;
    limit: number;
    remediation: Remediation;
  };
type Settings = {
  current: Policy;
  defaults: Policy;
  targets: BaseCodingAgent[];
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
  const { t } = useTranslation('settings', { keyPrefix: 'settings.captain' });
  const { setDirty } = useSettingsDirty();
  const client = useQueryClient();
  const [settings, setSettings] = useState<Settings>();
  const [form, setForm] = useState<Policy>();
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, retry] = useState(0);
  const dirty = !isEqual(form, settings?.current);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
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
  const single = !form.enabled || !form.handoff;
  return (
    <form
      className="mx-auto max-w-3xl space-y-4 text-sm text-normal"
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
        <section className={card}>
          {toggle('enabled')}
          <div className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-2 xl:grid-cols-4">
            {roles.map((role) => (
              <label key={role} className="min-w-0 text-xs text-low">
                {t(role)}
                <select
                  disabled={!form.enabled}
                  className={
                    field + ' mt-1 w-full truncate text-sm disabled:opacity-50'
                  }
                  value={form[role] ?? ''}
                  onChange={(e) => change({ [role]: e.target.value || null })}
                >
                  <option value="">{t('auto')}</option>
                  {settings.targets.map((agent) => (
                    <option value={agent} key={agent}>
                      {getAgentName(agent)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </section>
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
                onChange={(e) => updateRem({ compact: e.target.valueAsNumber })}
              />
            </label>
            {remToggle('medium')}
            {remToggle('targeted')}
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
