import { useTranslation } from 'react-i18next';
import type { BaseCodingAgent, ExecutorProfileId } from 'shared/types';
import { getAgentName } from '@/shared/components/AgentIcon';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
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
}: {
  value: ExecutorProfileId;
  agents?: BaseCodingAgent[];
  variants: string[];
  onChange: (profile: ExecutorProfileId) => void;
  onEdit?: () => void;
  fallback?: string;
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
