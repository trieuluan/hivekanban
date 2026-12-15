'use client';

import type { MouseEvent, ReactNode } from 'react';
import { cn } from '../lib/cn';
import {
  IssueListSection,
  type IssueListChildItem,
  type IssueListSectionStatus,
} from './IssueListSection';
import type {
  IssueListRowIssue,
  IssueListRowRelationship,
  IssueListRowTag,
} from './IssueListRow';

export interface IssueListViewProps {
  statuses: IssueListSectionStatus[];
  items: Record<string, string[]>;
  issueMap: Record<string, IssueListRowIssue>;
  getTagObjectsForIssue: (issueId: string) => IssueListRowTag[];
  getResolvedRelationshipsForIssue?: (
    issueId: string
  ) => IssueListRowRelationship[];
  getSubIssuesForIssue?: (parentId: string) => IssueListChildItem[];
  renderIssueExtraBadges?: (issueId: string) => ReactNode;
  onRelationshipClick?: (relatedIssueId: string) => void;
  onIssueClick: (issueId: string, e: MouseEvent) => void;
  selectedIssueId: string | null;
  selectedIssueIds?: Set<string>;
  isMultiSelectActive?: boolean;
  onIssueCheckboxChange?: (issueId: string, checked: boolean) => void;
  className?: string;
}

export function IssueListView({
  statuses,
  items,
  issueMap,
  getTagObjectsForIssue,
  getResolvedRelationshipsForIssue,
  getSubIssuesForIssue,
  renderIssueExtraBadges,
  onRelationshipClick,
  onIssueClick,
  selectedIssueId,
  selectedIssueIds,
  isMultiSelectActive,
  onIssueCheckboxChange,
  className,
}: IssueListViewProps) {
  return (
    <div className={cn('flex flex-col h-full overflow-y-auto', className)}>
      {statuses.map((status) => (
        <IssueListSection
          key={status.id}
          status={status}
          issueIds={items[status.id] ?? []}
          issueMap={issueMap}
          getTagObjectsForIssue={getTagObjectsForIssue}
          getResolvedRelationshipsForIssue={getResolvedRelationshipsForIssue}
          getSubIssuesForIssue={getSubIssuesForIssue}
          renderIssueExtraBadges={renderIssueExtraBadges}
          onRelationshipClick={onRelationshipClick}
          onIssueClick={onIssueClick}
          selectedIssueId={selectedIssueId}
          selectedIssueIds={selectedIssueIds}
          isMultiSelectActive={isMultiSelectActive}
          onIssueCheckboxChange={onIssueCheckboxChange}
        />
      ))}
    </div>
  );
}
