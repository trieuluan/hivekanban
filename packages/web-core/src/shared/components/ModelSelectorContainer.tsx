import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckIcon,
  FastForwardIcon,
  GearIcon,
  HandIcon,
  ListBulletsIcon,
  LockSimpleIcon,
  SlidersHorizontalIcon,
  type Icon,
} from '@phosphor-icons/react';
import { BaseCodingAgent, PermissionPolicy } from 'shared/types';
import type {
  ExecutorConfig,
  ModelInfo,
  ModelSelectorConfig,
} from 'shared/types';
import { toPrettyCase } from '@/shared/lib/string';
import { cn } from '@/shared/lib/utils';
import { useUniversalPlanStore } from '@/shared/stores/useUniversalPlanStore';
import { executorSupportsNativePlanPolicy } from '@/shared/lib/universalPlanPrompt';
import {
  getModelKey,
  getRecentModelEntries,
  getRecentReasoningByModel,
  touchRecentModel,
  updateRecentModelEntries,
  setRecentReasoning,
} from '@/shared/lib/recentModels';
import {
  getReasoningLabel,
  getSelectedModel,
  escapeAttributeValue,
  parseModelId,
  appendPresetModel,
  resolveDefaultModelId,
  isModelAvailable,
  resolveDefaultReasoningId,
} from '@/shared/lib/modelSelector';
import { useQuery } from '@tanstack/react-query';
import { sessionsApi, profilesApi } from '@/shared/lib/api';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { useHiveRouterRouting } from '@/shared/lib/hiveRouterRouting';
import { getResolvedTheme, useTheme } from '@/shared/hooks/useTheme';
import { useModelSelectorConfig } from '@/shared/hooks/useExecutorDiscovery';
import { ModelSelectorPopover } from '@vibe/ui/components/ModelSelectorPopover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTriggerButton,
} from '@vibe/ui/components/Dropdown';

interface ResolveModelSelectorStateParams {
  agent: BaseCodingAgent | null;
  presets: string[];
  selectedPreset: string | null;
  executorConfig: ExecutorConfig | null;
  presetOptions: ExecutorConfig | null | undefined;
  baseConfig: ModelSelectorConfig | null;
  loadingModels: boolean;
  recentReasoningByModel: Record<string, string> | null;
  isStoredPlan: boolean;
  issuePlanFirstActive?: boolean;
}

