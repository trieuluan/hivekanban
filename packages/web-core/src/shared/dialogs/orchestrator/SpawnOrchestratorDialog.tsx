import { CaptainInboxContext } from '@/shared/providers/CaptainInboxContext';
import { useContext, useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BaseCodingAgent } from 'shared/types';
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
import { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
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
  ({ projectId, projectName }) => {
    const modal = useModal();
    const Inbox = useContext(CaptainInboxContext);
    const appNavigation = useAppNavigation();
    const { t } = useTranslation('tasks');
    const queryClient = useQueryClient();

    const defaultName = projectName ?? 'Orchestrator';
    const [name, setName] = useState(defaultName);
    const [agent, setAgent] = useState<BaseCodingAgent>(loadCaptainAgent);
    // Set once the owner picks an agent in this dialog; until then the
    // project's existing captain decides the default (below).
    const agentChosen = useRef(false);
    const chooseAgent = (id: BaseCodingAgent) => {
      agentChosen.current = true;
      setAgent(id);
      try {
        localStorage.setItem(CAPTAIN_AGENT_STORAGE, id);
      } catch {
        // not persisted; fine
      }
    };
    const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
      loadDirectiveState()
    );
    const [resumeFallback, setResumeFallback] = useState(false);

    useEffect(() => {
      if (!modal.visible) {
        setConfirmRemove(false);
        setResumeFallback(false);
        setName(defaultName);
        setEnabled(loadDirectiveState());
      }
    }, [modal.visible, defaultName]);

    // The orchestrator is a singleton; detect a live one so we can offer to open
    // it instead of spawning. The backend enforces the singleton regardless.
    // A Codex captain is idle between ticks but still on, so ask the backend.
    const { data: status } = useQuery({
      queryKey: orchestratorStatusKey(projectId),
      queryFn: () => workspacesApi.orchestratorStatus(projectId),
      enabled: modal.visible,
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

    // Restarting a captain defaults to the agent it ran on, not to whatever
    // this browser last picked for some other captain. If the saved executor is
    // unsupported, fall back to the first installed captain-capable executor.
    useEffect(() => {
      if (!modal.visible) {
        agentChosen.current = false;
        return;
      }
      const previous = status?.executor;
      if (!agentChosen.current && previous) {
        setAgent(previous);
        return;
      }
      if (!agentChosen.current && executors.length > 0) {
        const currentInfo = executors.find((e) => e.executor === agent);
        if (!currentInfo || !currentInfo.supports_captain) {
          const fallback =
            executors.find((e) => e.supports_captain && e.installed) ??
            executors.find((e) => e.supports_captain);
          if (fallback) {
            setAgent(fallback.executor);
          }
        }
      }
    }, [modal.visible, status?.executor, executors, agent]);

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
        saveDirectiveState(next);
        return next;
      });
    };

    const spawnMutation = useMutation({
      mutationFn: async (newSession: boolean) => {
        return workspacesApi.spawnOrchestrator({
          prompt: composeOrchestratorPrompt(enabledIds),
          name: name.trim() || defaultName,
          executor: agent,
          new_session: newSession,
          ...(projectId ? { project_id: projectId } : {}),
        });
      },
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: workspaceSummaryKeys.all });
        queryClient.invalidateQueries({
          queryKey: orchestratorStatusKey(projectId),
        });
        queryClient.invalidateQueries({ queryKey: workspaceSessionKeys.all });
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
              {t('spawnOrchestrator.description')}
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
            {runningOrchestrator ? (
              <>
                <Button
                  variant="destructive"
                  onClick={() => closeMutation.mutate()}
                  disabled={busy}
                >
                  {closeMutation.isPending
                    ? t('spawnOrchestrator.closing')
                    : t('spawnOrchestrator.close')}
                </Button>
                <Button onClick={openRunning} disabled={busy}>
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
                    disabled={busy}
                  >
                    {t('spawnOrchestrator.newSession')}
                  </Button>
                )}
                <Button
                  onClick={() => spawnMutation.mutate(false)}
                  disabled={busy}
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
