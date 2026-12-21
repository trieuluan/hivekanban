import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowsClockwiseIcon } from '@phosphor-icons/react';
import { request, useSnapshot } from '@/shared/hooks/useOperations';
import { SettingsCard } from './SettingsComponents';

type Rule = {
  alias?: string;
  input?: number;
  output?: number;
  cached?: number;
  cache_creation?: number;
  billing?: string;
};
type Prices = {
  missing: [string | null, string | null, number][];
  models: Record<string, Rule> | null;
  synced: number;
};
type Change = { model: string; rule: Rule | null };
const field =
  'mt-1 w-full rounded-md border border-border bg-secondary px-3 py-2 text-sm text-high focus:outline-brand';
const button =
  'rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-secondary disabled:opacity-50';
const dynamic = (name: string) =>
  ['planner', 'coder', 'default'].includes(name);

export function PricingSettingsSection() {
  const { t } = useTranslation('settings', { keyPrefix: 'settings.pricing' });
  const { data, error } = useSnapshot<Prices>('pricing');
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [rule, setRule] = useState<Rule>({});
  const select = (model: string) => {
    setName(model);
    setRule(data?.models?.[model] ?? {});
  };
  const action = useMutation({
    mutationFn: async (change: Change | null) => {
      if (change) {
        const result = await request<Prices>('pricing', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(change),
        });
        client.setQueryData(['operations', 'pricing'], result);
        return t('saved');
      }
      const result = await request<{ changed: number }>('pricing', {
        method: 'POST',
      });
      await client.invalidateQueries({ queryKey: ['operations'] });
      return t('done', { total: result.changed });
    },
    onSuccess: (_, change) => {
      if (change?.rule === null) select('');
    },
  });
  if (error) return <p role="alert">{t('error')}</p>;
  if (!data) return <p role="status">{t('loading')}</p>;
  const busy = action.isPending;
  const alias = rule.alias !== undefined;
  return (
    <div className="space-y-5 pb-6 text-sm text-normal">
      <SettingsCard title={t('catalog')} description={t('description')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-low">
            {t('synced', { total: data.synced })}
          </span>
          <button
            type="button"
            className={button + ' flex items-center gap-2'}
            disabled={busy}
            onClick={() => action.mutate(null)}
          >
            <ArrowsClockwiseIcon
              className={busy ? 'size-4 motion-safe:animate-spin' : 'size-4'}
            />
            {busy && !action.variables ? t('busy') : t('reprice')}
          </button>
        </div>
        {action.isError ? (
          <p role="alert" className="text-error">
            {t('error')}
          </p>
        ) : (
          action.isSuccess && (
            <p role="status" className="text-success">
              {action.data}
            </p>
          )
        )}
      </SettingsCard>
      <SettingsCard title={t('missing')} description={t('dynamic')}>
        <div className="max-h-44 overflow-y-auto divide-y divide-border">
          {data.missing.length === 0 && t('none')}
          {data.missing.map(([executor, model, n]) => (
            <button
              type="button"
              key={JSON.stringify([executor, model])}
              disabled={!model || dynamic(model) || busy}
              onClick={() => model && select(model)}
              className="flex w-full items-center gap-3 py-2 text-left enabled:hover:text-brand"
            >
              <span className="text-xs text-low">{executor}</span>
              <span className="min-w-0 flex-1 truncate font-mono">
                {model ?? t('unknown')}
              </span>
              <span className="tabular-nums">{n}</span>
            </button>
          ))}
        </div>
      </SettingsCard>
      <SettingsCard title={t('rule')} description={t('hint')}>
        {!!Object.keys(data.models ?? {}).length && (
          <div className="flex flex-wrap items-center gap-2">
            {t('rules')}
            {Object.keys(data.models ?? {}).map((m) => (
              <button
                type="button"
                key={m}
                className={button}
                onClick={() => select(m)}
              >
                {m}
              </button>
            ))}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate({
              model: name.trim(),
              rule: { ...rule, billing: rule.billing ?? 'api' },
            });
          }}
        >
          <fieldset
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            disabled={busy}
          >
            <label>
              {t('model')}
              <input
                required
                maxLength={256}
                className={field}
                value={name}
                onChange={(e) => select(e.target.value)}
              />
            </label>
            <label>
              {t('billing')}
              <select
                className={field}
                value={rule.billing ?? 'api'}
                onChange={(e) => setRule({ ...rule, billing: e.target.value })}
              >
                <option value="api">API</option>
                <option value="subscription">{t('subscription')}</option>
                <option value="credits">Credits</option>
                <option value="local">{t('local')}</option>
              </select>
            </label>
            <label className="col-span-full flex items-center gap-2">
              <input
                type="checkbox"
                checked={alias}
                onChange={(e) =>
                  setRule({
                    billing: rule.billing,
                    alias: e.target.checked ? '' : undefined,
                  })
                }
              />
              {t('useAlias')}
            </label>
            {alias ? (
              <label className="col-span-full">
                {t('alias')}
                <input
                  className={field}
                  required
                  value={rule.alias}
                  onChange={(e) => setRule({ ...rule, alias: e.target.value })}
                />
              </label>
            ) : (
              (['input', 'output', 'cached', 'cache_creation'] as const).map(
                (key) => (
                  <label key={key}>
                    {t(key === 'cache_creation' ? 'write' : key)}
                    <input
                      className={field}
                      type="number"
                      step="any"
                      min="0"
                      max="1000000000"
                      required={key === 'input' || key === 'output'}
                      value={rule[key] ?? ''}
                      onChange={(e) =>
                        setRule({
                          ...rule,
                          [key]:
                            e.target.value === ''
                              ? undefined
                              : e.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                )
              )
            )}
            <div className="col-span-full flex flex-wrap justify-end gap-2">
              {data.models?.[name] && (
                <button
                  type="button"
                  className={button}
                  onClick={() => action.mutate({ model: name, rule: null })}
                >
                  {t('remove')}
                </button>
              )}
              <button
                type="submit"
                disabled={!name.trim() || dynamic(name.trim())}
                className="rounded-md bg-brand px-3 py-2 font-medium text-black disabled:opacity-50"
              >
                {t('save')}
              </button>
            </div>
          </fieldset>
        </form>
      </SettingsCard>
    </div>
  );
}
