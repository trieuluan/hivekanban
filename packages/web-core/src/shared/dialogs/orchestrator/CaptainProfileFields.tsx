import { useTranslation } from 'react-i18next';
import type { BaseCodingAgent, ExecutorProfileId } from 'shared/types';
import { getAgentName } from '@/shared/components/AgentIcon';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { useHiveRouterRouting } from '@/shared/lib/hiveRouterRouting';
import { profileModel } from './captainProfile';

const field =
  'mt-1 w-full min-w-0 truncate rounded-md border border-border bg-primary px-2 py-1.5 text-sm text-normal';

export function CaptainProfileFields({
  value,
  agents,
  variants,
  onChange,
  onEdit,
  fallback,
  showRouting,
}: {
  value: ExecutorProfileId;
  agents?: BaseCodingAgent[];
  variants: string[];
  onChange: (profile: ExecutorProfileId) => void;
  onEdit?: () => void;
  fallback?: string;
  showRouting?: boolean;
}) {
  const { t } = useTranslation('settings', { keyPrefix: 'settings.captain' });
  const { profiles } = useUserSystem();
  const variant = value.variant ?? 'DEFAULT';
  const missing = variant !== 'DEFAULT' && !variants.includes(variant);
  const model = profileModel(profiles, value);
  return (
    <>
      <div className="grid grid-cols-2 items-end gap-3 py-2 text-xs text-low">
        {agents && (
          <label className="min-w-0">
            Agent
            <select
              className={field}
              value={fallback ? '' : value.executor}
              onChange={(e) =>
                onChange({
                  executor: e.target.value as BaseCodingAgent,
                  variant: 'DEFAULT',
                })
              }
            >
              {fallback && (
                <option disabled value="">
                  {fallback}
                </option>
              )}
              {agents.map((a) => (
                <option key={a} value={a}>
                  {getAgentName(a)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="min-w-0">
          Profile
          <select
            className={field}
            value={variant}
            onChange={(e) => onChange({ ...value, variant: e.target.value })}
          >
            {missing && (
              <option value={variant} disabled>
                {t('missing')} · {variant}
              </option>
            )}
            {['DEFAULT', ...variants].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        {!agents && (
          <span className="pb-2 break-words">
            Model{' '}
            <span className="text-normal">
              {missing ? t('missing') : (model ?? t('agentModel'))}
            </span>
          </span>
        )}
      </div>
      {showRouting && !missing && profiles && (
        <CaptainRouting executor={value.executor} model={model} />
      )}
      {agents && (
        <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-low">
          <span className="break-all">
            Model{' '}
            <span className="text-normal">
              {missing ? t('missing') : (model ?? t('agentModel'))}
            </span>
          </span>
          {onEdit && (
            <button
              type="button"
              className="text-brand hover:underline"
              onClick={onEdit}
            >
              {t('editProfile')} →
            </button>
          )}
        </div>
      )}
    </>
  );
}

function CaptainRouting({
  executor,
  model,
}: {
  executor: BaseCodingAgent;
  model: string | null;
}) {
  const { t } = useTranslation('settings', { keyPrefix: 'settings.captain' });
  const { isRouted, available, isLoading, defaultPlannerCombo } =
    useHiveRouterRouting(executor);
  if (!isRouted) return null;

  const pinned = model && model !== 'default';
  const planner = available && !pinned && defaultPlannerCombo;
  function description() {
    if (isLoading) return t('routingChecking');
    if (!available) return t('routingUnavailable');
    if (pinned) return t('routingPinned', { model });
    if (defaultPlannerCombo)
      return t('routingPlanner', { combo: defaultPlannerCombo });
    return t('routingDefault');
  }

  return (
    <p
      role="status"
      className="mb-2 flex items-baseline gap-2 text-base text-normal"
    >
      <span
        className={
          planner ? 'text-success' : isLoading ? 'text-low' : 'text-brand'
        }
      >
        ● HiveRouter
      </span>
      <span className="min-w-0 break-words">{description()}</span>
    </p>
  );
}
