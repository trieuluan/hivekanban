import { useQuery } from '@tanstack/react-query';
import { nineRouterApi } from '@/shared/lib/api';
import { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';
import { useState } from 'react';
import {
  ROLES,
  backupFor,
  backupChoices,
  roleEdits,
  type RouteDraft,
} from './roleRoutes';
import { useTranslation } from 'react-i18next';
import {
  ArrowsClockwiseIcon,
  ArrowRightIcon,
  ClipboardTextIcon,
  CodeIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import {
  BaseCodingAgent,
  type ComboRole,
  type NineRouterSettings,
  type NineRouterStatus,
} from 'shared/types';
import { Switch } from '@vibe/ui/components/Switch';
import {
  SettingsCheckbox,
  SettingsSelect,
} from '@/shared/dialogs/settings/settings/SettingsComponents';
import { AgentIcon } from '@/shared/components/AgentIcon';
import { isAgentBypassed } from '@/shared/lib/hiveRouterRouting';
import { cn } from '@/shared/lib/utils';

/** Select value for "leave this role on the agent's own default model". */
const NONE = '';

interface CliRoutingEntry {
  agent: BaseCodingAgent;
  label: string;
  cmd: string;
  directOnly?: boolean;
  isNew?: boolean;
  directHint: string;
}

const CLI_ROUTING_ENTRIES: CliRoutingEntry[] = [
  {
    agent: BaseCodingAgent.CLAUDE_CODE,
    label: 'Claude Code',
    cmd: 'claude',
    directHint: 'Direct · Anthropic OAuth / API Key',
  },
  {
    agent: BaseCodingAgent.CODEX,
    label: 'OpenAI Codex',
    cmd: 'codex',
    directHint: 'Direct · ChatGPT / OpenAI API',
  },
  {
    agent: BaseCodingAgent.GEMINI,
    label: 'Gemini CLI',
    cmd: 'gemini',
    directHint: 'Direct · Official OAuth / API Key',
  },
  {
    agent: BaseCodingAgent.ANTIGRAVITY,
    label: 'Antigravity CLI',
    cmd: 'agy',
    directOnly: true,
    isNew: true,
    directHint: 'Direct · Antigravity quota (no proxy)',
  },
  {
    agent: BaseCodingAgent.MIMO_CODE,
    label: 'MiMo Code CLI',
    cmd: 'mimo',
    isNew: true,
    directHint: 'Direct · MiMo Code credentials / API Key',
  },
  {
    agent: BaseCodingAgent.OPENCODE,
    label: 'OpenCode',
    cmd: 'opencode',
    directHint: 'Direct · Native OpenCode config',
  },
  {
    agent: BaseCodingAgent.QWEN_CODE,
    label: 'Qwen Code',
    cmd: 'qwen',
    directHint: 'Direct · Native Qwen config',
  },
  {
    agent: BaseCodingAgent.DROID,
    label: 'Droid',
    cmd: 'droid',
    directHint: 'Direct · Native Droid config',
  },
  {
    agent: BaseCodingAgent.CURSOR_AGENT,
    label: 'Cursor Agent',
    cmd: 'cursor-agent',
    directOnly: true,
    directHint: 'Direct · Cursor account (no proxy)',
  },
  {
    agent: BaseCodingAgent.COPILOT,
    label: 'GitHub Copilot',
    cmd: 'copilot',
    directOnly: true,
    directHint: 'Direct · GitHub Copilot (no proxy)',
  },
  {
    agent: BaseCodingAgent.AMP,
    label: 'Amp',
    cmd: 'amp',
    directOnly: true,
    directHint: 'Direct · Sourcegraph Amp (no proxy)',
  },
];

export function RoutingView({
  status,
  settings,
  onSave,
}: {
  status: NineRouterStatus;
  settings: NineRouterSettings;
  onSave: (next: NineRouterSettings) => Promise<boolean>;
}) {
  const { t } = useTranslation('settings');
  const combos = status.combos;
  const policies = status.auto_policies ?? [];
  const [draft, setDraft] = useState<RouteDraft>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { roles, auto_fallbacks, changed } = roleEdits(
    settings.roles,
    settings.auto_fallbacks,
    draft
  );
  const availableBackups = backupChoices(combos);
  const backupOptions = [
    { value: NONE, label: t('settings.router.routing.noBackup') },
    ...availableBackups.map((value) => ({ value, label: value })),
  ];
  const apply = async () => {
    setSaving(true);
    try {
      const saved = await onSave({ ...settings, roles, auto_fallbacks });
      setFailed(!saved);
      if (saved) setDraft({});
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const up = status.state === 'running' || status.state === 'external';
  const usedFor: Record<ComboRole, string> = {
    planner: t('settings.router.routing.usedFor.planner'),
    coder: t('settings.router.routing.usedFor.coder'),
    reviewer: t('settings.router.routing.usedFor.reviewer'),
    fast: t('settings.router.routing.usedFor.fast'),
  };

  const setEnabled = (enabled: boolean) =>
    onSave({
      ...settings,
      route_agents: enabled,
    });

  const editRole = (
    role: ComboRole,
    route: string | null,
    backup: string | null
  ) => {
    setFailed(false);
    setDraft((current) => ({ ...current, [role]: { route, backup } }));
  };

  const setCliRouted = (agent: BaseCodingAgent, routed: boolean) => {
    const current = new Set(settings.bypassed_agents ?? []);
    if (routed) {
      current.delete(agent);
    } else {
      current.add(agent);
    }
    onSave({
      ...settings,
      bypassed_agents: Array.from(current),
    });
  };

  const options = [
    { value: NONE, label: t('settings.router.routing.agentDefault') },
    ...combos.map((c) => ({ value: c, label: 'Combo · ' + c })),
    ...policies.map((value) => ({ value, label: value })),
  ];

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-4xl space-y-double p-base">
        <section className="space-y-3">
          <SettingsCheckbox
            id="nine-router-route-agents"
            label={t('settings.router.routing.enable')}
            description={t('settings.router.routing.enableHint')}
            checked={settings.route_agents}
            onChange={setEnabled}
          />
          {settings.route_agents && !up && (
            <p className="flex items-center gap-2 text-sm text-warning">
              <WarningIcon className="size-icon-xs shrink-0" weight="fill" />
              {t('settings.router.routing.notRunning')}
            </p>
          )}
        </section>

        <RoutePreview settings={settings} status={status} />
        <section
          aria-labelledby="routing-roles"
          className={cn('space-y-2', !settings.route_agents && 'opacity-60')}
        >
          <div className="grid grid-cols-1 items-center gap-base md:grid-cols-[minmax(0,1fr)_13rem_13rem] px-base text-xs text-low">
            <h3 id="routing-roles" className="text-sm font-semibold text-high">
              {t('settings.router.routing.roles')}
            </h3>
            <span className="hidden md:block">
              {t('settings.router.routing.primary')}
            </span>
            <span className="hidden md:block">
              {t('settings.router.routing.backup')}
            </span>
          </div>
          <ul className="divide-y divide-border/60 rounded-sm border border-border">
            {ROLES.map((role) => {
              const value = roles[role];
              const backup = auto_fallbacks[role];
              const stale =
                !!backup && up && !availableBackups.includes(backup);
              const auto = value?.startsWith('auto/');
              const supported =
                value && status.fallback_policies?.includes(value);
              const missing =
                !!value && up && !options.some((o) => o.value === value);
              return (
                <li
                  key={role}
                  className="grid grid-cols-1 items-center gap-base px-base py-2 md:grid-cols-[minmax(0,1fr)_13rem_13rem]"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-sm font-semibold text-high">
                      {role}
                    </div>
                    <p className="text-xs text-low">{usedFor[role]}</p>
                    {settings.roles[role] !== value && (
                      <p className="mt-1 text-xs text-normal">
                        {settings.roles[role] ?? options[0].label} →{' '}
                        {value ?? options[0].label}
                      </p>
                    )}
                    {missing && (
                      <p className="mt-1 text-xs text-error">
                        {t(
                          auto
                            ? 'settings.router.routing.missingAuto'
                            : 'settings.router.routing.missingCombo',
                          {
                            name: value,
                          }
                        )}
                      </p>
                    )}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="md:hidden text-xs text-low">
                      {t('settings.router.routing.primary')}
                    </div>
                    <SettingsSelect
                      ariaLabel={
                        role + ' · ' + t('settings.router.routing.primary')
                      }
                      value={value ?? NONE}
                      options={options}
                      placeholder={value ?? undefined}
                      onChange={(v) =>
                        editRole(
                          role,
                          v || null,
                          backupFor(value, backup, v || null)
                        )
                      }
                      disabled={!settings.route_agents || saving}
                    />
                  </div>
                  {auto && (
                    <div className="min-w-0 space-y-1">
                      <div className="md:hidden text-xs text-low">
                        {t('settings.router.routing.backup')}
                      </div>
                      <SettingsSelect
                        ariaLabel={
                          role + ' · ' + t('settings.router.routing.backup')
                        }
                        value={backup ?? NONE}
                        options={backupOptions}
                        placeholder={backup ?? undefined}
                        onChange={(v) => editRole(role, value, v || null)}
                        disabled={
                          !settings.route_agents || saving || !up || !supported
                        }
                      />
                      {up && !missing && !supported && (
                        <p className="text-xs text-warning">
                          {t('settings.router.routing.blocked')}
                        </p>
                      )}
                      {stale && (
                        <p className="text-xs text-warning">
                          {t('settings.router.routing.missingBackup', {
                            name: backup,
                          })}
                        </p>
                      )}
                      {settings.auto_fallbacks[role] !== backup && (
                        <p className="text-xs text-low break-all">
                          {settings.auto_fallbacks[role] ??
                            backupOptions[0].label}{' '}
                          → {backup ?? backupOptions[0].label}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {changed.length > 0 && (
            <div className="flex flex-wrap items-center gap-base">
              <button
                type="button"
                className="rounded-sm bg-brand px-3 py-1.5 text-white disabled:opacity-50"
                disabled={
                  saving ||
                  !settings.route_agents ||
                  !up ||
                  changed.some(
                    (r) =>
                      (roles[r] &&
                        !options.some((o) => o.value === roles[r])) ||
                      (auto_fallbacks[r] !== null &&
                        !availableBackups.includes(auto_fallbacks[r]) &&
                        !!roles[r] &&
                        status.fallback_policies?.includes(roles[r]))
                  )
                }
                onClick={() => void apply()}
              >
                {t('settings.router.routing.applyRoles', {
                  total: changed.length,
                })}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setDraft({});
                  setFailed(false);
                }}
              >
                {t('settings.router.routing.cancelRoles')}
              </button>
              {failed && (
                <span role="alert" className="text-error">
                  {t('settings.router.routing.saveFailed')}
                </span>
              )}
            </div>
          )}
          {combos.length === 0 && !policies.length && up && (
            <p className="text-xs text-low">
              {t('settings.router.routing.noCombos')}
            </p>
          )}
        </section>

        <section
          aria-labelledby="cli-routing-bypass"
          className={cn('space-y-2', !settings.route_agents && 'opacity-60')}
        >
          <div className="space-y-0.5">
            <h3
              id="cli-routing-bypass"
              className="text-sm font-semibold text-high"
            >
              CLI Routing (Bypass Control)
            </h3>
            <p className="text-xs text-low">
              Choose which coding CLIs route through HiveRouter. Turn off to
              connect directly to the official provider and avoid proxy OAuth
              bans.
            </p>
          </div>
          <ul className="divide-y divide-border/60 rounded-sm border border-border">
            {CLI_ROUTING_ENTRIES.map((entry) => {
              const isRouted =
                !entry.directOnly &&
                settings.route_agents &&
                !isAgentBypassed(entry.agent, settings.bypassed_agents);
              const toggleDisabled = entry.directOnly || !settings.route_agents;

              return (
                <li
                  key={entry.agent}
                  className={cn(
                    'flex items-center justify-between gap-base px-base py-2.5',
                    entry.isNew && 'bg-brand/5'
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded border border-border/70 bg-secondary/60">
                      <AgentIcon agent={entry.agent} className="size-3.5" />
                    </span>
                    <span className="truncate text-sm font-medium text-high">
                      {entry.label}
                    </span>
                    <code className="rounded border border-border/70 bg-secondary/60 px-1.5 py-0.5 font-mono text-[11px] text-low">
                      {entry.cmd}
                    </code>
                    {entry.isNew && (
                      <span className="rounded border border-brand/40 bg-brand/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand">
                        NEW
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span
                      className={cn(
                        'hidden rounded border px-2 py-0.5 text-xs sm:inline-block',
                        isRouted
                          ? 'border-brand/40 bg-brand/15 text-brand'
                          : 'border-border/70 bg-secondary/60 text-low'
                      )}
                    >
                      {isRouted ? 'Via HiveRouter' : entry.directHint}
                    </span>
                    <Switch
                      checked={isRouted}
                      disabled={toggleDisabled}
                      aria-label={`Route ${entry.label} through HiveRouter`}
                      onCheckedChange={(checked) =>
                        setCliRouted(entry.agent, checked)
                      }
                    />
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-low">
            CLIs set to Direct ignore HiveRouter base URLs and role combos,
            using their native authentication instead.
          </p>
        </section>
      </div>
    </div>
  );
}

function RoutePreview({
  settings,
  status,
}: {
  settings: NineRouterSettings;
  status: NineRouterStatus;
}) {
  const { t } = useTranslation('settings');
  const [choice, choose] = useState('');
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [
      'router-preview',
      settings,
      status.state,
      status.combos,
      status.auto_policies,
    ],
    queryFn: nineRouterApi.preview,
    staleTime: 0,
    retry: false,
  });
  const agents = Array.from(new Set(data?.map((row) => row.agent))).sort();
  const firstPlanner = agents.find((id) =>
    data?.some((row) => row.agent === id && row.routed && row.phase === 'plan')
  );
  const agent = agents.includes(choice) ? choice : (firstPlanner ?? agents[0]);
  const rows = data?.filter((row) => row.agent === agent) ?? [];
  const primary = rows.filter(
    (row) => row.phase === 'plan' || row.phase === 'implementation'
  );
  const secondary = rows.filter((row) => !primary.includes(row));
  function renderRow(row: (typeof rows)[number]) {
    const [model, backup] = row.model?.split('~') ?? [];
    const label = t(`settings.router.routing.preview.${row.phase}`);
    const Icon = row.phase === 'plan' ? ClipboardTextIcon : CodeIcon;
    const pinned = row.source === 'profile' || row.source === 'phase';
    return (
      <div
        key={row.phase}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
      >
        <span className="flex w-32 items-center gap-2 font-medium text-high">
          {primary.includes(row) && (
            <Icon className="size-4 shrink-0 text-brand" aria-hidden />
          )}
          {label}
        </span>
        {row.profile !== '—' && (
          <span className="min-w-16 rounded bg-primary px-2 py-0.5 text-center font-mono text-xs text-normal break-all">
            {row.profile}
          </span>
        )}
        <ArrowRightIcon className="size-3.5 text-low" aria-hidden />
        <span className="break-all font-mono text-high">
          {model || t('settings.router.routing.agentDefault')}
        </span>
        {pinned && (
          <span className="text-xs text-low">
            {t(`settings.router.routing.preview.${row.source}`)}
          </span>
        )}
        {row.unavailable && (
          <span className="text-xs text-warning">
            {t('settings.router.routing.preview.unavailable')}
          </span>
        )}
        {backup && (
          <span className="ml-auto break-all text-xs text-low">
            {t('settings.router.routing.backup')} · {backup}
          </span>
        )}
      </div>
    );
  }
  return (
    <section
      aria-busy={isFetching}
      className="rounded-lg border border-border bg-secondary px-base py-2"
    >
      <div className="flex flex-wrap gap-2 items-center pb-2 border-b border-border">
        <h3 className="text-sm font-semibold text-high">
          {t('settings.router.routing.preview.title')}
        </h3>
        {agent && (
          <div className="min-w-48">
            <SettingsSelect
              ariaLabel={t('settings.router.routing.preview.agent')}
              value={agent}
              options={agents.map((value) => ({
                value,
                label:
                  CLI_ROUTING_ENTRIES.find((e) => e.agent === value)?.label ??
                  value.replaceAll('_', ' '),
              }))}
              onChange={choose}
            />
          </div>
        )}

        {rows.length > 0 && !rows[0].routed && (
          <span className="text-xs text-low">
            {t('settings.router.routing.preview.direct')}
          </span>
        )}
        <button
          type="button"
          className="ml-auto text-xs text-normal hover:underline"
          onClick={() =>
            void SettingsDialog.show({ initialSection: 'agents' })
              .finally(() => void refetch())
              .catch(() => undefined)
          }
        >
          {t('settings.router.routing.preview.manage')} ↗
        </button>
        <button
          type="button"
          className="p-1 text-low hover:text-high"
          aria-label={t('settings.router.routing.preview.refresh')}
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          <ArrowsClockwiseIcon className="size-4" />
        </button>
      </div>
      {error ? (
        <p role="alert" className="py-2 text-warning">
          {t('settings.router.routing.preview.error')}
        </p>
      ) : (
        <>
          <div className="divide-y divide-border/60">
            {primary.map(renderRow)}
          </div>
          {secondary.length > 0 && (
            <details key={agent} className="border-t border-border/60">
              <summary className="cursor-pointer pt-2 text-xs text-low hover:text-high">
                {secondary
                  .map((r) => t(`settings.router.routing.preview.${r.phase}`))
                  .join(' · ')}
              </summary>
              {secondary.map(renderRow)}
            </details>
          )}
        </>
      )}
    </section>
  );
}
