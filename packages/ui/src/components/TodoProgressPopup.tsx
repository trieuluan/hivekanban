import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListChecksIcon } from '@phosphor-icons/react';
import { cn } from '../lib/cn';
import {
  HeaderProgressIcon,
  type NormalizedTodoStatus,
  RunningPill,
  StepStatusIcon,
  normalizeTodoStatus,
} from './ChatTodoList';
import { Popover, PopoverContent, PopoverTrigger } from './Popover';
import { Tooltip } from './Tooltip';

export interface TodoProgressItem {
  content: string;
  status?: string | null;
}

interface TodoProgressPopupProps {
  todos: TodoProgressItem[];
  className?: string;
  onOpenWorkbench?: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const JUST_COMPLETED_DURATION_MS = 360;

export function TodoProgressPopup({
  todos,
  className,
  onOpenWorkbench,
  open: controlledOpen,
  onOpenChange,
}: TodoProgressPopupProps) {
  const { t } = useTranslation('tasks');
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = controlledOpen ?? uncontrolledOpen;

  const handleOpenChange = (next: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  };

  const prevStatusesRef = useRef<NormalizedTodoStatus[]>([]);
  const [justCompleted, setJustCompleted] = useState<Set<number>>(
    () => new Set()
  );

  const normalizedStatuses = useMemo(
    () => todos.map((todo) => normalizeTodoStatus(todo.status)),
    [todos]
  );
  const statusSignature = normalizedStatuses.join('|');

  useEffect(() => {
    const prev = prevStatusesRef.current;
    const newlyDone: number[] = [];
    normalizedStatuses.forEach((status, index) => {
      if (
        prev.length > index &&
        prev[index] !== 'completed' &&
        status === 'completed'
      ) {
        newlyDone.push(index);
      }
    });
    prevStatusesRef.current = normalizedStatuses;

    if (newlyDone.length === 0) return;

    setJustCompleted(new Set(newlyDone));
    const timer = window.setTimeout(() => {
      setJustCompleted(new Set());
    }, JUST_COMPLETED_DURATION_MS);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusSignature]);

  const isEmpty = todos.length === 0;

  const { total, completed, hasFailed, percentage, allDone } = useMemo(() => {
    const total = normalizedStatuses.length;
    const completed = normalizedStatuses.filter(
      (s) => s === 'completed'
    ).length;
    const hasFailed = normalizedStatuses.some((s) => s === 'failed');
    const percentage = total > 0 ? Math.round((completed / total) * 100) : 0;
    const allDone = total > 0 && completed === total && !hasFailed;
    return { total, completed, hasFailed, percentage, allDone };
  }, [normalizedStatuses]);

  const tooltipText = isEmpty
    ? t('todoPopup.noTasks')
    : t('todoPopup.progress', { completed, total });

  if (isEmpty) {
    return (
      <Tooltip content={tooltipText} side="bottom">
        <span className="inline-flex">
          <button
            type="button"
            disabled
            className={cn(
              'flex items-center justify-center text-lowest opacity-40 cursor-not-allowed',
              className
            )}
            aria-label={t('todoPopup.title')}
          >
            <ListChecksIcon className="size-icon-base" />
          </button>
        </span>
      </Tooltip>
    );
  }

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <Tooltip content={tooltipText} side="bottom">
        <span className="inline-flex">
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="todo-popup-trigger"
              className={cn(
                'inline-flex h-6 items-center gap-1.5 rounded-sm border px-2 font-ibm-plex-mono text-[11px] tabular-nums transition-colors shrink-0',
                'focus:outline-none focus-visible:ring-1 focus-visible:ring-brand',
                allDone
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-success hover:bg-emerald-500/25'
                  : hasFailed
                    ? 'border-error/45 bg-error/15 text-error hover:bg-error/25'
                    : isOpen
                      ? 'border-amber-500/45 bg-amber-500/15 hd-todo-accent-text hover:bg-amber-500/25'
                      : 'border-border bg-primary text-normal hover:border-amber-500/40',
                className
              )}
              aria-label={t('todoPopup.title')}
            >
              <ListChecksIcon className="size-3.5 shrink-0" />
              {allDone && (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 12 12"
                  fill="none"
                  className="size-3 shrink-0"
                >
                  <path
                    d="M2.5 6.2 4.9 8.5 9.5 3.6"
                    stroke="currentColor"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              <span>
                {completed}/{total}
              </span>
              {!allDone && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 rounded-full shrink-0',
                    hasFailed ? 'bg-error' : 'bg-brand'
                  )}
                />
              )}
            </button>
          </PopoverTrigger>
        </span>
      </Tooltip>
      <PopoverContent
        align="end"
        className="w-80 sm:w-96 max-h-[min(75vh,var(--radix-popover-content-available-height))] flex flex-col shadow-lg"
      >
        <div className="flex flex-col gap-2.5 min-h-0">
          {/* Header with progress ring, counter, and Workbench action */}
          <div className="flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <HeaderProgressIcon
                percentage={percentage}
                allDone={allDone}
                hasFailed={hasFailed}
              />
              <h4 className="text-xs font-semibold text-high truncate">
                {t('todoPopup.title')}
              </h4>
              <span
                className={cn(
                  'shrink-0 font-ibm-plex-mono text-[11px] tabular-nums',
                  allDone
                    ? 'text-success'
                    : hasFailed
                      ? 'text-error'
                      : 'hd-todo-accent-text'
                )}
              >
                {completed}/{total} ({percentage}%)
              </span>
            </div>