function resolveModelSelectorState({
  agent,
  presets,
  selectedPreset,
  executorConfig,
  presetOptions,
  baseConfig,
  loadingModels,
  recentReasoningByModel,
  isStoredPlan,
  issuePlanFirstActive = false,
}: ResolveModelSelectorStateParams) {
  const resolvedPreset =
    selectedPreset ??
    (presets.includes('DEFAULT') ? 'DEFAULT' : (presets[0] ?? null));

  const config = appendPresetModel(baseConfig, presetOptions?.model_id);
  const availableProviderIds = config?.providers.map((item) => item.id) ?? [];
  const hasProviders = availableProviderIds.length > 0;
  const providerIdMap = new Map(
    availableProviderIds.map((id) => [id.toLowerCase(), id])
  );
  const resolveProviderId = (value?: string | null) =>
    value ? (providerIdMap.get(value.toLowerCase()) ?? null) : null;

  const { providerId: configProviderId, modelId: configModelId } = parseModelId(
    executorConfig?.model_id,
    hasProviders
  );
  const fallbackProviderId = availableProviderIds[0] ?? null;
  const resolvedConfigProviderId = resolveProviderId(configProviderId);

  const { providerId: presetProviderId, modelId: presetModelId } = parseModelId(
    presetOptions?.model_id,
    hasProviders
  );
  const resolvedPresetProviderId = resolveProviderId(presetProviderId);

  const hasDefaultModel = Boolean(config?.default_model);
  const selectedProviderId =
    resolvedConfigProviderId ??
    resolvedPresetProviderId ??
    (hasDefaultModel ? fallbackProviderId : null);

  const defaultModelId = config
    ? resolveDefaultModelId(
        config.models,
        selectedProviderId,
        config.default_model,
        hasProviders
      )
    : null;

  const presetModelMatchesProvider =
    !selectedProviderId ||
    !resolvedPresetProviderId ||
    resolvedPresetProviderId === selectedProviderId;
  const resolvedPresetModelId = presetModelMatchesProvider
    ? presetModelId
    : null;

  const selectedModelId = (() => {
    const candidate = configModelId ?? resolvedPresetModelId ?? defaultModelId;
    if (!candidate || !config || !selectedProviderId) return candidate;
    const hasMatch = isModelAvailable(config, selectedProviderId, candidate);
    return hasMatch
      ? candidate
      : resolveDefaultModelId(
          config.models,
          selectedProviderId,
          config.default_model,
          hasProviders
        );
  })();

  const selectedModel = config
    ? getSelectedModel(config.models, selectedProviderId, selectedModelId)
    : null;

  let recentReasoningId: string | null = null;
  if (selectedModel && recentReasoningByModel) {
    const key = selectedModel.provider_id
      ? `${selectedModel.provider_id}/${selectedModel.id}`
      : selectedModel.id;
    const keyLower = key.toLowerCase();
    for (const [k, v] of Object.entries(recentReasoningByModel)) {
      if (
        k.toLowerCase() === keyLower &&
        selectedModel.reasoning_options.some((o) => o.id === v)
      ) {
        recentReasoningId = v;
        break;
      }
    }
  }

  const selectedReasoningId =
    executorConfig?.reasoning_id ??
    (resolvedPresetModelId && selectedModelId === resolvedPresetModelId
      ? (presetOptions?.reasoning_id ?? null)
      : null) ??
    recentReasoningId ??
    resolveDefaultReasoningId(selectedModel?.reasoning_options ?? []);

  const defaultAgentId =
    config?.agents.find((entry) => entry.is_default)?.id ?? null;

  const selectedAgentId =
    executorConfig?.agent_id !== undefined
      ? executorConfig.agent_id
      : (presetOptions?.agent_id ?? defaultAgentId);

  const supportsNativePlan = executorSupportsNativePlanPolicy(agent);
  const supportsPermissions = (config?.permissions.length ?? 0) > 0;
  const basePermissionPolicy = supportsPermissions
    ? (presetOptions?.permission_policy ?? config?.permissions[0] ?? null)
    : null;
  const rawPermissionPolicy = supportsPermissions
    ? (executorConfig?.permission_policy ?? basePermissionPolicy)
    : !config || loadingModels
      ? (executorConfig?.permission_policy ??
        presetOptions?.permission_policy ??
        null)
      : null;

  const isPlanActive =
    rawPermissionPolicy === PermissionPolicy.PLAN ||
    executorConfig?.permission_policy === PermissionPolicy.PLAN ||
    presetOptions?.permission_policy === PermissionPolicy.PLAN ||
    (!supportsNativePlan && selectedPreset === 'PLAN') ||
    Boolean(issuePlanFirstActive) ||
    isStoredPlan;
  const permissionPolicy = isPlanActive
    ? PermissionPolicy.PLAN
    : rawPermissionPolicy;

  const displaySelectedModel =
    config && (loadingModels || config.models.length > 0)
      ? getSelectedModel(config.models, selectedProviderId, selectedModelId)
      : null;

  return {
    resolvedPreset,
    config,
    selectedProviderId,
    selectedModelId,
    configModelId,
    resolvedPresetModelId,
    selectedModel,
    displaySelectedModel,
    selectedReasoningId,
    selectedAgentId,
    supportsNativePlan,
    supportsPermissions,
    rawPermissionPolicy,
    permissionPolicy,
  };
}

export interface ModelSelectorSummaryState {
  label: string;
  policy: PermissionPolicy | null;
  discovery: ReturnType<typeof useModelSelectorConfig>;
}

