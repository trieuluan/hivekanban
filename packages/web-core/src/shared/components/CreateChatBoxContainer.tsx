import { getProjectRepoDefaults } from '@/shared/hooks/useProjectRepoDefaults';
import {
  useMemo,
  useCallback,
  useState,
  useEffect,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useDropzone } from 'react-dropzone';
import { GitBranchIcon } from '@phosphor-icons/react';
import { useCreateMode } from '@/shared/hooks/useCreateMode';
import { kanbanApi } from '@/shared/lib/api';
import { AgentIcon } from '@/shared/components/AgentIcon';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import WYSIWYGEditor from '@/shared/components/WYSIWYGEditor';
import { useCreateWorkspace } from '@/shared/hooks/useCreateWorkspace';
import { useCreateAttachments } from '@/shared/hooks/useCreateAttachments';
import { useExecutorConfig } from '@/shared/hooks/useExecutorConfig';
import { getSortedExecutorVariantKeys } from '@/shared/lib/executor';
import {
  formatTargetBranchLabel,
  isDirectFolderBranch,
} from '@/shared/lib/directFolder';
import {
  toPrettyCase,
  splitMessageToTitleDescription,
} from '@/shared/lib/string';
import {
  PermissionPolicy,
  type BaseCodingAgent,
  type Config,
  type Repo,
} from 'shared/types';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { CreateChatBox } from '@vibe/ui/components/CreateChatBox';
import { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';
import { ChatSuggestionQuickToggle } from './ChatSuggestionQuickToggle';
import { CreateModeRepoPickerBar } from './CreateModeRepoPickerBar';
import {
  ModelSelectorContainer,
  useModelSelectorSummary,
} from '@/shared/components/ModelSelectorContainer';

function getRepoDisplayName(repo: Repo) {
  return repo.display_name || repo.name;
}

const BRANCH_LABEL_MAX_CHARS = 15;

function truncateBranchLabel(branch: string) {
  return branch.length > BRANCH_LABEL_MAX_CHARS
    ? `${branch.slice(0, BRANCH_LABEL_MAX_CHARS)}...`
    : branch;
}

export interface CreateSuggestionPluginProps {
  workspace: string;
  preferences: Config;
  vi: boolean;
  inline: boolean;
  delay: number;
}

interface CreateChatBoxContainerProps {
  requiredIssueId?: string;
  onWorkspaceCreated: (workspaceId: string) => void;
  renderSuggestionPlugin?: (props: CreateSuggestionPluginProps) => ReactNode;
}

export function CreateChatBoxContainer({
  requiredIssueId,
  onWorkspaceCreated,
  renderSuggestionPlugin,
}: CreateChatBoxContainerProps) {
  const { t, i18n } = useTranslation('common');
  const isVi = (i18n.resolvedLanguage ?? i18n.language).startsWith('vi');
  const { profiles, config } = useUserSystem();
  const { activeWorkspaces } = useWorkspaceContext();
  const {
    repos,
    targetBranches,
    setTargetBranch,
    message,
    setMessage,
    clearDraft,
    hasInitialValue,
    hasResolvedInitialRepoDefaults,
    linkedIssue,
    clearLinkedIssue,
    preferredExecutorConfig,
    executorConfig: draftConfig,
    setExecutorConfig: setDraftConfig,
    attachments: draftAttachments,
    setAttachments: setDraftAttachments,
  } = useCreateMode();

  const { createWorkspace } = useCreateWorkspace();
  const hasSelectedRepos = repos.length > 0;
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [hasInitializedStep, setHasInitializedStep] = useState(false);
  const [isSelectingRepos, setIsSelectingRepos] = useState(true);

  useEffect(() => {
    if (!hasInitialValue || hasInitializedStep) return;
    if (!hasSelectedRepos && !hasResolvedInitialRepoDefaults) return;

    setIsSelectingRepos(!hasSelectedRepos);
    setHasInitializedStep(true);
  }, [
    hasInitialValue,
    hasInitializedStep,
    hasSelectedRepos,
    hasResolvedInitialRepoDefaults,
  ]);

  const showRepoPickerStep = !hasSelectedRepos || isSelectingRepos;
  const showChatStep = hasSelectedRepos && !isSelectingRepos;

  const { data: projectBases } = useQuery({
    queryKey: ['create-mode-project-bases', linkedIssue?.remoteProjectId],
    enabled: Boolean(linkedIssue?.remoteProjectId),
    queryFn: () => getProjectRepoDefaults(linkedIssue!.remoteProjectId),
  });
  const projectBase = (repo: (typeof repos)[number]) =>
    projectBases?.find((r) => r.repo_id === repo.id)?.target_branch ||
    repo.default_target_branch ||
    'main';
  const { data: parentBranchHint } = useQuery<{
    parentSimpleId: string;
    parentBranch: string;
  } | null>({
    queryKey: ['create-mode-parent-branch-hint', linkedIssue?.issueId],
    enabled: Boolean(linkedIssue?.issueId),
    staleTime: 15_000,
    queryFn: async () => {
      if (!linkedIssue?.issueId) return null;
      try {
        const issue = await kanbanApi.getIssue(linkedIssue.issueId);
        if (!issue.parent_issue_id) return null;
        const [parentIssue, parentLineage] = await Promise.all([
          kanbanApi.getIssue(issue.parent_issue_id),
          kanbanApi.getIssueWorkspaceLineage(issue.parent_issue_id),
        ]);
        const tips = parentLineage.filter((n) => n.isLeafTip);
        const tip = tips.length === 1 ? tips[0] : null;
        if (!tip || isDirectFolderBranch(tip.branch)) return null;
        return {
          parentSimpleId: parentIssue.simple_id,
          parentBranch: tip.branch,
        };
      } catch {
        return null;
      }
    },
  });

  const isTargetingParentBranch = Boolean(
    parentBranchHint &&
      repos.some((r) => targetBranches[r.id] === parentBranchHint.parentBranch)
  );
  const hasDirectSelectedRepo = repos.some((r) =>
    isDirectFolderBranch(targetBranches[r.id])
  );

  // Attachment handling - insert markdown and track attachment IDs
  const handleInsertMarkdown = useCallback(
    (markdown: string) => {
      const newMessage = message.trim()
        ? `${message}\n\n${markdown}`
        : markdown;
      setMessage(newMessage);
    },
    [message, setMessage]
  );

  const { uploadFiles, getAttachmentIds, clearAttachments, localAttachments } =
    useCreateAttachments(
      handleInsertMarkdown,
      draftAttachments,
      setDraftAttachments
    );

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      if (acceptedFiles.length > 0) {
        uploadFiles(acceptedFiles);
      }
    },
    [uploadFiles]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    disabled: createWorkspace.isPending || !hasSelectedRepos,
    noClick: true,
    noKeyboard: true,
  });

  const scratchConfig = useMemo(() => {
    if (!hasInitialValue) return undefined; // still loading
    return draftConfig ?? null;
  }, [hasInitialValue, draftConfig]);

  const {
    executorConfig,
    effectiveExecutor,
    selectedVariant,
    executorOptions,
    variantOptions,
    presetOptions,
    setOverrides: setExecutorOverrides,
  } = useExecutorConfig({
    profiles,
    lastUsedConfig: preferredExecutorConfig,
    scratchConfig,
    configExecutorProfile: config?.executor_profile,
    onPersist: (cfg) => setDraftConfig(cfg),
  });

  const repoId = repos.length === 1 ? repos[0]?.id : undefined;
  const repoSummaryLabel = useMemo(() => {
    if (repos.length === 1) {
      const repo = repos[0];
      if (!repo) return '0 repositories selected';
      const selectedBranch = targetBranches[repo.id];
      const branch = selectedBranch
        ? isDirectFolderBranch(selectedBranch)
          ? 'Trực tiếp trên Folder'
          : truncateBranchLabel(selectedBranch)
        : 'Select branch';
      return `${getRepoDisplayName(repo)} · ${branch}`;
    }

    return `${repos.length} repositories selected`;
  }, [repos, targetBranches]);

  const repoSummaryTitle = useMemo(
    () =>
      repos
        .map((repo) => {
          const rawBranch = targetBranches[repo.id];
          const branch = rawBranch
            ? formatTargetBranchLabel(rawBranch, 'Trực tiếp trên Folder')
            : 'Select branch';
          return `${getRepoDisplayName(repo)} (${branch})`;
        })
        .join('\n'),
    [repos, targetBranches]
  );

  const hasSelectedBranchesForAllRepos = repos.every(
    (repo) => !!targetBranches[repo.id]
  );

  // Determine if we can submit
  const canSubmit =
    (!requiredIssueId || linkedIssue?.issueId === requiredIssueId) &&
    hasSelectedRepos &&
    hasSelectedBranchesForAllRepos &&
    message.trim().length > 0 &&
    effectiveExecutor !== null;

  const handlePresetSelect = (presetId: string | null) => {
    if (!effectiveExecutor) return;
    setDraftConfig({
      ...draftConfig,
      executor: effectiveExecutor,
      variant: presetId,
    });
  };

  const handleCustomise = () => {
    SettingsDialog.show({ initialSection: 'agents' });
  };

  // Handle executor change - use saved variant if switching to default executor
  const handleExecutorChange = useCallback(
    (executor: BaseCodingAgent) => {
      const executorProfile = profiles?.[executor];
      if (!executorProfile) {
        setDraftConfig({ executor, variant: null });
        return;
      }

      const variants = getSortedExecutorVariantKeys(executorProfile);
      let targetVariant: string | null = null;

      // If switching to user's default executor, use their saved variant
      if (
        config?.executor_profile?.executor === executor &&
        config?.executor_profile?.variant
      ) {
        const savedVariant = config.executor_profile.variant;
        if (variants.includes(savedVariant)) {
          targetVariant = savedVariant;
        }
      }

      // Fallback to DEFAULT or first available
      if (!targetVariant) {
        targetVariant = variants.includes('DEFAULT')
          ? 'DEFAULT'
          : (variants[0] ?? null);
      }

      setDraftConfig({ executor, variant: targetVariant });
    },
    [profiles, setDraftConfig, config?.executor_profile]
  );

  // Handle submit
  const handleSubmit = useCallback(async () => {
    setHasAttemptedSubmit(true);
    if (!canSubmit || !executorConfig) return;

    if (repos.some((r) => isDirectFolderBranch(targetBranches[r.id]))) {
      const runningDirectWs = activeWorkspaces.find(
        (w) => w.isRunning && isDirectFolderBranch(w.branch)
      );
      if (runningDirectWs) {
        const confirmRes = await ConfirmDialog.show({
          title: 'Đang có Agent chạy trên Folder trực tiếp',
          message: `Workspace "${runningDirectWs.name || 'Đang chạy'}" hiện vẫn đang chỉnh sửa trên chế độ Folder trực tiếp (không tách worktree riêng). Chạy song song 2 Agent cùng lúc trên cùng thư mục có thể ghi đè file của nhau.`,
          confirmText: 'Vẫn chạy song song',
          cancelText: 'Chờ làm xong',
          variant: 'destructive',
        });
        if (confirmRes !== 'confirmed') return;
      }
    }

    const { title } = splitMessageToTitleDescription(message);
    const usesStackedParentBranch = Boolean(
      parentBranchHint &&
        repos.some(
          (r) => targetBranches[r.id] === parentBranchHint.parentBranch
        )
    );
    const data = {
      executor_config: executorConfig,
      name: title,
      prompt: message,
      repos: repos.map((r) => ({
        repo_id: r.id,
        target_branch: targetBranches[r.id]!,
      })),
      linked_issue: linkedIssue
        ? {
            remote_project_id: linkedIssue.remoteProjectId,
            issue_id: linkedIssue.issueId,
          }
        : null,
      attachment_ids: getAttachmentIds(),
      base_from: parentBranchHint
        ? usesStackedParentBranch
          ? ('parent' as const)
          : ('root' as const)
        : undefined,
    };
    const linkToIssue = linkedIssue
      ? {
          remoteProjectId: linkedIssue.remoteProjectId,
          issueId: linkedIssue.issueId,
        }
      : undefined;

    const result = await createWorkspace.mutateAsync({
      data,
      linkToIssue,
    });

    if (result.workspace) {
      onWorkspaceCreated(result.workspace.id);
    }

    // Starting a task never changes project defaults. Those belong to project settings.
    clearAttachments();
    await clearDraft();
  }, [
    canSubmit,
    executorConfig,
    message,
    repos,
    targetBranches,
    createWorkspace,
    onWorkspaceCreated,
    getAttachmentIds,
    clearAttachments,
    clearDraft,
    linkedIssue,
    activeWorkspaces,
    parentBranchHint,
  ]);

  // Determine error to display
  const displayError =
    hasAttemptedSubmit && repos.length === 0
      ? 'Add at least one repository to create a workspace'
      : hasAttemptedSubmit && !hasSelectedBranchesForAllRepos
        ? 'Select a branch for every repository before creating a workspace'
        : createWorkspace.error
          ? createWorkspace.error instanceof Error
            ? createWorkspace.error.message
            : 'Failed to create workspace'
          : null;

  const selectorSummary = useModelSelectorSummary({
    agent: effectiveExecutor,
    workspaceId: undefined,
    presets: variantOptions,
    selectedPreset: selectedVariant,
    executorConfig,
    presetOptions,
    enabled: hasInitialValue,
  });

  // Wait for initial value to be applied before rendering
  // This ensures the editor mounts with content ready, so autoFocus works correctly
  if (!hasInitialValue) {
    return null;
  }

  return (
    <div className="ship-chat relative flex flex-1 flex-col bg-primary h-full">
      <div className="flex flex-1 items-center justify-center px-base">
        <div className="flex w-chat max-w-full flex-col gap-base">
          {showRepoPickerStep && (
            <>
              <h2 className="mb-double text-center text-4xl font-medium tracking-tight text-high">
                {t('createMode.headings.repoStep')}
              </h2>
              <CreateModeRepoPickerBar
                onContinueToPrompt={() => setIsSelectingRepos(false)}
              />
            </>
          )}

          {showChatStep && (
            <>
              <h2 className="mb-double text-center text-4xl font-medium tracking-tight text-high">
                {t('createMode.headings.chatStep')}
              </h2>

              {parentBranchHint && !hasDirectSelectedRepo && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-secondary/70 px-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <GitBranchIcon
                      className={
                        isTargetingParentBranch
                          ? 'size-3.5 shrink-0 text-sky-400'
                          : 'size-3.5 shrink-0 text-low'
                      }
                      weight="bold"
                    />
                    {isTargetingParentBranch ? (
                      <span className="truncate text-sky-300">
                        ↳ Nhánh nền: Kế thừa từ{' '}
                        <span className="font-ibm-plex-mono font-semibold">
                          {parentBranchHint.parentSimpleId}
                        </span>{' '}
                        ({truncateBranchLabel(parentBranchHint.parentBranch)})
                      </span>
                    ) : (
                      <span className="truncate text-normal">
                        Nhánh nền:{' '}
                        <span className="font-ibm-plex-mono">
                          {repos
                            .map((r) => targetBranches[r.id] || 'main')
                            .join(', ')}
                        </span>{' '}
                        (độc lập với {parentBranchHint.parentSimpleId})
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (isTargetingParentBranch) {
                        for (const r of repos) {
                          setTargetBranch(r.id, projectBase(r));
                        }
                      } else {
                        for (const r of repos) {
                          setTargetBranch(r.id, parentBranchHint.parentBranch);
                        }
                      }
                    }}
                    className="shrink-0 rounded border border-border bg-panel px-2 py-1 text-[11px] font-medium text-high hover:bg-secondary transition-colors"
                  >
                    {isTargetingParentBranch
                      ? `Đổi sang ${repos[0] ? projectBase(repos[0]) : 'main'} (Độc lập)`
                      : `↳ Dùng nhánh của ${parentBranchHint.parentSimpleId}`}
                  </button>
                </div>
              )}

              <div className="flex justify-center @container">
                <CreateChatBox
                  editor={{
                    value: message,
                    onChange: setMessage,
                  }}
                  renderEditor={({
                    value,
                    onChange,
                    onCmdEnter,
                    disabled,
                    repoIds,
                    repoId,
                    executor,
                    onPasteFiles,
                    localAttachments,
                  }) => (
                    <WYSIWYGEditor
                      placeholder={t('common:ui.describeTheTask')}
                      value={value}
                      onChange={onChange}
                      onCmdEnter={onCmdEnter}
                      disabled={disabled}
                      className="min-h-double max-h-[50vh] overflow-y-auto"
                      repoIds={repoIds}
                      repoId={repoId}
                      executor={executor}
                      composerPlugin={
                        renderSuggestionPlugin &&
                        config &&
                        config.chat_suggestions &&
                        !localAttachments?.length
                          ? renderSuggestionPlugin({
                              workspace:
                                linkedIssue?.title ?? repoSummaryLabel ?? '',
                              preferences: config,
                              vi: isVi,
                              inline: config.chat_suggestions,
                              delay: config.chat_suggestion_delay_ms,
                            })
                          : null
                      }
                      autoFocus
                      onPasteFiles={onPasteFiles}
                      localAttachments={localAttachments}
                      sendShortcut={config?.send_message_shortcut}
                    />
                  )}
                  agentIcon={
                    <AgentIcon
                      agent={effectiveExecutor}
                      className="size-icon-sm shrink-0"
                    />
                  }
                  chatSettingsSummary={
                    effectiveExecutor
                      ? {
                          label:
                            selectorSummary.label ||
                            toPrettyCase(effectiveExecutor),
                          leadingIcon: (
                            <AgentIcon
                              agent={effectiveExecutor}
                              className="size-icon-xs shrink-0"
                            />
                          ),
                          modeBadge:
                            selectorSummary.policy === PermissionPolicy.PLAN ? (
                              <span className="shrink-0 rounded-sm border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                Plan
                              </span>
                            ) : selectorSummary.policy ===
                              PermissionPolicy.SUPERVISED ? (
                              <span className="shrink-0 rounded-sm border border-border bg-primary px-1.5 py-0.5 text-[10px] font-medium text-low">
                                {t('modelSelector.permissionAsk')}
                              </span>
                            ) : undefined,
                        }
                      : undefined
                  }
                  onSend={handleSubmit}
                  isSending={createWorkspace.isPending}
                  disabled={!hasSelectedRepos}
                  executor={{
                    selected: effectiveExecutor,
                    options: executorOptions,
                    onChange: handleExecutorChange,
                  }}
                  formatExecutorLabel={toPrettyCase}
                  error={displayError}
                  repoIds={repos.map((r) => r.id)}
                  repoId={repoId}
                  modelSelector={
                    effectiveExecutor ? (
                      <ModelSelectorContainer
                        agent={effectiveExecutor}
                        workspaceId={undefined}
                        onAdvancedSettings={handleCustomise}
                        presets={variantOptions}
                        selectedPreset={selectedVariant}
                        onPresetSelect={handlePresetSelect}
                        onOverrideChange={setExecutorOverrides}
                        executorConfig={executorConfig}
                        presetOptions={presetOptions}
                        externalDiscovery={selectorSummary.discovery}
                      />
                    ) : undefined
                  }
                  onPasteFiles={uploadFiles}
                  localAttachments={localAttachments}
                  dropzone={{ getRootProps, getInputProps, isDragActive }}
                  suggestionControl={
                    <ChatSuggestionQuickToggle
                      hideNextPrompt
                      disabled={!hasSelectedRepos || createWorkspace.isPending}
                    />
                  }
                  onEditRepos={() => setIsSelectingRepos(true)}
                  repoSummaryLabel={repoSummaryLabel}
                  repoSummaryTitle={repoSummaryTitle}
                  linkedIssue={
                    !requiredIssueId && linkedIssue?.simpleId
                      ? {
                          simpleId: linkedIssue.simpleId,
                          title: linkedIssue.title ?? '',
                          onRemove: clearLinkedIssue,
                        }
                      : null
                  }
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
