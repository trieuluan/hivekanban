import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PendingGitConfirmation } from 'shared/types';
import type { GitActionApprovalInfo } from '@vibe/ui/components/PendingApprovalTray';
import { gitConfirmationsApi } from '../lib/api';

export interface ParsedPendingGitConfirmation {
  confirmation: PendingGitConfirmation;
  gitAction: GitActionApprovalInfo;
  toolTitle: string;
}

export const pendingGitConfirmationKeys = {
  all: ['pendingGitConfirmations'] as const,
  byCaptain: (captainWorkspaceId: string | undefined) =>
    ['pendingGitConfirmations', captainWorkspaceId] as const,
};

export function parsePendingGitConfirmation(
  confirmation: PendingGitConfirmation
): ParsedPendingGitConfirmation | null {
  try {
    const parsed = JSON.parse(confirmation.summary_json) as {
      action?: string;
      issue_id?: string;
      issue_key?: string;
      project_id?: string;
      workspace_id?: string;
      branch?: string;
      destination?: string;
      head_sha?: string | null;
      push_after?: boolean;
      repo_name?: string;
      tag_name?: string;
      latest_tag?: string | null;
      commits_ahead?: number;
      warning?: string | null;
    };

    if (
      confirmation.action_kind === 'release_tag' &&
      parsed.tag_name &&
      parsed.destination
    ) {
      return {
        confirmation,
        toolTitle: 'create_release_tag',
        gitAction: {
          action: parsed.action ?? 'release_tag',
          destination: parsed.destination,
          headSha: parsed.head_sha ?? confirmation.expected_head_sha ?? null,
          pushAfter: Boolean(parsed.push_after),
          repoName: parsed.repo_name,
          tagName: parsed.tag_name,
          latestTag: parsed.latest_tag ?? null,
          commitsAhead: parsed.commits_ahead ?? 0,
          warning: parsed.warning ?? null,
        },
      };
    }

    if (parsed.issue_id && parsed.branch && parsed.destination) {
      const action = parsed.action ?? 'merge';
      return {
        confirmation,
        toolTitle: action === 'merge' ? 'merge_issue' : 'push_issue',
        gitAction: {
          action,
          issueId: parsed.issue_id,
          issueKey: parsed.issue_key ?? 'ISSUE',
          projectId: parsed.project_id ?? confirmation.project_id ?? '',
          workspaceId: parsed.workspace_id ?? confirmation.workspace_id ?? '',
          branch: parsed.branch,
          destination: parsed.destination,
          headSha: parsed.head_sha ?? confirmation.expected_head_sha ?? null,
          pushAfter: Boolean(parsed.push_after),
        },
      };
    }
  } catch {
    // Ignore malformed summary_json
  }
  return null;
}

interface UsePendingGitConfirmationsOptions {
  captainWorkspaceId: string | undefined;
  enabled: boolean;
}

export function usePendingGitQueue(
  captainWorkspaceId: string | undefined,
  enabled: boolean
) {
  return useQuery<ParsedPendingGitConfirmation[]>({
    queryKey: pendingGitConfirmationKeys.byCaptain(captainWorkspaceId),
    enabled: enabled && Boolean(captainWorkspaceId),
    refetchInterval: enabled ? 4000 : false,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const rows = await gitConfirmationsApi.listByCaptain(captainWorkspaceId!);
      return rows
        .map(parsePendingGitConfirmation)
        .filter((item): item is ParsedPendingGitConfirmation => item !== null);
    },
  });
}

export function usePendingGitConfirmations({
  captainWorkspaceId,
  enabled,
}: UsePendingGitConfirmationsOptions) {
  const queryClient = useQueryClient();
  const [mutationError, setMutationError] = useState<string | null>(null);

  const query = usePendingGitQueue(captainWorkspaceId, enabled);
  const confirmMutation = useMutation({
    mutationFn: async (confirmationId: string) => {
      setMutationError(null);
      return gitConfirmationsApi.confirm(confirmationId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: pendingGitConfirmationKeys.all,
      });
      void queryClient.invalidateQueries({
        queryKey: ['repo-release-preflight'],
      });
    },
    onError: (err: unknown) => {
      const message =
        err instanceof Error ? err.message : 'Xác nhận thao tác Git thất bại.';
      setMutationError(message);
      void queryClient.invalidateQueries({
        queryKey: pendingGitConfirmationKeys.all,
      });
    },
  });

  const denyMutation = useMutation({
    mutationFn: async ({
      confirmationId,
      reason,
    }: {
      confirmationId: string;
      reason?: string;
    }) => {
      setMutationError(null);
      return gitConfirmationsApi.deny(confirmationId, reason);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: pendingGitConfirmationKeys.all,
      });
    },
    onError: (err: unknown) => {
      const message =
        err instanceof Error ? err.message : 'Từ chối thao tác Git thất bại.';
      setMutationError(message);
    },
  });

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: pendingGitConfirmationKeys.byCaptain(captainWorkspaceId),
    });
  }, [queryClient, captainWorkspaceId]);

  const activeItem = query.data?.[0] ?? null;

  return {
    items: query.data ?? [],
    activeItem,
    totalCount: query.data?.length ?? 0,
    confirmAsync: confirmMutation.mutateAsync,
    denyAsync: denyMutation.mutateAsync,
    isConfirming: confirmMutation.isPending,
    isDenying: denyMutation.isPending,
    error: mutationError ?? activeItem?.confirmation.error ?? null,
    clearError: () => setMutationError(null),
    invalidate,
  };
}
