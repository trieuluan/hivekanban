import { CaptainInboxContext } from '@/shared/providers/CaptainInboxContext';
import { useContext, useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CaptainProfileFields } from './CaptainProfileFields';
import {
  captainProfile,
  getLaunchPolicy,
  launchPolicyKey,
} from './captainProfile';
import { BaseCodingAgent, type ExecutorProfileId } from 'shared/types';
import { RobotIcon } from '@phosphor-icons/react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import { Button } from '@vibe/ui/components/Button';
import { Checkbox } from '@vibe/ui/components/Checkbox';
import { Label } from '@vibe/ui/components/Label';
import { Input } from '@vibe/ui/components/Input';
import { create, useModal } from '@ebay/nice-modal-react';
import { defineModal } from '@/shared/lib/modals';
import { workspacesApi } from '@/shared/lib/api';
import { getAgentName } from '@/shared/components/AgentIcon';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { workspaceSummaryKeys } from '@/shared/hooks/workspaceSummaryKeys';
import { syncCaptainSession } from '@/shared/hooks/useWorkspaceSessions';
import { useHostId } from '@/shared/providers/HostIdProvider';
import {
  ORCHESTRATOR_DIRECTIVES,
  composeOrchestratorPrompt,
  loadDirectiveState,
  saveDirectiveState,
} from '@/shared/lib/orchestrator/orchestratorOptions';
import { CaptainExecutorSelector } from './CaptainExecutorSelector';

export interface SpawnOrchestratorDialogProps {
  /** ADR-032: manage this project's captain instead of the global one. */
  projectId?: string;
  projectName?: string;
  preview?: ExecutorProfileId;
}

const CAPTAIN_AGENT_STORAGE = 'hivekanban.captainAgent';

function loadCaptainAgent(): BaseCodingAgent {
  try {
    const saved = localStorage.getItem(CAPTAIN_AGENT_STORAGE);
    if (
      saved &&
      Object.values(BaseCodingAgent).includes(saved as BaseCodingAgent)
    ) {
      return saved as BaseCodingAgent;
    }
  } catch {
    // storage unavailable: use the default
  }
  return BaseCodingAgent.CLAUDE_CODE;
}

export const orchestratorStatusKey = (projectId?: string | null) =>
  ['orchestrator', 'status', projectId ?? 'global'] as const;

export const orchestratorExecutorsKey = ['orchestrator', 'executors'] as const;

