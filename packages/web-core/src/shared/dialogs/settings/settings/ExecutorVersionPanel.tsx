import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowsClockwiseIcon,
  ArrowUUpLeftIcon,
  CheckIcon,
  DownloadSimpleIcon,
  LightningIcon,
  SpinnerIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import type { CliStatusInfo } from 'shared/types';
import {
  configApi,
  type VersionPolicy,
  type VersionAction,
} from '@/shared/lib/api';
import { cn } from '@/shared/lib/utils';
import {
  deriveCliSourceKind,
  deriveNpmUpdateButtonMode,
  resolveInstallCommand,
  type CliSourceKind,
} from './executorVersionUi';

const POLICY_OPTIONS: VersionPolicy[] = [
  'auto_stable',
  'latest',
  'pinned',
  'local',
];

const POLICY_LABEL_KEY = {
  auto_stable: 'settings.agents.versions.policy_auto_stable',
  latest: 'settings.agents.versions.policy_latest',
  pinned: 'settings.agents.versions.policy_pinned',
  local: 'settings.agents.versions.policy_local',
} as const satisfies Record<VersionPolicy, string>;

const POLICY_DESC_KEY = {
  auto_stable: 'settings.agents.versions.auto_stable',
  latest: 'settings.agents.versions.latest',
  pinned: 'settings.agents.versions.pinned',
  local: 'settings.agents.versions.local',
} as const satisfies Record<VersionPolicy, string>;

const SOURCE_META: Record<CliSourceKind, { key: string; className: string }> = {
  npx: {
    key: 'settings.agents.versions.source_npx',
    className: 'border-brand/35 bg-brand/15 text-brand',
  },
  managed: {
    key: 'settings.agents.versions.source_managed',
    className: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  },
  local_path: {
    key: 'settings.agents.versions.source_local',
    className: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
  },
  machine_binary: {
    key: 'settings.agents.versions.source_binary',
    className: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
  },
};

const secondaryButton =
  'inline-flex items-center justify-center gap-1.5 rounded border border-border bg-panel px-2.5 py-1 text-xs font-medium text-normal transition-colors hover:text-high disabled:cursor-not-allowed disabled:opacity-50';

const primaryButton =
  'inline-flex items-center justify-center gap-1.5 rounded bg-brand px-3 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50';

export interface ExecutorVersionPanelProps {
  bin: string;
  agentLabel: string;
  status: CliStatusInfo;
  routed: boolean;
  override: boolean;
  customCommand?: string;
  cliActionBusy: boolean;
  installing: boolean;
  loggingIn: boolean;
  cliStatusFetching: boolean;
  actionNotice?: { ok: boolean; message: string } | null;
  onRefreshStatus: () => Promise<unknown>;
  onInstallCli: () => Promise<void>;
  onLoginCli: () => Promise<void>;
}

