'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './RadixTooltip';

export interface RelationPreviewData {
  issueKey: string;
  title?: string;
  statusName?: string;
  isResolved?: boolean;
  telemetryLabel?: string | null;
  linesAdded?: number;
  linesRemoved?: number;
  policyNote?: string;
}

export interface RelationPreviewTooltipProps {
  preview?: RelationPreviewData | null;
  children: ReactNode;
}

function getPreviewStatusPillClass(
  statusName?: string,
  isResolved?: boolean
): string {
  const normalized = (statusName ?? '').trim().toLowerCase();
  if (isResolved || normalized === 'done' || normalized === 'completed') {
    return 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300';
  }
  if (normalized === 'in review' || normalized === 'review') {
    return 'border-amber-500/35 bg-amber-500/15 text-amber-300';
  }
  if (normalized === 'in progress') {
    return 'border-sky-500/35 bg-sky-500/15 text-sky-300';
  }
  return 'border-border bg-secondary text-low';
}

export function RelationPreviewTooltip({
  preview,
  children,
}: RelationPreviewTooltipProps) {
  if (!preview) {
    return <>{children}</>;
  }

  const hasDiff =
    (preview.linesAdded ?? 0) > 0 || (preview.linesRemoved ?? 0) > 0;

  return (
    <TooltipProvider delayDuration={180}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent
          side="top"
          align="start"
          className="z-[10000] w-72 max-w-[calc(100vw-24px)] rounded-md border border-border bg-panel p-2.5 text-left text-normal shadow-xl pointer-events-none"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-ibm-plex-mono text-xs font-semibold text-high">
              {preview.issueKey}
            </span>
            {preview.statusName && (
              <span
                className={cn(
                  'rounded border px-1.5 py-0.5 text-xs font-medium',
                  getPreviewStatusPillClass(
                    preview.statusName,
                    preview.isResolved
                  )
                )}
              >
                {preview.statusName}
              </span>
            )}
          </div>
          {preview.title && (
            <p className="mt-1 line-clamp-2 text-xs font-medium text-high leading-snug">
              {preview.title}
            </p>
          )}
          {(preview.telemetryLabel || hasDiff) && (
            <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-low">
              <span className="truncate">{preview.telemetryLabel ?? ''}</span>
              {hasDiff && (
                <span className="font-ibm-plex-mono tabular-nums shrink-0">
                  <span className="text-success">
                    +{preview.linesAdded ?? 0}
                  </span>{' '}
                  <span className="text-error">
                    -{preview.linesRemoved ?? 0}
                  </span>
                </span>
              )}
            </div>
          )}
          {preview.policyNote && (
            <p className="mt-1.5 border-t border-border/70 pt-1.5 text-xs text-low leading-snug">
              {preview.policyNote}
            </p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
