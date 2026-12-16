import { useState } from 'react';
import {
  CaretDownIcon,
  CaretRightIcon,
  CrosshairIcon,
  GlobeIcon,
  XIcon,
} from '@phosphor-icons/react';
import type {
  BrowserContextBlock,
  BrowserContextPreviewItem,
} from './browserContext';

function toneBadgeClass(tone: BrowserContextPreviewItem['tone']) {
  switch (tone) {
    case 'warning':
      return 'border-warning/35 bg-warning/15 text-warning';
    case 'error':
      return 'border-error/35 bg-error/15 text-error';
    case 'brand':
      return 'border-brand/35 bg-brand/15 text-brand';
    default:
      return 'border-border bg-secondary text-normal';
  }
}

function ContextPreviewItemRow({ item }: { item: BrowserContextPreviewItem }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 font-ibm-plex-mono text-2xs">
      <span
        className={
          'shrink-0 rounded border px-1.5 py-0.5 font-semibold ' +
          toneBadgeClass(item.tone)
        }
      >
        {item.badge}
      </span>
      {item.method && (
        <span className="shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-medium text-normal">
          {item.method}
        </span>
      )}
      <span className="min-w-0 font-medium text-high break-words [overflow-wrap:anywhere]">
        {item.primary}
      </span>
      {item.secondary && (
        <span className="truncate text-low">{item.secondary}</span>
      )}
      {item.count !== undefined && item.count > 1 && (
        <span className="rounded border border-border bg-secondary px-1 py-0.5 text-low">
          ×{item.count}
        </span>
      )}
    </div>
  );
}

export function BrowserContextDraftTray({
  blocks,
  disabled,
  onRemove,
}: {
  blocks: BrowserContextBlock[];
  disabled?: boolean;
  onRemove: (index: number) => void;
}) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  if (!blocks.length) return null;

  const activeBlock =
    expandedIndex !== null ? (blocks[expandedIndex] ?? null) : null;

  return (
    <div className="mb-1.5 flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {blocks.map((block, index) => {
          const isExpanded = expandedIndex === index;
          const Icon = block.kind === 'elements' ? CrosshairIcon : GlobeIcon;
          const iconColor =
            block.kind === 'elements' ? 'text-brand' : 'text-warning';

          return (
            <div
              key={`${block.label}-${index}`}
              className={
                'inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-colors ' +
                (isExpanded
                  ? 'border-brand/50 bg-brand/10 text-high'
                  : 'border-border bg-secondary/70 text-normal hover:bg-secondary')
              }
            >
              <button
                type="button"
                onClick={() =>
                  setExpandedIndex((prev) => (prev === index ? null : index))
                }
                className="inline-flex min-w-0 items-center gap-1.5 text-left"
              >
                <Icon className={'size-3.5 shrink-0 ' + iconColor} />
                <span className="shrink-0 font-medium">{block.label}</span>
                {block.hint && (
                  <span className="max-w-[180px] truncate font-ibm-plex-mono text-2xs text-low">
                    · {block.hint}
                  </span>
                )}
                {isExpanded ? (
                  <CaretDownIcon className="size-3 shrink-0 text-low" />
                ) : (
                  <CaretRightIcon className="size-3 shrink-0 text-low" />
                )}
              </button>
              <button
                type="button"
                aria-label="Bỏ ngữ cảnh"
                disabled={disabled}
                onClick={() => {
                  if (expandedIndex === index) {
                    setExpandedIndex(null);
                  } else if (expandedIndex !== null && expandedIndex > index) {
                    setExpandedIndex(expandedIndex - 1);
                  }
                  onRemove(index);
                }}
                className="rounded p-0.5 text-low transition-colors hover:bg-primary/60 hover:text-high disabled:opacity-40"
              >
                <XIcon className="size-3" />
              </button>
            </div>
          );
        })}
      </div>

      {activeBlock && (
        <div className="space-y-1.5 rounded-lg border border-border bg-secondary/50 p-2.5 text-xs">
          <div className="font-medium text-high">
            Preview · {activeBlock.label}
          </div>
          {activeBlock.items.length > 0 ? (
            <div className="space-y-1">
              {activeBlock.items.map((item, idx) => (
                <ContextPreviewItemRow key={idx} item={item} />
              ))}
            </div>
          ) : (
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words font-ibm-plex-mono text-2xs text-low [overflow-wrap:anywhere]">
              {activeBlock.detail}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function BrowserContextMessageCard({
  blocks,
}: {
  blocks: BrowserContextBlock[];
}) {
  const [expanded, setExpanded] = useState(false);

  if (!blocks.length) return null;

  const summaryLabel = blocks.map((block) => block.label).join(', ');
  const allItems = blocks.flatMap((block) => block.items);

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="inline-flex max-w-full items-center justify-between gap-2 rounded-lg border border-border bg-primary/60 px-2.5 py-1.5 text-xs text-normal transition-colors hover:border-brand/40 hover:text-high"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <GlobeIcon className="size-3.5 shrink-0 text-brand" />
          <span className="truncate font-medium">
            Ngữ cảnh Preview · {summaryLabel}
          </span>
        </span>
        <span className="shrink-0 text-2xs text-low">
          {expanded ? 'Thu gọn ▴' : 'Xem chi tiết ▾'}
        </span>
      </button>

      {expanded && (
        <div className="mt-1.5 space-y-1.5 rounded-lg border border-border bg-primary/80 p-2.5">
          {allItems.length > 0
            ? allItems.map((item, idx) => (
                <ContextPreviewItemRow key={idx} item={item} />
              ))
            : blocks.map((block, idx) => (
                <pre
                  key={idx}
                  className="max-h-36 overflow-auto whitespace-pre-wrap break-words font-ibm-plex-mono text-2xs text-low [overflow-wrap:anywhere]"
                >
                  {block.detail}
                </pre>
              ))}
        </div>
      )}
    </div>
  );
}