interface UseModelSelectorSummaryParams {
  agent: BaseCodingAgent | null;
  workspaceId: string | undefined;
  sessionId?: string;
  presets: string[];
  selectedPreset: string | null;
  executorConfig: ExecutorConfig | null;
  presetOptions: ExecutorConfig | null | undefined;
  issuePlanFirstActive?: boolean;
  enabled?: boolean;
}

/**
 * Computes the closed trigger pill summary (CLI + Model + Thinking + Plan/Ask policy)
 * outside `<PopoverContent>` so it renders immediately on initial page load without
 * requiring the user to open the popover first, and shares the live discovery stream.
 */
export function useModelSelectorSummary({
  agent,
  workspaceId,
  sessionId,
  presets,
  selectedPreset,
  executorConfig,
  presetOptions,
  issuePlanFirstActive = false,
  enabled = true,
}: UseModelSelectorSummaryParams): ModelSelectorSummaryState {
  const { t } = useTranslation('common');
  const { profiles } = useUserSystem();
  const discovery = useModelSelectorConfig(enabled ? agent : null, {
    workspaceId: sessionId ? workspaceId : undefined,
    sessionId,
  });
  const isStoredPlan = useUniversalPlanStore((s) =>
    workspaceId ? Boolean(s.planModeByWorkspace[workspaceId]) : false
  );
  const recentReasoningByModel = getRecentReasoningByModel(profiles, agent);

  const resolved = useMemo(
    () =>
      resolveModelSelectorState({
        agent,
        presets,
        selectedPreset,
        executorConfig,
        presetOptions,
        baseConfig: discovery.config,
        loadingModels: discovery.loadingModels,
        recentReasoningByModel,
        isStoredPlan,
        issuePlanFirstActive,
      }),
    [
      agent,
      presets,
      selectedPreset,
      executorConfig,
      presetOptions,
      discovery.config,
      discovery.loadingModels,
      recentReasoningByModel,
      isStoredPlan,
      issuePlanFirstActive,
    ]
  );

  const label = useMemo(() => {
    const cliName = agent ? toPrettyCase(agent) : null;
    const hasModels = (resolved.config?.models.length ?? 0) > 0;
    const explicitFallbackModel =
      resolved.configModelId ?? resolved.resolvedPresetModelId ?? null;
    const modelLabelBase =
      discovery.loadingModels && !hasModels
        ? explicitFallbackModel
        : (resolved.displaySelectedModel?.name ??
          resolved.selectedModelId ??
          t('modelSelector.default'));
    const reasoningLabel = resolved.displaySelectedModel
      ? getReasoningLabel(
          resolved.displaySelectedModel.reasoning_options,
          resolved.selectedReasoningId
        )
      : null;

    return [cliName, modelLabelBase, reasoningLabel]
      .filter(Boolean)
      .join(' · ');
  }, [agent, discovery.loadingModels, resolved, t]);

  return {
    label,
    policy: resolved.permissionPolicy,
    discovery,
  };
}

interface ModelSelectorContainerProps {
  agent: BaseCodingAgent | null;
  workspaceId: string | undefined;
  sessionId?: string;
  onAdvancedSettings: () => void;
  presets: string[];
  selectedPreset: string | null;
  onPresetSelect: (presetId: string | null) => void;
  onOverrideChange: (partial: Partial<ExecutorConfig>) => void;
  executorConfig: ExecutorConfig | null;
  presetOptions: ExecutorConfig | null | undefined;
  /** Show the agent as a fixed label (the captain must keep its own agent). */
  lockAgent?: boolean;
  /** Show the active CLI name inside Row 1 (used in active sessions without executor dropdown). */
  showAgentBadge?: boolean;
  issuePlanFirstActive?: boolean;
  onIssuePlanFirstChange?: (enabled: boolean) => void;
  externalDiscovery?: ReturnType<typeof useModelSelectorConfig>;
}