            {onOpenWorkbench && (
              <button
                type="button"
                onClick={() => {
                  handleOpenChange(false);
                  onOpenWorkbench();
                }}
                className="hd-todo-workbench-btn shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-brand"
              >
                Workbench →
              </button>
            )}
          </div>

          {/* Segmented Hive Amber Step Rail */}
          <div
            data-testid="todo-segmented-rail"
            className="flex items-center gap-1 shrink-0"
            aria-hidden="true"
          >
            {normalizedStatuses.map((status, index) => (
              <span
                key={`seg-${index}`}
                className={cn(
                  'h-1.5 flex-1 rounded-full transition-colors',
                  status === 'completed'
                    ? allDone
                      ? 'bg-success'
                      : 'bg-brand'
                    : status === 'in_progress'
                      ? 'hd-todo-seg-active'
                      : status === 'failed'
                        ? 'bg-error'
                        : 'bg-border/80'
                )}
              />
            ))}
          </div>

          {/* Step list */}
          <ul className="space-y-1 overflow-y-auto min-h-0 pr-0.5">
            {todos.map((todo, index) => {
              const norm = normalizedStatuses[index] ?? 'pending';
              const isJustCompleted = justCompleted.has(index);
              const stepNumber = String(index + 1).padStart(2, '0');

              return (
                <li
                  key={`${todo.content}-${index}`}
                  className={cn(
                    'rounded-md border px-2 py-1.5 text-xs flex items-start justify-between gap-2 transition-colors',
                    norm === 'in_progress'
                      ? 'border-amber-500/35 bg-amber-500/10'
                      : norm === 'failed'
                        ? 'border-error/30 bg-error/10'
                        : 'border-transparent',
                    isJustCompleted && 'is-just-completed'
                  )}
                >
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <span className="pt-0.5 h-4 w-4 flex items-center justify-center shrink-0">
                      <StepStatusIcon status={norm} />
                    </span>
                    <span
                      className={cn(
                        'flex-1 min-w-0 leading-5 break-words',
                        norm === 'completed' && 'text-low',
                        norm === 'cancelled' && 'text-low opacity-75',
                        norm === 'in_progress' && 'font-medium text-high',
                        norm === 'failed' && 'text-error',
                        norm === 'pending' && 'text-normal'
                      )}
                    >
                      {norm === 'completed' || norm === 'cancelled' ? (
                        <span className="hd-todo-strike">{todo.content}</span>
                      ) : (
                        todo.content
                      )}
                    </span>
                  </div>

                  {norm === 'in_progress' ? (
                    <RunningPill />
                  ) : norm === 'failed' ? (
                    <span className="shrink-0 font-ibm-plex-mono text-[10px] text-error pt-0.5">
                      lỗi
                    </span>
                  ) : norm === 'cancelled' ? (
                    <span className="shrink-0 font-ibm-plex-mono text-[10px] text-low pt-0.5">
                      bỏ qua
                    </span>
                  ) : (
                    <span className="shrink-0 font-ibm-plex-mono text-[10px] tabular-nums text-low/75 pt-0.5">
                      {stepNumber}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </PopoverContent>
    </Popover>
  );
}
