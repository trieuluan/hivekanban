'use client';

import type { MouseEvent } from 'react';
import {
  ArrowBendUpRightIcon,
  ArrowsLeftRightIcon,
  CopyIcon,
  LockSimpleIcon,
  LockSimpleOpenIcon,
} from '@phosphor-icons/react';
import { cn } from '../lib/cn';
import {
  RelationPreviewTooltip,
  type RelationPreviewData,
} from './RelationPreviewTooltip';

export type RelationshipDisplayType =
  | 'blocks'
  | 'blocked_by'
  | 'related'
  | 'duplicate_of'
  | 'duplicated_by';

export interface RelationshipBadgeProps {
  displayType: RelationshipDisplayType;
  relatedIssueDisplayId: string;
  relatedIssueStatusName?: string;
  isResolved?: boolean;
  preview?: RelationPreviewData | null;
  compact?: boolean;
  className?: string;
  onClick?: (e: MouseEvent) => void;
}

function getRelationshipLabel(displayType: RelationshipDisplayType): string {
  switch (displayType) {
    case 'blocks':
      return 'Mở khóa';
    case 'blocked_by':
      return 'Chờ';
    case 'related':
      return 'Liên quan';
    case 'duplicate_of':
    case 'duplicated_by':
      return 'Trùng';
  }
}

function getBadgeVisual(
  displayType: RelationshipDisplayType,
  relatedIssueDisplayId: string,
  relatedIssueStatusName?: string,
  isResolved = false,
  compact = false
) {
  switch (displayType) {
    case 'blocked_by':
      if (isResolved) {
        return {
          Icon: LockSimpleOpenIcon,
          colorClass:
            'border border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
          text: compact
            ? `${relatedIssueDisplayId} ✓`
            : `Đã mở khóa ${relatedIssueDisplayId} ✓`,
        };
      }
      return {
        Icon: LockSimpleIcon,
        colorClass: 'border border-error/35 bg-error/10 text-error',
        text: compact
          ? `Chờ ${relatedIssueDisplayId}${relatedIssueStatusName ? ` · ${relatedIssueStatusName}` : ''}`
          : `Chờ ${relatedIssueDisplayId}${relatedIssueStatusName ? ` · ${relatedIssueStatusName}` : ''}`,
      };
    case 'blocks':
      if (isResolved) {
        return {
          Icon: ArrowBendUpRightIcon,
          colorClass:
            'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
          text: `Mở khóa ${relatedIssueDisplayId} ✓`,
        };
      }
      return {
        Icon: ArrowBendUpRightIcon,
        colorClass: 'border border-amber-500/35 bg-amber-500/10 text-amber-300',
        text: `Mở khóa ${relatedIssueDisplayId}`,
      };
    case 'related':
      return {
        Icon: ArrowsLeftRightIcon,
        colorClass: 'border border-sky-500/30 bg-sky-500/10 text-sky-300',
        text: compact
          ? relatedIssueDisplayId
          : `${getRelationshipLabel(displayType)} ${relatedIssueDisplayId}`,
      };
    case 'duplicate_of':
    case 'duplicated_by':
      return {
        Icon: CopyIcon,
        colorClass:
          'border border-violet-500/30 bg-violet-500/10 text-violet-300',
        text: `Trùng ${relatedIssueDisplayId}`,
      };
  }
}

export function RelationshipBadge({
  displayType,
  relatedIssueDisplayId,
  relatedIssueStatusName,
  isResolved = false,
  preview,
  compact = false,
  className,
  onClick,
}: RelationshipBadgeProps) {
  const { Icon, colorClass, text } = getBadgeVisual(
    displayType,
    relatedIssueDisplayId,
    relatedIssueStatusName,
    isResolved,
    compact
  );

  const sharedClassName = cn(
    'inline-flex items-center gap-1',
    'min-h-5 px-1.5 py-0.5',
    'rounded-sm',
    'text-xs font-medium',
    'whitespace-nowrap max-w-full',
    colorClass,
    onClick && 'cursor-pointer hover:opacity-85 transition-opacity',
    className
  );

  const node = onClick ? (
    <button
      type="button"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
        }
      }}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      className={sharedClassName}
    >
      <Icon className="size-3 shrink-0" weight="bold" />
      <span className="truncate">{text}</span>
    </button>
  ) : (
    <span className={sharedClassName}>
      <Icon className="size-3 shrink-0" weight="bold" />
      <span className="truncate">{text}</span>
    </span>
  );

  return (
    <RelationPreviewTooltip preview={preview}>{node}</RelationPreviewTooltip>
  );
}