export function ExecutorVersionPanel({
  bin,
  agentLabel,
  status,
  routed,
  override,
  customCommand,
  cliActionBusy,
  installing,
  loggingIn,
  cliStatusFetching,
  actionNotice,
  onRefreshStatus,
  onInstallCli,
  onLoginCli,
}: ExecutorVersionPanelProps) {
  const { t } = useTranslation('settings');
  const client = useQueryClient();
  const needsInstall = status.install_mode === 'binary' && !status.installed;
  const key = ['agents', 'version', bin];
  const query = useQuery({
    queryKey: key,
    queryFn: () => configApi.executorVersion(bin),
    enabled: !needsInstall,
    staleTime: 30000,
    retry: false,
    refetchInterval: (q) => (q.state.data?.package ? 60000 : false),
  });
  const [choice, setChoice] = useState<VersionPolicy>();
  const [pin, setPin] = useState<string>();
  const change = useMutation({
    mutationKey: key,
    mutationFn: (action: VersionAction) =>
      configApi.executorVersion(bin, action),
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setChoice(undefined);
      setPin(undefined);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['agents', 'cli-status'] });
      void client.invalidateQueries({ queryKey: key });
    },
  });

  const handleRefreshAll = () => {
    void onRefreshStatus();
    if (!needsInstall) {
      void query.refetch();
    }
  };

  if (needsInstall) {
    const installCmd = resolveInstallCommand(
      status.binary_name,
      status.install_command
    );
    return (
      <section
        aria-label={t('settings.agents.versions.title', { bin })}
        className="space-y-2.5 rounded-md border border-border bg-panel p-3.5 text-xs"
      >
        <div className="flex items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/15 px-2.5 py-0.5 font-medium text-warning">
              <WarningIcon className="size-3.5 shrink-0" weight="fill" />
              <span>
                {t('settings.agents.versions.notInstalledBadge', {
                  bin: status.binary_name,
                })}
              </span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={cliStatusFetching || cliActionBusy}
              title={t('settings.agents.versions.refreshTooltip')}
              className={secondaryButton}
            >
              <ArrowsClockwiseIcon
                className={cn('size-3.5', cliStatusFetching && 'animate-spin')}
              />
            </button>
            <button
              type="button"
              onClick={() => void onInstallCli()}
              disabled={!status.install_supported || cliActionBusy}
              className={primaryButton}
            >
              {installing ? (
                <SpinnerIcon className="size-3.5 animate-spin" />
              ) : (
                <DownloadSimpleIcon className="size-3.5" />
              )}
              <span>
                {t('settings.agents.versions.installButton', {
                  bin: status.binary_name,
                })}
              </span>
            </button>
          </div>
        </div>

        <p className="text-low">
          {installCmd
            ? t('settings.agents.versions.notInstalledDesc', {
                label: agentLabel,
              })
            : t('settings.agents.versions.notInstalledManual', {
                bin: status.binary_name,
              })}
        </p>

        {installCmd && (
          <div className="rounded border border-border bg-secondary/60 px-2.5 py-1.5 font-ibm-plex-mono text-xs text-high break-words [overflow-wrap:anywhere]">
            {installCmd}
          </div>
        )}

        {actionNotice && (
          <p
            className={cn(
              'text-xs',
              actionNotice.ok ? 'text-success' : 'text-error'
            )}
          >
            {actionNotice.message}
          </p>
        )}
      </section>
    );
  }

  const v = query.data;
  const mode = choice ?? v?.policy ?? 'auto_stable';
  const version = (pin ?? v?.active ?? '').trim();
  const busy = change.isPending;
  const dirty =
    Boolean(v) &&
    (mode !== v?.policy || (mode === 'pinned' && version !== v?.active));
  const sourceKind = deriveCliSourceKind(
    Boolean(v?.package ?? status.install_mode === 'npx'),
    v?.source
  );
  const sourceMeta = SOURCE_META[sourceKind];
  const updateMode = v
    ? deriveNpmUpdateButtonMode({
        policy: mode,
        source: v.source,
        active: v.active,
        latest: v.latest,
      })
    : 'hidden';

  return (
    <section
      aria-label={t('settings.agents.versions.title', { bin })}
      className="space-y-3 rounded-md border border-border bg-panel p-3.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-sm font-semibold text-high">
            {t('settings.agents.versions.title', { bin })}
          </span>
          <span className="rounded-full border border-border bg-secondary px-2 py-0.5 font-ibm-plex-mono font-semibold text-high">
            {v
              ? v.active
                ? `v${v.active}`
                : t('settings.agents.versions.unknown')
              : '…'}
          </span>
          <span
            className={cn(
              'inline-flex items-center rounded-full border px-2 py-0.5 font-medium',
              sourceMeta.className
            )}
          >
            {t(sourceMeta.key)}
          </span>
          {routed ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-300">
              <LightningIcon className="size-3 shrink-0" weight="fill" />
              <span>{t('settings.agents.versions.routedBadge')}</span>
            </span>
          ) : status.logged_in ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-300">
              <CheckIcon className="size-3 shrink-0" weight="bold" />
              <span>{t('settings.agents.versions.loggedInBadge')}</span>
            </span>
          ) : (
            <span className="inline-flex items-center rounded-full border border-warning/35 bg-warning/15 px-2 py-0.5 font-medium text-warning">
              {t('settings.agents.versions.notLoggedInBadge')}
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={cliStatusFetching || query.isFetching || cliActionBusy}
            title={t('settings.agents.versions.refreshTooltip')}
            className={secondaryButton}
          >
            <ArrowsClockwiseIcon
              className={cn(
                'size-3.5',
                (cliStatusFetching || query.isFetching) && 'animate-spin'
              )}
            />
          </button>

          {status.install_mode === 'binary' && status.install_supported && (
            <button
              type="button"
              onClick={() => void onInstallCli()}
              disabled={cliActionBusy}
              className={secondaryButton}
            >
              {installing && <SpinnerIcon className="size-3.5 animate-spin" />}
              <span>{t('settings.agents.versions.updateCliButton')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void onLoginCli()}
            disabled={routed || cliActionBusy}
            title={
              routed
                ? t('settings.agents.versions.routedSignInTooltip')
                : status.login_command
            }
            className={
              status.logged_in || routed ? secondaryButton : primaryButton
            }
          >
            {loggingIn && <SpinnerIcon className="size-3.5 animate-spin" />}
            <span>
              {routed
                ? t('settings.agents.versions.signInNativeButton')
                : status.logged_in
                  ? t('settings.agents.versions.reauthButton')
                  : t('settings.agents.versions.signInButton')}
            </span>
          </button>
        </div>
      </div>

      {!v ? (
        <p role="status" className="text-low">
          {query.error?.message ?? t('settings.agents.versions.loading')}
        </p>
      ) : override ? (
        <div className="space-y-1 rounded-md border border-warning/35 bg-warning/10 p-3 text-warning">
          <div className="font-semibold">
            {t('settings.agents.versions.overrideTitle')}
          </div>
          {customCommand && (
            <div className="font-ibm-plex-mono text-high break-words [overflow-wrap:anywhere]">
              {customCommand}
            </div>
          )}
          <p className="text-low">
            {t('settings.agents.versions.overrideDesc')}
          </p>
        </div>
      ) : v.package ? (
        <div className="space-y-2.5 rounded-md border border-border bg-secondary/45 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-high">
                {t('settings.agents.versions.policy')}:
              </span>
              <select
                aria-label={t('settings.agents.versions.policy')}
                className={secondaryButton}
                value={mode}
                disabled={busy}
                onChange={(e) => setChoice(e.target.value as VersionPolicy)}
              >
                {POLICY_OPTIONS.map((id) => (
                  <option key={id} value={id}>
                    {t(POLICY_LABEL_KEY[id])}
                  </option>
                ))}
              </select>
              {mode === 'pinned' && (
                <input
                  className="w-28 rounded border border-border bg-primary px-2 py-1 font-ibm-plex-mono text-xs text-high outline-none focus:border-brand"
                  aria-label={t('settings.agents.versions.pin')}
                  placeholder="1.2.3"
                  disabled={busy}
                  value={pin ?? v.active ?? ''}
                  onChange={(e) => setPin(e.target.value)}
                />
              )}
              {dirty && (
                <button
                  type="button"
                  className={primaryButton}
                  disabled={busy || (mode === 'pinned' && !version)}
                  onClick={() =>
                    change.mutate({
                      action: 'set',
                      policy: mode,
                      version: mode === 'pinned' ? version : undefined,
                    })
                  }
                >
                  {t('settings.agents.versions.apply')}
                </button>
              )}
            </div>
            <span className="font-ibm-plex-mono text-low">
              {v.package} · {t('settings.agents.versions.latestLabel')}:{' '}
              <span className="text-high">{v.latest ?? '—'}</span>
            </span>
          </div>

          <p className="leading-relaxed text-low">
            {t(POLICY_DESC_KEY[mode])} {t('settings.agents.versions.sessions')}
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className={secondaryButton}
                disabled={busy || dirty}
                onClick={() => change.mutate({ action: 'check' })}
              >
                {t('settings.agents.versions.check')}
              </button>

              {updateMode === 'update_to' && v.latest && (
                <button
                  type="button"
                  className={primaryButton}
                  disabled={busy || dirty}
                  onClick={() => change.mutate({ action: 'update' })}
                >
                  {t('settings.agents.versions.updateTo', {
                    version: v.latest,
                  })}
                </button>
              )}

              {updateMode === 'stage_managed' && (
                <button
                  type="button"
                  className={primaryButton}
                  disabled={busy || dirty}
                  onClick={() => change.mutate({ action: 'update' })}
                >
                  <DownloadSimpleIcon className="size-3.5" />
                  <span>
                    {t('settings.agents.versions.stageManaged', {
                      version: v.active ?? v.latest ?? '',
                    })}
                  </span>
                </button>
              )}

              {updateMode === 'up_to_date' && (
                <button type="button" className={secondaryButton} disabled>
                  <CheckIcon className="size-3.5 text-success" />
                  <span>{t('settings.agents.versions.upToDate')}</span>
                </button>
              )}

              {v.previous && (
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy || dirty}
                  onClick={() => change.mutate({ action: 'rollback' })}
                >
                  <ArrowUUpLeftIcon className="size-3.5" />
                  <span>
                    {t('settings.agents.versions.rollback')} · {v.previous}
                  </span>
                </button>
              )}
            </div>

            <span className="text-low">
              {v.checked
                ? t('settings.agents.versions.checkedAt', {
                    time: new Date(v.checked * 1000).toLocaleString(),
                  })
                : t('settings.agents.versions.unchecked')}
            </span>
          </div>

          {busy && (
            <p role="status" className="text-low">
              {t('settings.agents.versions.busy')}
            </p>
          )}
          {(change.error || v.error) && (
            <p className="break-words text-error" role="alert">
              {change.error?.message ?? v.error}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-1">
          {status.binary_path && (
            <div className="font-ibm-plex-mono text-low break-words [overflow-wrap:anywhere]">
              {t('settings.agents.versions.binaryPathLabel')}{' '}
              <span className="text-high">{status.binary_path}</span>
            </div>
          )}
          <p className="leading-relaxed text-low">
            {t('settings.agents.versions.binaryManagedDesc')}
          </p>
        </div>
      )}

      {actionNotice && (
        <p
          className={cn(
            'text-xs',
            actionNotice.ok ? 'text-success' : 'text-error'
          )}
        >
          {actionNotice.message}
        </p>
      )}
    </section>
  );
}
