import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/utils';
export const action =
  'rounded-md border border-border bg-panel px-3 py-1.5 text-sm font-medium text-normal hover:border-brand hover:text-brand disabled:opacity-50 disabled:pointer-events-none';
export const primary = action + ' !bg-brand !text-on-brand';
export const split =
  'grid gap-4 items-start @4xl:grid-cols-[minmax(0,1.45fr)_minmax(300px,1fr)]';
export const line = 'flex items-center justify-between flex-wrap gap-2';
export const stack = 'flex flex-col gap-4 min-w-0';
export const muted = 'text-xs text-low';
export const mono = 'font-ibm-plex-mono text-xs tabular-nums';
export const choice = (active: boolean) =>
  cn(
    'w-full text-left flex flex-wrap items-center justify-between gap-2 border-b border-border p-3 hover:bg-secondary break-words',
    active && 'bg-brand/10 text-brand'
  );
export function Panel({
  title,
  tools,
  children,
}: {
  title: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-border">
      <div className={cn(line, 'bg-secondary border-b px-4 py-3')}>
        <h2 className="text-base text-high font-semibold">{title}</h2>
        {tools}
      </div>
      {children}
    </section>
  );
}
export function Stats({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="grid grid-cols-2 @2xl:grid-cols-4 rounded-xl border bg-secondary py-3">
      {items.map(([k, v]) => (
        <div key={k} className="border-l first:border-l-0 px-4 py-1">
          <div className={muted}>{k}</div>
          <strong className="text-xl font-medium font-ibm-plex-mono text-high">
            {v}
          </strong>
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
    <div className="flex flex-wrap rounded-lg bg-secondary p-1 border">
      {items.map((v, i) => (
        <button
          type="button"
          aria-pressed={value === i}
          key={v}
          onClick={() => onChange(i)}
          className={cn(
            'rounded-md px-3 py-1 text-xs font-medium hover:text-high',
            value === i ? 'bg-brand/15 text-brand' : 'text-low'
          )}
        >
          {v}
        </button>
      ))}
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="p-4 text-sm text-low">{children}</div>;
}
export function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md border border-brand/30 bg-brand/10 px-2 py-0.5 text-xs text-brand">
      {children}
    </span>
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
    <div className={cn(line, 'border-b p-3 last:border-b-0')}>
      <span className="text-low">{label}</span>
      <span className="break-all text-high">{children}</span>
    </div>
  );
}
export function Loading({ error }: { error: unknown }) {
  return (
    <div role="status" className="p-4">
      {error instanceof Error
        ? error.message
        : error
          ? 'Không tải được dữ liệu'
          : 'Đang tải…'}
    </div>
  );
}
