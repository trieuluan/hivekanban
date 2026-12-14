import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IssueWorkspaceCard,
  type WorkspaceWithStats,
} from './IssueWorkspaceCard';
import {
  CollapsibleSectionHeader,
  type SectionAction,
} from './CollapsibleSectionHeader';

export interface IssueWorkspacesSectionProps {
  workspaces: WorkspaceWithStats[];
  renderOrigin?: (workspace: WorkspaceWithStats) => ReactNode;
  isLoading?: boolean;
  actions?: SectionAction[];
  onWorkspaceClick?: (localWorkspaceId: string | null) => void;
  onRunIssue?: (localWorkspaceId: string) => void;
  onCreateWorkspace?: () => void;
  onUnlinkWorkspace?: (localWorkspaceId: string) => void;
  onDeleteWorkspace?: (localWorkspaceId: string) => void;
  shouldAnimateCreateButton?: boolean;
}

/**
 * View component for the workspaces section in the issue panel.
 * Displays a collapsible list of workspace cards.
 */
export function IssueWorkspacesSection({
  workspaces,
  renderOrigin,
  isLoading,
  actions = [],
  onWorkspaceClick,
  onRunIssue,
  onCreateWorkspace,
  onUnlinkWorkspace,
  onDeleteWorkspace,
  shouldAnimateCreateButton = false,
}: IssueWorkspacesSectionProps) {
  const { t } = useTranslation('common');
  const sortedWorkspaces = [...workspaces].sort(
    (a, b) => Number(a.archived) - Number(b.archived)
  );

  return (
    <CollapsibleSectionHeader
      title={
        workspaces.length > 0
          ? `${t('workspaces.title')} (${workspaces.length})`
          : t('workspaces.title')
      }
      persistKey="kanban-issue-workspaces"
      defaultExpanded={true}
      actions={actions}
    >
      <div
        className={
          isLoading || workspaces.length === 0
            ? 'px-base py-2 flex flex-col gap-base'
            : 'border-t border-border/70 divide-y divide-border/70 flex flex-col'
        }
      >
        {isLoading ? (
          <p className="text-low py-half">{t('workspaces.loading')}</p>
        ) : workspaces.length === 0 ? (
          <div className="flex items-center justify-between gap-base py-half">
            <span className="text-low">{t('workspaces.newWorkspace')}</span>
            <button
              type="button"
              onClick={onCreateWorkspace}
              disabled={!onCreateWorkspace}
              className={`shrink-0 rounded-sm px-base py-half text-brand hover:bg-panel disabled:opacity-50 ${shouldAnimateCreateButton ? 'create-issue-attention' : ''}`}
            >
              {t('buttons.create')}
            </button>
          </div>
        ) : (
          sortedWorkspaces.map((workspace) => {
            const { localWorkspaceId } = workspace;
            return (
              <Fragment key={workspace.id}>
                <IssueWorkspaceCard
                  workspace={workspace}
                  showNoPrText={false}
                  flat
                  onClick={
                    onWorkspaceClick && localWorkspaceId
                      ? () => onWorkspaceClick(localWorkspaceId)
                      : undefined
                  }
                  onRunIssue={
                    onRunIssue && localWorkspaceId
                      ? () => onRunIssue(localWorkspaceId)
                      : undefined
                  }
                  onUnlink={
                    onUnlinkWorkspace && localWorkspaceId
                      ? () => onUnlinkWorkspace(localWorkspaceId)
                      : undefined
                  }
                  onDelete={
                    onDeleteWorkspace && localWorkspaceId
                      ? () => onDeleteWorkspace(localWorkspaceId)
                      : undefined
                  }
                />
                {renderOrigin?.(workspace)}
              </Fragment>
            );
          })
        )}
      </div>
    </CollapsibleSectionHeader>
  );
}
