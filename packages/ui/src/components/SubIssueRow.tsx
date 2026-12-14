'use client';

import { Draggable } from '@hello-pangea/dnd';
import {
  ArrowSquareOutIcon,
  CircleDashedIcon,
  DotsSixVerticalIcon,
  DotsThreeIcon,
  HandIcon,
  LinkBreakIcon,
  TrashIcon,
} from '@phosphor-icons/react';
import { cn } from '../lib/cn';
import { PriorityIcon, type PriorityLevel } from './PriorityIcon';
import { RunningDots } from './RunningDots';
import { StatusDot } from './StatusDot';
import { useTranslation } from 'react-i18next';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './DropdownMenu';

/**
 * Formats a date as a relative time string (e.g., "1d", "2h", "3m")
 */
function formatRelativeTime(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays > 0) return `${diffDays}d`;
  if (diffHours > 0) return `${diffHours}h`;
  if (diffMinutes > 0) return `${diffMinutes}m`;
  return 'now';
}

export interface SubIssueWorkspaceInfo {
  workspaceId: string;
  isRunning?: boolean;
  hasPendingApproval?: boolean;
  executor?: string | null;
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  targetLabel?: string | null;
  targetsParentBranch?: boolean;
}

export interface SubIssueRowProps {
  id: string;
  index: number;
  simpleId: string;
  title: string;
  priority: PriorityLevel | null;
  statusColor: string;
  statusName?: string;
  createdAt: string;
  workspaceInfo?: SubIssueWorkspaceInfo | null;
  onClick?: () => void;
  onOpenWorkspaceClick?: (e: React.MouseEvent) => void;
  onPriorityClick?: (e: React.MouseEvent) => void;
  onMarkIndependentClick?: (e: React.MouseEvent) => void;
  onDeleteClick?: (e: React.MouseEvent) => void;
  className?: string;
}

export function SubIssueRow({
  id,
  index,
  simpleId,
  title,
  priority,
  statusColor,
  statusName,
  createdAt,
  workspaceInfo,
  onClick,
  onOpenWorkspaceClick,
  onPriorityClick,
  onMarkIndependentClick,
  onDeleteClick,
  className,
}: SubIssueRowProps) {
  const { t } = useTranslation('common');
  const hasDiff = Boolean(
    workspaceInfo &&
      (workspaceInfo.linesAdded > 0 ||
        workspaceInfo.linesRemoved > 0 ||
        workspaceInfo.filesChanged > 0)
  );

  return (
    <Draggable draggableId={id} index={index}>
      {(provided, snapshot) => (
        <div
          ref={provided.innerRef}
          {...provided.draggableProps}
          role={onClick ? 'button' : undefined}
          tabIndex={onClick ? 0 : undefined}
          onClick={onClick}
          onKeyDown={(e) => {
            if (onClick && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              onClick();
            }
          }}
          className={cn(
            'flex items-center gap-half px-base py-half rounded-sm transition-colors',
            onClick && 'cursor-pointer hover:bg-secondary',
            snapshot.isDragging && 'bg-secondary shadow-lg cursor-grabbing',
            className
          )}
        >
          {/* Drag handle */}
          <div
            {...provided.dragHandleProps}
            className="cursor-grab shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <DotsSixVerticalIcon
              className="size-icon-xs text-low"
              weight="bold"
            />
          </div>

          {/* Left side: Priority, ID, Status, Title */}
          <div className="flex items-center gap-half flex-1 min-w-0">
            {onPriorityClick ? (
              <button
                type="button"
                onClick={onPriorityClick}
                className="flex items-center cursor-pointer hover:bg-secondary rounded-sm transition-colors"
              >
                <PriorityIcon priority={priority} />
                {!priority && (
                  <CircleDashedIcon
                    className="size-icon-xs text-low"
                    weight="bold"
                  />
                )}
              </button>
            ) : (
              <PriorityIcon priority={priority} />
            )}
            <span className="font-ibm-plex-mono text-sm text-normal shrink-0">
              {simpleId}
            </span>
            <StatusDot color={statusColor} />
            <div className="min-w-0 flex-1">
              <div className="text-base text-high break-words">{title}</div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-low">
                {statusName && <span>{statusName}</span>}
                {workspaceInfo?.targetLabel && (
                  <span
                    className={cn(
                      'rounded px-1 py-0.5 font-ibm-plex-mono text-[10px] border',
                      workspaceInfo.targetsParentBranch
                        ? 'border-sky-500/35 bg-sky-500/10 text-sky-300'
                        : 'border-border/70 bg-secondary/60 text-low'
                    )}
                  >
                    {workspaceInfo.targetsParentBranch
                      ? `↳ ${workspaceInfo.targetLabel}`
                      : `← ${workspaceInfo.targetLabel}`}
                  </span>
                )}
                {workspaceInfo?.isRunning && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-300">
                    {workspaceInfo.hasPendingApproval ? (
                      <HandIcon className="size-3 text-brand" weight="fill" />
                    ) : (
                      <RunningDots />
                    )}
                    <span>
                      {workspaceInfo.hasPendingApproval
                        ? 'Chờ duyệt'
                        : workspaceInfo.executor || 'Đang chạy'}
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right side: Diff stats + Open WS + Age + actions menu */}
          <div className="flex items-center gap-half shrink-0">
            {workspaceInfo && (
              <span className="font-ibm-plex-mono text-[10px] tabular-nums">
                {hasDiff ? (
                  <>
                    <span className="text-success">
                      +{workspaceInfo.linesAdded}
                    </span>{' '}
                    <span className="text-error">
                      -{workspaceInfo.linesRemoved}
                    </span>
                  </>
                ) : (
                  <span className="text-low">0 diff</span>
                )}
              </span>
            )}
            {workspaceInfo && onOpenWorkspaceClick && (
              <button
                type="button"
                onClick={onOpenWorkspaceClick}
                className="p-half rounded-sm text-low hover:text-high hover:bg-secondary transition-colors"
                title="Mở workspace của issue con"
                aria-label="Mở workspace của issue con"
              >
                <ArrowSquareOutIcon className="size-icon-xs" weight="bold" />
              </button>
            )}
            <span className="text-sm text-low">
              {formatRelativeTime(createdAt)}
            </span>
            {(onMarkIndependentClick || onDeleteClick) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    onClick={(e) => e.stopPropagation()}
                    className="p-half rounded-sm text-low hover:text-normal hover:bg-secondary transition-colors"
                    aria-label={t('common:ui.subIssueActions')}
                    title={t('common:ui.subIssueActions')}
                  >
                    <DotsThreeIcon className="size-icon-xs" weight="bold" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {onMarkIndependentClick && (
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        onMarkIndependentClick(e);
                      }}
                    >
                      <LinkBreakIcon className="size-icon-xs" />
                      {t('kanban.markIndependentIssue')}
                    </DropdownMenuItem>
                  )}
                  {onDeleteClick && (
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteClick(e);
                      }}
                      className="text-destructive focus:text-destructive"
                    >
                      <TrashIcon className="size-icon-xs" />
                      {t('buttons.delete')}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      )}
    </Draggable>
  );
}
