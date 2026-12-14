import { LockSimpleIcon } from '@phosphor-icons/react';
import type { TaskLink } from '@/shared/lib/taskOrigin';

interface Props {
  links?: TaskLink[];
  onOpen: (issueId: string) => void;
  surface?: 'card' | 'detail' | 'workspace';
}

export function TaskOriginLinks({ links, onOpen, surface = 'card' }: Props) {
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
        const policy = link.verification
          ? 'Ghim bản nghiệm thu. Không merge hoặc push. Nếu cần sửa code, tạo thẻ riêng.'
          : 'Chờ bản nguồn vào nhánh mặc định rồi merge độc lập.';
        const label = from ? '↳ Từ ' + link.key : '↗ ' + link.key;
        const kind = link.verification
          ? from
            ? 'Nghiệm thu'
            : 'Nghiệm thu độc lập'
          : 'Việc tiếp nối';
        const text = inWorkspace
          ? (from ? '← ' : '↗ ') + link.key + ' @ ' + link.revision.slice(0, 7)
          : label +
            ' · ' +
            kind +
            (surface === 'detail' ? ' · ' + link.revision.slice(0, 7) : '');
        const title = [
          label + ' · ' + kind,
          link.branch,
          link.revision,
          policy,
          'Không chặn thẻ nguồn.',
          !link.available ? 'Thẻ nguồn hiện không khả dụng.' : null,
        ]
          .filter(Boolean)
          .join('\n');
        return (
          <button
            key={link.direction + link.id}
            type="button"
            title={title}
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
            className="inline-flex max-w-full shrink-0 items-center gap-1 rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 text-xs font-medium text-high hover:bg-sky-500/20 disabled:opacity-70"
          >
            <span className="truncate">{text}</span>
            {inWorkspace && link.verification && (
              <LockSimpleIcon className="size-3 shrink-0" aria-hidden="true" />
            )}
          </button>
        );
      })}
    </div>
  );
}
