import { useLayoutEffect, useState, type RefObject } from 'react';
import type {
  KanbanSpotlightGraph,
  SpotlightEdgeTone,
} from '../model/kanbanSpotlight';

interface RenderedEdge {
  id: string;
  d: string;
  label: string;
  mx: number;
  my: number;
  labelWidth: number;
  tone: SpotlightEdgeTone;
}

interface KanbanSpotlightOverlayProps {
  containerRef: RefObject<HTMLElement | null>;
  spotlight: KanbanSpotlightGraph | null;
  disabled?: boolean;
}

function getToneStroke(tone: SpotlightEdgeTone): string {
  switch (tone) {
    case 'blocking':
      return 'hsl(var(--error))';
    case 'verification':
      return 'hsl(var(--_info))';
    case 'follow_up':
      return 'hsl(var(--merged))';
    case 'hierarchy':
      return 'hsl(var(--success))';
  }
}

function isNodeVisibleInScrollColumn(el: HTMLElement): boolean {
  const scrollParent = el.closest('.overflow-y-auto');
  if (!scrollParent) return true;
  const colRect = scrollParent.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  return rect.bottom > colRect.top + 8 && rect.top < colRect.bottom - 8;
}

function resolveNodeElement(
  container: HTMLElement,
  issueId: string,
  parentByIssueId: ReadonlyMap<string, string>
): { nodeId: string; el: HTMLElement } | null {
  const direct = container.querySelector<HTMLElement>(
    `[data-kanban-issue-node="${issueId}"]`
  );
  if (direct && isNodeVisibleInScrollColumn(direct)) {
    return { nodeId: issueId, el: direct };
  }
  const parentId = parentByIssueId.get(issueId);
  if (!parentId) return null;
  const parentEl = container.querySelector<HTMLElement>(
    `[data-kanban-issue-node="${parentId}"]`
  );
  if (parentEl && isNodeVisibleInScrollColumn(parentEl)) {
    return { nodeId: parentId, el: parentEl };
  }
  return null;
}

export function KanbanSpotlightOverlay({
  containerRef,
  spotlight,
  disabled = false,
}: KanbanSpotlightOverlayProps) {
  const [svgSize, setSvgSize] = useState({ width: 0, height: 0 });
  const [renderedEdges, setRenderedEdges] = useState<RenderedEdge[]>([]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !spotlight || disabled) {
      setRenderedEdges([]);
      return;
    }

    let rafId = 0;

    const computeGeometry = () => {
      const containerRect = container.getBoundingClientRect();
      const width = Math.max(1, containerRect.width);
      const height = Math.max(1, containerRect.height);
      setSvgSize((prev) =>
        prev.width === width && prev.height === height
          ? prev
          : { width, height }
      );

      const nextEdges: RenderedEdge[] = [];
      const seenPair = new Set<string>();

      for (const edge of spotlight.edges) {
        const fromResolved = resolveNodeElement(
          container,
          edge.fromIssueId,
          spotlight.parentByIssueId
        );
        const toResolved = resolveNodeElement(
          container,
          edge.toIssueId,
          spotlight.parentByIssueId
        );
        if (!fromResolved || !toResolved) continue;
        // Avoid self-loops when collapsed children map back to their parent card.
        if (fromResolved.nodeId === toResolved.nodeId) continue;

        const dedupeKey = `${fromResolved.nodeId}->${toResolved.nodeId}:${edge.tone}`;
        if (seenPair.has(dedupeKey)) continue;
        seenPair.add(dedupeKey);

        const r1 = fromResolved.el.getBoundingClientRect();
        const r2 = toResolved.el.getBoundingClientRect();
        if (r1.width === 0 || r2.width === 0) continue;

        const c1x = r1.left - containerRect.left + r1.width / 2;
        const c1y = r1.top - containerRect.top + r1.height / 2;
        const c2x = r2.left - containerRect.left + r2.width / 2;
        const c2y = r2.top - containerRect.top + r2.height / 2;

        const isCrossColumn = Math.abs(c1x - c2x) > 40;
        let x1: number;
        let x2: number;
        if (isCrossColumn) {
          if (c1x < c2x) {
            x1 = r1.right - containerRect.left;
            x2 = r2.left - containerRect.left;
          } else {
            x1 = r1.left - containerRect.left;
            x2 = r2.right - containerRect.left;
          }
        } else {
          x1 = r1.right - containerRect.left - 10;
          x2 = r2.right - containerRect.left - 10;
        }
        const y1 = c1y;
        const y2 = c2y;

        const dx = Math.abs(x2 - x1);
        const ctrlOffset = Math.max(44, dx * 0.45);
        const cx1 = isCrossColumn
          ? c1x < c2x
            ? x1 + ctrlOffset
            : x1 - ctrlOffset
          : x1 + 48;
        const cx2 = isCrossColumn
          ? c1x < c2x
            ? x2 - ctrlOffset
            : x2 + ctrlOffset
          : x2 + 48;

        const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${y1.toFixed(1)}, ${cx2.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
        const mx = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
        const my = 0.125 * y1 + 0.375 * y1 + 0.375 * y2 + 0.125 * y2;
        const labelWidth = Math.max(60, edge.label.length * 7 + 16);

        nextEdges.push({
          id: edge.id,
          d,
          label: edge.label,
          mx,
          my,
          labelWidth,
          tone: edge.tone,
        });
      }

      setRenderedEdges(nextEdges);
    };

    const scheduleCompute = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(computeGeometry);
    };

    computeGeometry();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(scheduleCompute)
        : null;
    resizeObserver?.observe(container);

    container.addEventListener('scroll', scheduleCompute, {
      capture: true,
      passive: true,
    });
    window.addEventListener('resize', scheduleCompute);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      container.removeEventListener('scroll', scheduleCompute, {
        capture: true,
      });
      window.removeEventListener('resize', scheduleCompute);
    };
  }, [containerRef, spotlight, disabled]);

  if (!spotlight || disabled || renderedEdges.length === 0) {
    return null;
  }

  return (
    <svg
      width={svgSize.width}
      height={svgSize.height}
      viewBox={`0 0 ${Math.max(1, svgSize.width)} ${Math.max(1, svgSize.height)}`}
      className="pointer-events-none absolute inset-0 z-20 overflow-visible"
      aria-hidden="true"
    >
      <defs>
        {(['blocking', 'verification', 'follow_up', 'hierarchy'] as const).map(
          (tone) => (
            <marker
              key={tone}
              id={`hk-spotlight-arrow-${tone}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={getToneStroke(tone)} />
            </marker>
          )
        )}
      </defs>
      {renderedEdges.map((edge) => {
        const stroke = getToneStroke(edge.tone);
        return (
          <g key={edge.id}>
            <path
              d={edge.d}
              fill="none"
              stroke={stroke}
              strokeWidth={2}
              strokeLinecap="round"
              markerEnd={`url(#hk-spotlight-arrow-${edge.tone})`}
              opacity={0.9}
            />
            <rect
              x={edge.mx - edge.labelWidth / 2}
              y={edge.my - 10}
              width={edge.labelWidth}
              height={20}
              rx={10}
              fill="hsl(var(--bg-panel))"
              stroke={stroke}
              strokeWidth={1.25}
            />
            <text
              x={edge.mx}
              y={edge.my + 4}
              textAnchor="middle"
              fontSize={11}
              fontWeight={600}
              fill="hsl(var(--text-high))"
            >
              {edge.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