const SpawnOrchestratorDialogImpl = create<SpawnOrchestratorDialogProps>(
  ({ projectId, projectName, preview }) => {
    const modal = useModal();
    const Inbox = useContext(CaptainInboxContext);
    const appNavigation = useAppNavigation();
    const { t } = useTranslation('tasks');
    const queryClient = useQueryClient();
    const hostId = useHostId();

    const defaultName = projectName ?? 'Orchestrator';
    const [name, setName] = useState(defaultName);
    const [choice, setChoice] = useState<ExecutorProfileId>();
    const { t: tc } = useTranslation('settings', {
      keyPrefix: 'settings.captain',
    });
    const {
      data: policy,
      isFetching: loadingPolicy,
      isError: policyError,
      refetch: retryPolicy,
    } = useQuery({
      queryKey: launchPolicyKey,
      queryFn: getLaunchPolicy,
      enabled: modal.visible,
      retry: false,
    });
    const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
      loadDirectiveState()
    );
    const [resumeFallback, setResumeFallback] = useState(false);

    useEffect(() => {
      if (!modal.visible) {
        setConfirmRemove(false);
        setResumeFallback(false);
        setName(defaultName);
        setChoice(undefined);
        setEnabled(loadDirectiveState());
      }
    }, [modal.visible, defaultName]);

    // The orchestrator is a singleton; detect a live one so we can offer to open
    // it instead of spawning. The backend enforces the singleton regardless.
    // A Codex captain is idle between ticks but still on, so ask the backend.
    const { data: liveStatus, isLoading: checkingStatus } = useQuery({
      queryKey: orchestratorStatusKey(projectId),
      queryFn: () => workspacesApi.orchestratorStatus(projectId),
      enabled: modal.visible && !preview,
      refetchInterval: modal.visible ? 5000 : false,
    });
    const {
      data: executors = [],
      isLoading: executorsLoading,
      error: executorsError,
      refetch: refetchExecutors,
    } = useQuery({
      queryKey: orchestratorExecutorsKey,
      queryFn: () => workspacesApi.orchestratorExecutors(),
      enabled: modal.visible,
    });

    const status = preview ? undefined : liveStatus;
    const saved = preview ?? policy?.current.launch;
    const preferred =
      (status?.active ? status.executor : undefined) ??
      saved?.executor ??
      status?.executor ??
      loadCaptainAgent();
    const fallback =
      executors.find((e) => e.supports_captain && e.installed) ??
      executors.find((e) => e.supports_captain);
    const initial = executors.some(
      (e) => e.executor === preferred && e.supports_captain
    )
      ? preferred
      : (fallback?.executor ?? preferred);
    const profile = choice ?? captainProfile(saved, initial);
    const agent = profile.executor;
    const variants = policy?.profiles[agent] ?? [];
    const missing =
      !!profile.variant &&
      profile.variant !== 'DEFAULT' &&
      !variants.includes(profile.variant);
    const chooseAgent = (id: BaseCodingAgent) => {
      if (id !== agent) setChoice(captainProfile(saved, id));
    };
    // The status endpoint knows this scope's captain (project or global).
    const runningOrchestrator =
      status?.active && status.workspace_id
        ? { id: status.workspace_id }
        : null;
    const runningAgentLabel = status?.executor
      ? getAgentName(status.executor)
      : null;

    const idleOrchestrator =
      !status?.active && status?.workspace_id
        ? { id: status.workspace_id }
        : null;
    const [confirmRemove, setConfirmRemove] = useState(false);

    const enabledIds = useMemo(
      () => new Set(Object.keys(enabled).filter((id) => enabled[id])),
      [enabled]
    );

    const toggleDirective = (id: string, checked: boolean) => {
      setEnabled((prev) => {
        const next = { ...prev, [id]: checked };
        if (!preview) saveDirectiveState(next);
        return next;
      });
    };

    const spawnMutation = useMutation({
      mutationFn: async (newSession: boolean) => {
        return workspacesApi.spawnOrchestrator({
          prompt: composeOrchestratorPrompt(enabledIds),
          name: name.trim() || defaultName,
          executor: agent,
          variant: profile.variant ?? 'DEFAULT',
          new_session: newSession,
          ...(projectId ? { project_id: projectId } : {}),
        });
      },
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
        queryClient.invalidateQueries({
          queryKey: orchestratorStatusKey(projectId),
        });
        void syncCaptainSession(
          queryClient,
          hostId,
          data.workspace.id,
          data.session_id
        );
        if (data.resume_fallback) {
          setResumeFallback(true);
          return;
        }
        modal.hide();
        // A project's captain is shown beside its board; stay there.
        if (data.workspace && !projectId) {
          appNavigation.goToWorkspace(data.workspace.id);
        }
      },
    });

    const closeMutation = useMutation({
      mutationFn: async () => workspacesApi.closeOrchestrator(projectId),
      onSuccess: () => {
        // Refetching flips the dialog back to the spawn form once the now-closed
        // orchestrator stops reporting as running.
        queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
        queryClient.invalidateQueries({
          queryKey: orchestratorStatusKey(projectId),
        });
      },
    });

    const removeMutation = useMutation({
      mutationFn: async (workspaceId: string) =>
        workspacesApi.delete(workspaceId),
      onSuccess: () => {
        setConfirmRemove(false);
        queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
        queryClient.invalidateQueries({
          queryKey: orchestratorStatusKey(projectId),
        });
      },
    });

    const busy =
      spawnMutation.isPending ||
      closeMutation.isPending ||
      removeMutation.isPending;

    const cannotLaunch =
      busy ||
      loadingPolicy ||
      policyError ||
      checkingStatus ||
      missing ||
      !executors.some((e) => e.executor === agent && e.supports_captain);
    const handleOpenChange = (open: boolean) => {
      if (!open) modal.hide();
    };

    // Route "open" through the spawn endpoint so the backend decides reuse vs.
    // respawn: a genuinely live session is reused, a dead one (tmux gone) is
    // transparently replaced with a fresh session.
    const openRunning = () => spawnMutation.mutate(false);

    return (
      <Dialog
        open={modal.visible}
        onOpenChange={handleOpenChange}
        className="sm:max-w-[740px] max-h-[90vh] overflow-y-auto"
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <RobotIcon className="size-5" weight="fill" />
              {projectName
                ? t('spawnOrchestrator.titleProject', { name: projectName })
                : t('spawnOrchestrator.title')}
            </DialogTitle>
            <DialogDescription>
              {preview ? tc('previewHint') : t('spawnOrchestrator.description')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            {modal.visible && Inbox && status?.workspace_id && (
              <Inbox
                key={status.workspace_id}
                workspaceId={status.workspace_id}
              />
            )}
            {resumeFallback && (
              <p role="alert" className="text-sm text-destructive">
                {t('spawnOrchestrator.resumeFallback')}
              </p>
            )}
            {runningOrchestrator && (
              <div className="space-y-1 rounded-md border border-border bg-secondary/50 p-3 text-sm text-normal">
                <p>{t('spawnOrchestrator.existingRunning')}</p>
                {runningAgentLabel && (
                  <p className="text-xs text-low">
                    {status?.loop_interval_secs
                      ? t('spawnOrchestrator.runningOnLoop', {
                          agent: runningAgentLabel,
                          minutes: Math.round(status.loop_interval_secs / 60),
                        })
                      : t('spawnOrchestrator.runningOn', {
                          agent: runningAgentLabel,
                        })}
                  </p>
                )}
              </div>
            )}

            {idleOrchestrator && (
              <div className="space-y-2 rounded-md border border-border bg-secondary/50 p-3 text-sm text-normal">
                <p>{t('spawnOrchestrator.existingIdle')}</p>
                {confirmRemove ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex-1 text-xs text-low">
                      {t('spawnOrchestrator.removeConfirm')}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmRemove(false)}
                      disabled={busy}
                    >
                      {t('common:buttons.cancel')}
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => removeMutation.mutate(idleOrchestrator.id)}
                      disabled={busy}
                    >
                      {removeMutation.isPending
                        ? t('spawnOrchestrator.removing')
                        : t('spawnOrchestrator.remove')}
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmRemove(true)}
                    disabled={busy}
                  >
                    {t('spawnOrchestrator.removeStart')}
                  </Button>
                )}
                {removeMutation.error && (
                  <p className="text-xs text-destructive">
                    {removeMutation.error instanceof Error
                      ? removeMutation.error.message
                      : String(removeMutation.error)}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="orchestrator-name">
                {t('spawnOrchestrator.nameLabel')}
              </Label>
              <Input
                id="orchestrator-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!!runningOrchestrator}
              />
            </div>

            {!runningOrchestrator && (
              <div className="space-y-2">
                <Label id="captain-executor-selector-label">
                  {t('spawnOrchestrator.agentLabel')}
                </Label>
                <CaptainExecutorSelector
                  executors={executors}
                  selectedExecutor={agent}
                  onSelect={chooseAgent}
                  disabled={busy}
                  isLoading={executorsLoading}
                  error={executorsError}
                  onRetry={() => refetchExecutors()}
                  labelId="captain-executor-selector-label"
                />
                <fieldset disabled={busy || loadingPolicy}>
                  <CaptainProfileFields
                    showRouting
                    value={profile}
                    variants={variants}
                    onChange={setChoice}
                  />
                  <p className="text-xs text-low">{tc('once')}</p>
                  {policyError && (
                    <p role="alert">
                      {tc('error')}{' '}
                      <button
                        type="button"
                        className="text-brand"
                        onClick={() => void retryPolicy()}
                      >
                        {tc('retry')}
                      </button>
                    </p>
                  )}
                </fieldset>
                {agent === BaseCodingAgent.CODEX && (
                  <p className="text-xs text-low">
                    {t('spawnOrchestrator.codexModelNote')}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-3">
              <Label>{t('spawnOrchestrator.directivesLabel')}</Label>
              {ORCHESTRATOR_DIRECTIVES.map((directive) => (
                <div key={directive.id} className="flex items-start gap-2">
                  <Checkbox
                    id={`orchestrator-directive-${directive.id}`}
                    checked={!!enabled[directive.id]}
                    onCheckedChange={(checked) =>
                      toggleDirective(directive.id, checked === true)
                    }
                    disabled={!!runningOrchestrator}
                    className="mt-0.5"
                  />
                  <div className="space-y-0.5">
                    <Label
                      htmlFor={`orchestrator-directive-${directive.id}`}
                      className="font-normal"
                    >
                      {t(directive.labelKey)}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {t(directive.descriptionKey)}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {spawnMutation.error && (
              <div className="text-sm text-destructive">
                {spawnMutation.error instanceof Error
                  ? spawnMutation.error.message
                  : String(spawnMutation.error)}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => modal.hide()}
              disabled={busy}
            >
              {t('common:buttons.cancel')}
            </Button>
            {preview ? null : runningOrchestrator ? (
              <>
                <Button
                  variant="destructive"
                  onClick={() => closeMutation.mutate()}
                  disabled={cannotLaunch}
                >
                  {closeMutation.isPending
                    ? t('spawnOrchestrator.closing')
                    : t('spawnOrchestrator.close')}
                </Button>
                <Button onClick={openRunning} disabled={cannotLaunch}>
                  {spawnMutation.isPending
                    ? t('spawnOrchestrator.spawning')
                    : t('spawnOrchestrator.openRunning')}
                </Button>
              </>
            ) : (
              <>
                {idleOrchestrator && (
                  <Button
                    variant="outline"
                    onClick={() => spawnMutation.mutate(true)}
                    disabled={cannotLaunch}
                  >
                    {t('spawnOrchestrator.newSession')}
                  </Button>
                )}
                <Button
                  onClick={() => spawnMutation.mutate(false)}
                  disabled={cannotLaunch}
                >
                  {spawnMutation.isPending
                    ? t('spawnOrchestrator.spawning')
                    : t('spawnOrchestrator.spawn')}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const SpawnOrchestratorDialog = defineModal<
  SpawnOrchestratorDialogProps,
  void
>(SpawnOrchestratorDialogImpl);
