import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheckIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { getDesktopBridge } from '@/shared/lib/platform';
import type { OwnerAction, Role } from '@vibe/ui/lib/computerUse.d';

const queryKey = ['computer-prompts'];
export function ComputerConsent({
  workspace,
  role,
  executions,
}: {
  workspace: string;
  role: Role;
  executions: string[];
}) {
  const bridge = getDesktopBridge();
  const { t } = useTranslation('settings', {
    keyPrefix: 'settings.computerUse',
  });
  const cache = useQueryClient();
  const { data } = useQuery({
    queryKey,
    enabled: !!bridge?.computerPrompts && executions.length > 0,
    queryFn: () => bridge!.computerPrompts!(),
    refetchInterval: 900,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const decide = useMutation({
    mutationFn: (action: Extract<OwnerAction, { action: 'decide' }>) =>
      bridge!.computerUse!(action),
    onSettled: () => cache.invalidateQueries({ queryKey }),
  });
  const p = data?.find(
    (r) =>
      r.workspace === workspace &&
      r.role === role &&
      executions.includes(r.execution)
  );
  if (!p || !bridge?.computerUse) return null;
  return (
    <section
      role="region"
      aria-live="polite"
      className="space-y-2 rounded-lg border border-brand/40 bg-panel p-3 text-normal"
    >
      <h3 className="flex items-center gap-2 font-semibold text-high">
        <ShieldCheckIcon className="text-brand" size={18} />
        {t('ask', {
          role: role === 'captain' ? 'Captain' : 'Crew',
          app: p.target.name,
        })}
      </h3>
      <p className="break-all text-sm text-low">
        {p.target.bundle || p.target.pid} · {p.execution.slice(0, 8)}
      </p>
      <p className="font-medium text-high">
        {t(p.control ? 'control' : 'observe')}
      </p>
      <p className="text-sm">{t('privacy')}</p>
      <p className="text-sm">{t(p.target.signer ? 'scope' : 'unsigned')}</p>
      <div className="flex flex-wrap justify-end gap-2">
        {(['deny', 'once', 'always'] as const).map((choice) =>
          choice === 'always' && !p.target.signer ? null : (
            <button
              type="button"
              key={choice}
              disabled={decide.isPending}
              onClick={() =>
                decide.mutate({ action: 'decide', id: p.id, choice })
              }
              className={
                'rounded-md px-3 py-1.5 font-medium disabled:opacity-50 ' +
                (choice === 'once'
                  ? 'bg-brand text-black'
                  : 'border border-border text-high hover:bg-secondary')
              }
            >
              {t(choice)}
            </button>
          )
        )}
      </div>
      {decide.isError && decide.variables.id === p.id && (
        <p role="alert" className="text-error">
          {t('error')}
        </p>
      )}
    </section>
  );
}
