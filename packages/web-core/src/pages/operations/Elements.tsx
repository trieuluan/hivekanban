import type { ReactNode } from 'react';
import {
  CheckCircleIcon,
  InfoIcon,
  WarningCircleIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { cn } from '@/shared/lib/utils';

export const action =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-panel px-3 py-1.5 text-xs font-medium text-normal transition-colors hover:border-brand/50 hover:text-high disabled:pointer-events-none disabled:opacity-45';
export const primary =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-brand bg-brand px-3 py-1.5 text-xs font-semibold text-on-brand transition-colors hover:bg-brand-hover disabled:pointer-events-none disabled:opacity-45';
export const split =
  'grid gap-4 items-start @4xl:grid-cols-[minmax(0,1.4fr)_minmax(320px,1fr)]';
export const line = 'flex items-center justify-between flex-wrap gap-2';
export const stack = 'flex flex-col gap-4 min-w-0';
export const muted = 'text-xs text-low';
export const mono = 'font-ibm-plex-mono text-xs tabular-nums';
export const choice = (active: boolean) =>
  cn(
    'w-full text-left flex flex-wrap items-center justify-between gap-2 border-b border-border/70 p-3.5 transition-colors hover:bg-secondary/60 break-words',
    active && 'bg-brand/[0.08] text-high'
  );

export type BadgeTone =
  | 'brand'
  | 'success'
  | 'warning'
  | 'error'
  | 'info'
  | 'neutral';

const badgeToneClass: Record<BadgeTone, string> = {
  brand: 'border-brand/35 bg-brand/15 text-brand',
  success: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  warning: 'border-warning/35 bg-warning/15 text-warning',
  error: 'border-error/35 bg-error/15 text-error',
  info: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
  neutral: 'border-border bg-secondary text-low',
};

export function statusBadgeTone(status?: string | null): BadgeTone {
  const s = (status ?? '').trim().toLowerCase();
  if (
    s === 'done' ||
    s === 'completed' ||
    s === 'verified' ||
    s === 'approved' ||
    s === 'ok'
  )
    return 'success';
  if (
    s === 'in review' ||
    s === 'in_review' ||
    s === 'cancelled' ||
    s === 'canceled' ||
    s === 'waiting' ||
    s === 'owner'
  )
    return 'warning';
  if (s === 'blocked' || s === 'failed' || s === 'error' || s === 'superseded')
    return 'error';
  if (
    s === 'in progress' ||
    s === 'in_progress' ||
    s === 'running' ||
    s === 'working'
  )
    return 'info';
  return 'neutral';
}

export function Panel({
  title,
  subtitle,
  tools,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 overflow-hidden rounded-2xl border border-border bg-panel/30">
      <div
        className={cn(line, 'border-b border-border bg-secondary/50 px-4 py-3')}
      >
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-high">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-low">{subtitle}</p>}
        </div>
        {tools}
      </div>
      {children}
    </section>
  );
}

export function Stats({
  items,
}: {
  items: ([string, ReactNode] | [string, ReactNode, string?])[];
}) {
  return (
    <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
      {items.map(([k, v, sub]) => (
        <div
          key={k}
          className="rounded-xl border border-border bg-secondary/45 px-4 py-3"
        >
          <div className={muted}>{k}</div>
          <strong className="mt-1 block font-ibm-plex-mono text-lg font-semibold tabular-nums text-high">
            {v}
          </strong>
          {sub && <div className="mt-0.5 text-xs text-low">{sub}</div>}
        </div>
      ))}
    </div>
  );
}

export function Tabs({
  items,
  value,
  onChange,
}: {
  items: string[];
  value: number;
  onChange: (i: number) => void;
}) {
  return (
    <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border bg-primary/60 p-0.5">
      {items.map((v, i) => (
        <button
          type="button"
          aria-pressed={value === i}
          key={v}
          onClick={() => onChange(i)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
            value === i
              ? 'bg-secondary text-high shadow-sm'
              : 'text-low hover:text-normal'
          )}
        >
          {v}
        </button>
      ))}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="p-5 text-xs text-low">{children}</div>;
}

export function Badge({
  children,
  tone = 'brand',
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
        badgeToneClass[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

const alertToneClass: Record<'info' | 'warning' | 'error' | 'success', string> =
  {
    info: 'border-sky-500/35 bg-sky-500/10 text-sky-200',
    warning: 'border-warning/35 bg-warning/10 text-warning',
    error: 'border-error/35 bg-error/10 text-error',
    success: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
  };

const alertIcons = {
  info: InfoIcon,
  warning: WarningIcon,
  error: WarningCircleIcon,
  success: CheckCircleIcon,
} as const;

export function AlertBanner({
  tone,
  title,
  actions,
  children,
}: {
  tone: 'info' | 'warning' | 'error' | 'success';
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const Icon = alertIcons[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={cn(
        'flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs',
        alertToneClass[tone]
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0" weight="fill" />
        <div className="min-w-0 flex-1 space-y-1">
          {title && <div className="font-semibold">{title}</div>}
          <div className="leading-relaxed opacity-95">{children}</div>
        </div>
      </div>
      {actions && <div className="shrink-0">{actions}</div>}
    </div>
  );
}

export function SwitchToggle({
  checked,
  disabled,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-45',
        checked ? 'justify-end bg-brand' : 'justify-start bg-border'
      )}
    >
      <span className="size-4 rounded-full bg-primary shadow-sm" />
    </button>
  );
}

export function Detail({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        line,
        'border-b border-border/70 px-4 py-2.5 text-xs last:border-b-0'
      )}
    >
      <span className="text-low">{label}</span>
      <span className="font-medium text-high break-words [overflow-wrap:anywhere]">
        {children}
      </span>
    </div>
  );
}

export function Loading({ error }: { error: unknown }) {
  return (
    <div role="status" className="p-4 text-xs text-low">
      {error instanceof Error
        ? error.message
        : error
          ? 'Không tải được dữ liệu'
          : 'Đang tải…'}
    </div>
  );
}
