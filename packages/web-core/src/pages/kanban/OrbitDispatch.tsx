import { useQuery } from '@tanstack/react-query';
import type { Issue } from 'shared/remote-types';
import { CreateModeProvider } from '@/features/create-mode/model/CreateModeProvider';
import { CreateChatBoxContainer } from '@/shared/components/CreateChatBoxContainer';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useProjectContext } from '@/shared/hooks/useProjectContext';
import { getWorkspaceDefaults } from '@/shared/lib/workspaceDefaults';
import {
  buildLinkedIssueCreateState,
  buildLocalWorkspaceIdSet,
  buildWorkspaceCreateInitialState,
  buildWorkspaceCreatePrompt,
  resolveExecutorConfigFromDescription,
} from '@/shared/lib/workspaceCreateState';

export function Dispatch({
  issue,
  onCreated,
  note,
}: {
  issue: Issue;
  note?: string;
  onCreated: (id: string) => void;
}) {
  const { projectId, workspaces } = useProjectContext();
  const { activeWorkspaces, archivedWorkspaces } = useWorkspaceContext();
  // Reserve one Orbit scratch slot per card, including repeated opens.
  const draftId = issue.id;
  const { data, isError } = useQuery({
    queryKey: ['orbit-dispatch', projectId, issue.id],
    staleTime: Infinity,
    gcTime: 0,
    queryFn: async () =>
      buildWorkspaceCreateInitialState({
        defaults: await getWorkspaceDefaults(
          workspaces,
          buildLocalWorkspaceIdSet(activeWorkspaces, archivedWorkspaces),
          projectId,
          issue.parent_issue_id,
          issue.extension_metadata,
          issue.id
        ),
        prompt: [
          buildWorkspaceCreatePrompt(issue.title, issue.description),
          note,
        ]
          .filter(Boolean)
          .join('\n\n'),
        linkedIssue: buildLinkedIssueCreateState(issue, projectId),
        executorConfig: resolveExecutorConfigFromDescription(issue.description),
      }),
  });
  if (!data)
    return (
      <p>
        {isError ? 'Không tải được cấu hình workspace.' : 'Đang tải cấu hình…'}
      </p>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <CreateModeProvider initialState={data} draftId={draftId}>
        <CreateChatBoxContainer
          requiredIssueId={issue.id}
          onWorkspaceCreated={onCreated}
        />
      </CreateModeProvider>
    </div>
  );
}
