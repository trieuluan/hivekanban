import {
  ArrowElbowDownRightIcon,
  FlaskIcon,
  LockSimpleIcon,
} from '@phosphor-icons/react';
import {
  RelationPreviewTooltip,
  type RelationPreviewData,
} from '@vibe/ui/components/RelationPreviewTooltip';
import { cn } from '@/shared/lib/utils';
import type { TaskLink } from '@/shared/lib/taskOrigin';

interface Props {
  links?: TaskLink[];
  onOpen: (issueId: string) => void;
  surface?: 'card' | 'detail' | 'workspace';
  getPreviewForIssue?: (
    issueId: string,
    link: TaskLink
  ) => RelationPreviewData | null;
}

export function TaskOriginLinks({
  links,
  onOpen,
  surface = 'card',
  getPreviewForIssue,
}: Props) {
  if (!links?.length) return null;
  const inWorkspace = surface === 'workspace';
  return (
    <div
      className={
        inWorkspace
          ? 'flex min-w-0 shrink-0 gap-1 overflow-x-auto px-2 py-1'
          : 'flex min-w-0 flex-wrap gap-1'
      }
    >
      {links.map((link) => {
        const from = link.direction === 'from';
        const preview = getPreviewForIssue?.(link.id, link) ?? null;
        const targetStatusName = preview?.statusName;
        const policy = link.verification
          ? 'Ghim bản nghiệm thu. Không merge hoặc push. Nếu cần sửa code, tạo thẻ riêng.'
          : 'Chờ bản nguồn vào nhánh mặc định rồi merge độc lập.';
        const shortRev = link.revision.slice(0, 7);
        const kind = link.verification
          ? from
            ? 'Nghiệm thu'
            : 'Nghiệm thu độc lập'
          : 'Việc tiếp nối';
        const text = inWorkspace
          ? (from ? '← ' : '↗ ') + link.key + ' @ ' + shortRev
          : link.verification
            ? from
              ? `Nghiệm thu từ ${link.key} @ ${shortRev}`
              : `Nghiệm thu → ${link.key}${targetStatusName ? ` · ${targetStatusName}` : ''}`
            : from
              ? `Tiếp nối ${link.key}${surface === 'detail' ? ` · ${shortRev}` : ''}`
              : `Tiếp nối → ${link.key}${targetStatusName ? ` · ${targetStatusName}` : ''}`;

        const title = [
          `${kind} · ${link.key}`,
          link.branch,
          link.revision,
          policy,
          'Không chặn thẻ nguồn.',
          !link.available ? 'Thẻ nguồn hiện không khả dụng.' : null,
        ]
          .filter(Boolean)
          .join('\n');

        const chipColorClass = link.verification
          ? 'border-sky-500/35 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20'
          : 'border-violet-500/35 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20';

        const button = (
          <button
            type="button"
            title={preview ? undefined : title}
            aria-label={title}
            disabled={!link.available}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onOpen(link.id);
            }}
            className={cn(
              'inline-flex max-w-full shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium disabled:opacity-70 transition-colors',
              chipColorClass
            )}
          >
            {!inWorkspace &&
              (link.verification ? (
                <FlaskIcon className="size-3 shrink-0" weight="bold" />
              ) : (
                <ArrowElbowDownRightIcon
                  className="size-3 shrink-0"
                  weight="bold"
                />
              ))}
            <span className="truncate">{text}</span>
            {link.verification && (from || inWorkspace) && (
              <LockSimpleIcon className="size-3 shrink-0" aria-hidden="true" />
            )}
          </button>
        );

        return (
          <RelationPreviewTooltip
            key={link.direction + link.id}
            preview={preview}
          >
            {button}
          </RelationPreviewTooltip>
        );
      })}
    </div>
  );
}
