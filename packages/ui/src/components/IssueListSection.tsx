'use client';

import {
  Fragment,
  useCallback,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cn } from '../lib/cn';
import { Droppable } from '@hello-pangea/dnd';
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react';
import { StatusDot } from './StatusDot';
import { KanbanBadge } from './KanbanBadge';
import { PriorityIcon } from './PriorityIcon';
import {
  IssueListRow,
  type IssueListRowIssue,
  type IssueListRowTag,
  type IssueListRowRelationship,
} from './IssueListRow';

export interface IssueListSectionStatus {
  id: string;
  name: string;
  color: string;
}

export interface IssueListChildItem {
  issue: IssueListRowIssue;
  statusName: string;
  statusColor: string;
  needsAttention?: boolean;
  planAwaitingApproval?: boolean;
  linesAdded?: number;
  linesRemoved?: number;
  isRunning?: boolean;
}

export interface IssueListSectionProps {
  status: IssueListSectionStatus;
  issueIds: string[];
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

export function IssueListSection({
  status,
  issueIds,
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
}: IssueListSectionProps) {
  const storageKey = `ui.issue-list-section.${status.id}`;
  const [isExpanded, setExpanded] = useState(() => {
    if (typeof window === 'undefined') return true;
    const stored = window.localStorage.getItem(storageKey);
    return stored == null ? true : stored === 'true';
  });
  const [childExpansionOverrides, setChildExpansionOverrides] = useState<
    Record<string, boolean>
  >({});

  const handleToggleExpanded = useCallback(() => {
    setExpanded((prevExpanded) => {
      const nextExpanded = !prevExpanded;
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(storageKey, String(nextExpanded));
      }
      return nextExpanded;
    });
  }, [storageKey]);

  const toggleParentChildren = useCallback(
    (parentId: string, currentExpanded: boolean) => {
      setChildExpansionOverrides((prev) => ({
        ...prev,
        [parentId]: !currentExpanded,
      }));
    },
    []
  );

  return (
    <div className={cn('flex flex-col', className)}>
      {/* Section Header */}
      <button
        type="button"
        onClick={handleToggleExpanded}
        className={cn(
          'flex items-center justify-between',
          'h-8 px-double py-base',
          'bg-panel border-y border-border',
          'cursor-pointer transition-colors',
          'hover:bg-secondary'
        )}
      >
        <div className="flex items-center gap-base">
          <CaretDownIcon
            className={cn(
              'size-icon-xs text-low transition-transform',
              !isExpanded && '-rotate-90'
            )}
            weight="bold"
          />
          <StatusDot color={status.color} />
          <span className="text-base font-medium text-high">{status.name}</span>
        </div>
        <KanbanBadge name={String(issueIds.length)} />
      </button>

      {/* Section Content - Droppable area */}
      <Droppable droppableId={status.id}>
        {(provided) => (
          <div
            ref={provided.innerRef}
            {...provided.droppableProps}
            className="flex flex-col min-h-8"
          >
            {isExpanded &&
              issueIds.map((issueId, index) => {
                const issue = issueMap[issueId];
                if (!issue) return null;

                const children = getSubIssuesForIssue?.(issue.id) ?? [];
                const hasUrgentChild = children.some((c) => c.needsAttention);
                const isChildrenExpanded =
                  childExpansionOverrides[issue.id] ?? hasUrgentChild;

                const subIssueToggle =
                  children.length > 0 ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleParentChildren(issue.id, isChildrenExpanded);
                      }}
                      onMouseDown={(e) => e.stopPropagation()}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium transition-colors',
                        hasUrgentChild
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                          : 'border-border bg-secondary/70 text-normal hover:bg-secondary'
                      )}
                    >
                      {isChildrenExpanded ? (
                        <CaretDownIcon className="size-3" weight="bold" />
                      ) : (
                        <CaretRightIcon className="size-3" weight="bold" />
                      )}
                      <span>{children.length} issue con</span>
                    </button>
                  ) : undefined;

                return (
                  <Fragment key={issue.id}>
                    <IssueListRow
                      issue={issue}
                      index={index}
                      statusColor={status.color}
                      tags={getTagObjectsForIssue(issue.id)}
                      relationships={getResolvedRelationshipsForIssue?.(
                        issue.id
                      )}
                      onRelationshipClick={onRelationshipClick}
                      extraBadges={renderIssueExtraBadges?.(issue.id)}
                      subIssueToggle={subIssueToggle}
                      onClick={(e) => onIssueClick(issue.id, e)}
                      isSelected={selectedIssueId === issue.id}
                      isMultiSelectActive={isMultiSelectActive}
                      isChecked={selectedIssueIds?.has(issue.id)}
                      onCheckboxChange={(checked) =>
                        onIssueCheckboxChange?.(issue.id, checked)
                      }
                    />
                    {isChildrenExpanded &&
                      children.map((child, childIdx) => {
                        const isLast = childIdx === children.length - 1;
                        const hasDiff =
                          (child.linesAdded ?? 0) > 0 ||
                          (child.linesRemoved ?? 0) > 0;
                        return (
                          <div
                            key={child.issue.id}
                            role="button"
                            tabIndex={0}
                            onClick={(e) => onIssueClick(child.issue.id, e)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onIssueClick(
                                  child.issue.id,
                                  e as unknown as MouseEvent
                                );
                              }
                            }}
                            className={cn(
                              'flex items-center justify-between gap-double pl-12 pr-double py-1.5 text-left transition-colors cursor-pointer border-l-2 ml-6',
                              child.planAwaitingApproval || child.needsAttention
                                ? 'border-l-amber-400 bg-amber-500/5 hover:bg-amber-500/10'
                                : 'border-l-border hover:bg-secondary/60',
                              selectedIssueId === child.issue.id &&
                                'bg-secondary'
                            )}
                          >
                            <div className="flex items-center gap-2 flex-1 min-w-0">
                              <span
                                className="font-ibm-plex-mono text-xs text-low shrink-0"
                                aria-hidden="true"
                              >
                                {isLast ? '└─' : '├─'}
                              </span>
                              <PriorityIcon priority={child.issue.priority} />
                              <span className="font-ibm-plex-mono text-xs font-medium text-normal shrink-0">
                                {child.issue.simple_id}
                              </span>
                              <StatusDot color={child.statusColor} />
                              <span className="text-sm text-high truncate">
                                {child.issue.title}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {child.planAwaitingApproval && (
                                <span className="inline-flex items-center gap-1.5 rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-300">
                                  <span
                                    className="size-1.5 rounded-full bg-amber-400 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>Chờ duyệt Plan</span>
                                </span>
                              )}
                              {child.isRunning &&
                                !child.planAwaitingApproval && (
                                  <span className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-xs font-medium text-sky-300">
                                    <span className="size-1.5 rounded-full bg-sky-400 animate-pulse" />
                                    Đang chạy
                                  </span>
                                )}
                              {hasDiff && (
                                <span className="font-ibm-plex-mono text-xs tabular-nums">
                                  <span className="text-success">
                                    +{child.linesAdded ?? 0}
                                  </span>{' '}
                                  <span className="text-error">
                                    -{child.linesRemoved ?? 0}
                                  </span>
                                </span>
                              )}
                              <span className="rounded border border-border bg-secondary px-1.5 py-0.5 text-xs text-low">
                                {child.statusName}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                  </Fragment>
                );
              })}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
    </div>
  );
}