export function ModelSelectorContainer({
  agent,
  workspaceId,
  sessionId,
  onAdvancedSettings,
  presets,
  selectedPreset,
  onPresetSelect,
  onOverrideChange,
  executorConfig,
  presetOptions,
  lockAgent = false,
  showAgentBadge = false,
  issuePlanFirstActive = false,
  onIssuePlanFirstChange,
  externalDiscovery,
}: ModelSelectorContainerProps) {
  const { t, i18n } = useTranslation('common');
  const { theme } = useTheme();
  const resolvedTheme = getResolvedTheme(theme);
  const [isOpen, setIsOpen] = useState(false);
  const vi = i18n.language.startsWith('vi');
  const { data: effective, isError: policyError } = useQuery({
    queryKey: ['permissions', sessionId],
    enabled: !!sessionId,
    queryFn: () => sessionsApi.getPermissions(sessionId!),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedProviderId, setExpandedProviderId] = useState('');
  const { profiles, setProfiles, reloadSystem } = useUserSystem();
  const hiveRouter = useHiveRouterRouting(agent);
  const hiveRouterRoleCombo = hiveRouter.isRouted
    ? lockAgent
      ? hiveRouter.defaultPlannerCombo
      : hiveRouter.defaultCoderCombo
    : null;
  const hiveRouterModelAliases = useMemo(() => {
    if (
      !hiveRouter.isRouted ||
      (agent !== BaseCodingAgent.CLAUDE_CODE &&
        agent !== BaseCodingAgent.CLAUDE_CODE_HEADED)
    ) {
      return undefined;
    }
    const aliases: Record<string, string> = {};
    if (hiveRouter.defaultFastCombo)
      aliases.haiku = '→ ' + hiveRouter.defaultFastCombo;
    if (hiveRouter.defaultPlannerCombo) {
      aliases.opus = '→ ' + hiveRouter.defaultPlannerCombo;
      aliases['opus[1m]'] = aliases.opus;
    }
    if (hiveRouter.defaultCoderCombo)
      aliases.sonnet = '→ ' + hiveRouter.defaultCoderCombo;
    return aliases;
  }, [
    agent,
    hiveRouter.isRouted,
    hiveRouter.defaultFastCombo,
    hiveRouter.defaultPlannerCombo,
    hiveRouter.defaultCoderCombo,
  ]);
  const defaultLabel = t('modelSelector.default');
  const loadingLabel = t('states.loading');

  const permissionMetaByPolicy: Record<
    PermissionPolicy,
    { label: string; icon: Icon }
  > = {
    [PermissionPolicy.AUTO]: {
      label: t('modelSelector.permissionAuto'),
      icon: FastForwardIcon,
    },
    [PermissionPolicy.SUPERVISED]: {
      label: t('modelSelector.permissionAsk'),
      icon: HandIcon,
    },
    [PermissionPolicy.PLAN]: {
      label: t('modelSelector.permissionPlan'),
      icon: ListBulletsIcon,
    },
  };

  const fallbackDiscovery = useModelSelectorConfig(
    externalDiscovery ? null : agent,
    {
      workspaceId: sessionId ? workspaceId : undefined,
      sessionId,
    }
  );
  const {
    config: baseConfig,
    loadingModels,
    error: streamError,
  } = externalDiscovery ?? fallbackDiscovery;

  useEffect(() => {
    if (streamError) {
      console.error('Failed to fetch model config', streamError);
    }
  }, [streamError]);

  const recentReasoningByModel = getRecentReasoningByModel(profiles, agent);
  const isStoredPlan = useUniversalPlanStore((s) =>
    workspaceId ? Boolean(s.planModeByWorkspace[workspaceId]) : false
  );
  const previousPolicy = useUniversalPlanStore((s) =>
    workspaceId ? s.previousPolicyByWorkspace[workspaceId] : undefined
  );
  const setPlanMode = useUniversalPlanStore((s) => s.setPlanMode);

  const {
    resolvedPreset,
    config,
    selectedProviderId,
    selectedModelId,
    displaySelectedModel,
    selectedReasoningId,
    selectedAgentId,
    supportsNativePlan,
    supportsPermissions,
    rawPermissionPolicy,
    permissionPolicy,
  } = useMemo(
    () =>
      resolveModelSelectorState({
        agent,
        presets,
        selectedPreset,
        executorConfig,
        presetOptions,
        baseConfig,
        loadingModels,
        recentReasoningByModel,
        isStoredPlan,
        issuePlanFirstActive,
      }),
    [
      agent,
      presets,
      selectedPreset,
      executorConfig,
      presetOptions,
      baseConfig,
      loadingModels,
      recentReasoningByModel,
      isStoredPlan,
      issuePlanFirstActive,
    ]
  );

  // LRU persistence (on popover close)

  const recentModelEntries = getRecentModelEntries(profiles, agent);
  const pendingModelRef = useRef<ModelInfo | null>(null);
  const pendingReasoningRef = useRef<string | null>(null);

  const persistPendingSelections = useCallback(() => {
    if (!profiles || !agent) return;
    if (!pendingModelRef.current && !pendingReasoningRef.current) return;

    let nextProfiles = profiles;

    const model = pendingModelRef.current;
    if (model) {
      pendingModelRef.current = null;
      const current = getRecentModelEntries(nextProfiles, agent);
      const nextEntries = touchRecentModel(current, model);
      nextProfiles = updateRecentModelEntries(nextProfiles, agent, nextEntries);
    }

    const reasoningModel =
      model ??
      (selectedModelId && config
        ? getSelectedModel(config.models, selectedProviderId, selectedModelId)
        : null);
    if (pendingReasoningRef.current && reasoningModel) {
      nextProfiles = setRecentReasoning(
        nextProfiles,
        agent,
        reasoningModel,
        pendingReasoningRef.current
      );
      pendingReasoningRef.current = null;
    }

    if (nextProfiles !== profiles) {
      setProfiles(nextProfiles);
      void profilesApi
        .save(JSON.stringify({ executors: nextProfiles }, null, 2))
        .catch((error) => {
          console.error('Failed to save recent models', error);
          void reloadSystem();
        });
    }
  }, [
    agent,
    config,
    profiles,
    reloadSystem,
    selectedModelId,
    selectedProviderId,
    setProfiles,
  ]);

  const handleModelSelect = (modelId: string | null, providerId?: string) => {
    const modelOverride = (() => {
      if (!modelId) return null;
      if (providerId) return `${providerId}/${modelId}`;
      return modelId;
    })();
    onOverrideChange({ model_id: modelOverride });

    pendingModelRef.current =
      modelId && config
        ? (() => {
            const selectedId = modelId.toLowerCase();
            if (!providerId) {
              return (
                config.models.find((m) => m.id.toLowerCase() === selectedId) ??
                null
              );
            }
            const provider = providerId.toLowerCase();
            return (
              config.models.find(
                (m) =>
                  m.id.toLowerCase() === selectedId &&
                  m.provider_id?.toLowerCase() === provider
              ) ?? null
            );
          })()
        : null;
    pendingReasoningRef.current = null;
  };

  const handleReasoningSelect = (reasoningId: string | null) => {
    onOverrideChange({ reasoning_id: reasoningId });
    pendingReasoningRef.current = reasoningId;
  };

  const handleAgentSelect = (id: string | null) => {
    onOverrideChange({ agent_id: id });
  };

  const handlePermissionPolicyChange = (policy: PermissionPolicy) => {
    if (policy === PermissionPolicy.PLAN) {
      if (workspaceId) {
        setPlanMode(
          workspaceId,
          true,
          rawPermissionPolicy ?? undefined,
          selectedPreset
        );
      }
      if (!supportsNativePlan && presets.includes('PLAN')) {
        onPresetSelect?.('PLAN');
      }
      onIssuePlanFirstChange?.(true);
      onOverrideChange({ permission_policy: PermissionPolicy.PLAN });
      return;
    }

    if (workspaceId) {
      setPlanMode(workspaceId, false);
    }
    onIssuePlanFirstChange?.(false);
    if (!supportsNativePlan && selectedPreset === 'PLAN') {
      const fallbackPreset = presets.includes('DEFAULT')
        ? 'DEFAULT'
        : (presets[0] ?? null);
      onPresetSelect?.(fallbackPreset);
    }
    if (!supportsPermissions) return;
    if (
      policy === PermissionPolicy.SUPERVISED &&
      !config?.permissions.includes(PermissionPolicy.SUPERVISED)
    ) {
      return;
    }
    onOverrideChange({ permission_policy: policy });
  };

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSearchQuery('');
  }, [selectedProviderId]);

  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      return;
    }
    requestAnimationFrame(() => {
      const node = scrollRef.current;
      if (!node) return;
      if (selectedModelId && config) {
        const selected = getSelectedModel(
          config.models,
          selectedProviderId,
          selectedModelId
        );
        if (selected) {
          const key = getModelKey(selected);
          const selector = `[data-model-key="${escapeAttributeValue(key)}"]`;
          const target = node.querySelector(selector);
          if (target instanceof HTMLElement) {
            target.scrollIntoView({ block: 'nearest' });
            return;
          }
        }
      }
      if (!selectedModelId) {
        node.scrollTop = node.scrollHeight;
      }
    });
  }, [config, isOpen, selectedModelId, selectedProviderId]);

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (open) {
      const selected =
        selectedModelId && config
          ? getSelectedModel(config.models, selectedProviderId, selectedModelId)
          : null;
      setExpandedProviderId(selected?.provider_id ?? selectedProviderId ?? '');
    } else {
      persistPendingSelections();
    }
  };

  useEffect(() => {
    if (isOpen) return;
    persistPendingSelections();
  }, [isOpen, persistPendingSelections]);

  const presetLabel = resolvedPreset
    ? toPrettyCase(resolvedPreset)
    : defaultLabel;

  const computedReasoningLabel = displaySelectedModel
    ? getReasoningLabel(
        displaySelectedModel.reasoning_options,
        selectedReasoningId
      )
    : null;
  const computedModelLabelBase = loadingModels
    ? loadingLabel
    : (displaySelectedModel?.name ?? selectedModelId ?? defaultLabel);

  if (!config) {
    return (
      <div className="flex flex-col gap-2">
        <DropdownMenu>
          <DropdownMenuTriggerButton size="sm" label={loadingLabel} disabled />
        </DropdownMenu>
      </div>
    );
  }

  const showModelSelector = loadingModels || config.models.length > 0;
  const showDefaultOption = !config.default_model && config.models.length > 0;
  const reasoningOptions = displaySelectedModel?.reasoning_options ?? [];
  const reasoningLabel = computedReasoningLabel;
  const modelLabelBase = computedModelLabelBase;
  const modelLabel = reasoningLabel
    ? `${modelLabelBase} · ${reasoningLabel}`
    : modelLabelBase;

  const agentLabel = selectedAgentId
    ? (config.agents.find((entry) => entry.id === selectedAgentId)?.label ??
      toPrettyCase(selectedAgentId))
    : defaultLabel;

  const supportsSupervised = config.permissions.includes(
    PermissionPolicy.SUPERVISED
  );
  const effectiveMode =
    permissionPolicy ??
    (previousPolicy === PermissionPolicy.SUPERVISED && supportsSupervised
      ? PermissionPolicy.SUPERVISED
      : PermissionPolicy.AUTO);
  const modeHint =
    effectiveMode === PermissionPolicy.PLAN
      ? t('modelSelector.modeHintPlan')
      : effectiveMode === PermissionPolicy.SUPERVISED
        ? t('modelSelector.modeHintAsk')
        : t('modelSelector.modeHintAuto');

  return (
    <div className="flex flex-col gap-2.5 text-xs">
      {/* Row 1: Agent / Role + Labeled Preset */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {showAgentBadge && agent && (
            <span className="inline-flex h-7 items-center gap-1 rounded-sm border border-border bg-secondary px-2 text-xs font-medium text-high">
              <span className="text-low">{t('modelSelector.agent')}:</span>
              <span>{toPrettyCase(agent)}</span>
            </span>
          )}
          {lockAgent && selectedAgentId ? (
            // The captain runs as its own agent; switching it would drop its
            // board-coordination role, so it is shown but not selectable.
            <span
              className="inline-flex h-7 items-center gap-1 rounded-sm border border-border px-2 text-xs text-low"
              title={t('modelSelector.agentLocked')}
              aria-label={`${t('modelSelector.agent')}: ${agentLabel}. ${t('modelSelector.agentLocked')}`}
            >
              <LockSimpleIcon className="size-3" aria-hidden="true" />
              {agentLabel}
            </span>
          ) : (
            config.agents.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTriggerButton
                  size="sm"
                  label={`${t('modelSelector.role')}: ${agentLabel}`}
                />
                <DropdownMenuContent align="start">
                  <DropdownMenuLabel>
                    {t('modelSelector.role')}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    icon={selectedAgentId === null ? CheckIcon : undefined}
                    onClick={() => handleAgentSelect(null)}
                  >
                    {t('modelSelector.default')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {config.agents.map((agentOption) => (
                    <DropdownMenuItem
                      key={agentOption.id}
                      icon={
                        agentOption.id === selectedAgentId
                          ? CheckIcon
                          : undefined
                      }
                      onClick={() => handleAgentSelect(agentOption.id)}
                    >
                      {agentOption.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )
          )}
        </div>

        <DropdownMenu>
          <DropdownMenuTriggerButton
            size="sm"
            icon={SlidersHorizontalIcon}
            label={`${t('modelSelector.preset')}: ${presetLabel}`}
          />
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>{t('modelSelector.preset')}</DropdownMenuLabel>
            {presets.length > 0 ? (
              presets.map((preset) => (
                <DropdownMenuItem
                  key={preset}
                  icon={preset === resolvedPreset ? CheckIcon : undefined}
                  onClick={() => onPresetSelect?.(preset)}
                >
                  {toPrettyCase(preset)}
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem disabled>{presetLabel}</DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem icon={GearIcon} onClick={onAdvancedSettings}>
              {t('modelSelector.custom')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Row 2: Model */}
      {showModelSelector && (
        <div className="flex items-center gap-2 pt-2 border-t border-border/70">
          <span className="shrink-0 text-xs font-medium text-low min-w-[54px]">
            {t('modelSelector.model')}
          </span>
          <div className="flex-1 min-w-0">
            <ModelSelectorPopover
              isOpen={isOpen}
              onOpenChange={handleOpenChange}
              trigger={
                <DropdownMenuTriggerButton
                  size="sm"
                  label={modelLabel}
                  disabled={loadingModels}
                  className="w-full justify-between"
                />
              }
              config={config}
              error={streamError}
              selectedProviderId={selectedProviderId}
              selectedModelId={selectedModelId}
              selectedReasoningId={selectedReasoningId}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onModelSelect={handleModelSelect}
              onReasoningSelect={handleReasoningSelect}
              recentModelEntries={recentModelEntries}
              showDefaultOption={showDefaultOption}
              hiveRouterRoleCombo={hiveRouterRoleCombo}
              hiveRouterCombos={
                hiveRouter.isRouted ? hiveRouter.combos : undefined
              }
              hiveRouterModelAliases={hiveRouterModelAliases}
              onSelectHiveRouterCombo={(combo) => {
                onOverrideChange({ model_id: combo, reasoning_id: null });
                setIsOpen(false);
              }}
              onSelectDefault={() => handleModelSelect(null)}
              scrollRef={scrollRef}
              expandedProviderId={expandedProviderId}
              onExpandedProviderIdChange={setExpandedProviderId}
              resolvedTheme={resolvedTheme}
            />
          </div>
        </div>
      )}

      {/* Row 3: 1-Click Thinking / Reasoning Effort */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="shrink-0 text-xs font-medium text-low min-w-[54px]">
          {t('modelSelector.thinkingLevel')}
        </span>
        {reasoningOptions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
            {reasoningOptions.map((option) => {
              const selected = option.id === selectedReasoningId;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => handleReasoningSelect(option.id)}
                  className={cn(
                    'h-6 rounded-sm border px-2 text-xs font-medium transition-colors',
                    selected
                      ? 'border-brand bg-brand/15 text-high'
                      : 'border-border bg-secondary text-low hover:text-normal'
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        ) : (
          <span className="text-xs italic text-low">
            {t('modelSelector.thinkingUnsupported')}
          </span>
        )}
      </div>

      {/* Row 4: Unified 3-mode Execution Policy */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-border/70">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-low">
            {t('modelSelector.executionMode')}
          </span>
          <span className="sr-only">{t('modelSelector.permissions')}</span>
        </div>
        {policyError && (
          <small role="status">
            {vi
              ? 'Không đọc được quyền phiên'
              : 'Session permissions unavailable'}
          </small>
        )}
        {effective && (
          <div className="text-xs text-low break-words">
            {vi ? 'Lượt gần nhất' : 'Last execution'} · {effective.executor} /{' '}
            {effective.variant ?? 'DEFAULT'} · {effective.mode ?? 'profile'}{' '}
            {effective.stage}
            <br />
            {effective.sandbox} · MCP {effective.mcp} · Auto-commit{' '}
            {effective.commit ? 'ON' : 'OFF'}
            {effective.hold ? (
              <div role="status">
                {vi ? 'Chờ chủ dự án duyệt' : 'Owner approval pending'}
              </div>
            ) : (
              effective.planning && (
                <div>{vi ? 'Giới hạn theo Plan' : 'Plan enforced'}</div>
              )
            )}
          </div>
        )}
        <div className="grid grid-cols-3 gap-1.5">
          {[
            PermissionPolicy.AUTO,
            PermissionPolicy.SUPERVISED,
            PermissionPolicy.PLAN,
          ].map((policy) => {
            const meta = permissionMetaByPolicy[policy];
            const IconComp = meta.icon;
            const disabled =
              (policy === PermissionPolicy.SUPERVISED && !supportsSupervised) ||
              (policy === PermissionPolicy.PLAN && !supportsNativePlan);
            const selected = effectiveMode === policy;
            return (
              <button
                key={policy}
                type="button"
                disabled={disabled}
                title={
                  disabled && policy === PermissionPolicy.PLAN
                    ? 'HiveDeck chưa hỗ trợ Plan gốc của agent này'
                    : disabled
                      ? t('modelSelector.askUnsupportedHint')
                      : meta.label
                }
                onClick={() => handlePermissionPolicyChange(policy)}
                className={cn(
                  'inline-flex h-7 items-center justify-center gap-1 rounded-sm border px-2 text-xs font-medium transition-colors',
                  disabled
                    ? 'cursor-not-allowed border-border/50 bg-secondary/40 text-low opacity-45'
                    : selected
                      ? policy === PermissionPolicy.PLAN
                        ? 'border-amber-500/55 bg-amber-500/15 text-amber-300'
                        : 'border-brand bg-brand/15 text-high'
                      : 'border-border bg-secondary text-normal hover:text-high'
                )}
              >
                <IconComp className="size-3.5 shrink-0" weight="bold" />
                <span className="truncate">{meta.label}</span>
              </button>
            );
          })}
        </div>
        <p className="text-xs leading-snug text-low">{modeHint}</p>
      </div>
    </div>
  );
}
