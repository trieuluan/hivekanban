import { useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { BaseCodingAgent, ExecutorDiscoveredOptions } from 'shared/types';
import { useJsonPatchWsStream } from '@/shared/hooks/useJsonPatchWsStream';
import { agentsApi } from '@/shared/lib/api';

type ExecutorDiscoveryStreamState = {
  options: ExecutorDiscoveredOptions | null;
};

const defaultOptions: ExecutorDiscoveredOptions = {
  model_selector: {
    providers: [],
    models: [],
    default_model: null,
    agents: [],
    permissions: [],
  },
  slash_commands: [],
  loading_models: true,
  loading_agents: true,
  loading_slash_commands: true,
  error: null,
};

export function useExecutorDiscovery(
  agent: BaseCodingAgent | null | undefined,
  opts?: { workspaceId?: string; sessionId?: string; repoId?: string }
) {
  const { workspaceId, sessionId, repoId } = opts ?? {};
  const endpoint = useMemo(() => {
    if (!agent) return undefined;
    return agentsApi.getDiscoveredOptionsStreamUrl(agent, {
      workspaceId,
      sessionId,
      repoId,
    });
  }, [agent, workspaceId, sessionId, repoId]);

  const initialData = useCallback(
    (): ExecutorDiscoveryStreamState => ({
      options: { ...defaultOptions },
    }),
    []
  );

  const { data, error, isConnected, isInitialized } =
    useJsonPatchWsStream<ExecutorDiscoveryStreamState>(
      endpoint,
      !!endpoint,
      initialData
    );

  // Prefer the backend-reported error from the data payload. Only fall back
  // to the WebSocket transport error when no data has been received yet —
  // transient connection failures (e.g. React StrictMode double-mount or
  // Safari/macOS 26 WebSocket instability) should not persist once data
  // has successfully loaded.
  const combinedError = data?.options?.error ?? (isInitialized ? null : error);

  useEffect(() => {
    if (combinedError) {
      console.error(
        'Failed to fetch executor discovery options',
        combinedError
      );
    }
  }, [combinedError]);

  return {
    options: data?.options ?? null,
    error: combinedError,
    isConnected,
    isInitialized,
  };
}

export function useModelSelectorConfig(
  agent: BaseCodingAgent | null | undefined,
  opts?: { workspaceId?: string; sessionId?: string; repoId?: string }
) {
  const { options, error, isConnected, isInitialized } = useExecutorDiscovery(
    agent,
    opts
  );

  return {
    config: options?.model_selector ?? null,
    loadingModels: options?.loading_models ?? false,
    loadingAgents: options?.loading_agents ?? false,
    error,
    isConnected,
    isInitialized,
  };
}

export function useSlashCommands(
  agent: BaseCodingAgent | null | undefined,
  opts?: { workspaceId?: string; sessionId?: string; repoId?: string }
) {
  const { t } = useTranslation('common');
  const { options, error, isConnected, isInitialized } = useExecutorDiscovery(
    agent,
    opts
  );

  const discovered = options?.slash_commands;
  const commands = useMemo(
    () => [
      {
        name: 'learn',
        description: t('typeahead.learnDescription', {
          defaultValue:
            'Synthesize & save a project memory rule from conversation context (guided by your optional note)',
        }),
      },
      ...(opts?.sessionId
        ? [
            {
              name: 'compact',
              description: t('typeahead.compactDescription', {
                defaultValue:
                  'Compress session context, optionally focusing on a topic',
              }),
            },
          ]
        : []),
      ...(discovered ?? []).filter((cmd) => {
        const name = cmd.name.toLowerCase();
        return name !== 'learn' && !(opts?.sessionId && name === 'compact');
      }),
    ],
    [discovered, opts?.sessionId, t]
  );

  return {
    commands,
    discovering: options?.loading_slash_commands ?? false,
    error,
    isConnected,
    isInitialized,
  };
}
