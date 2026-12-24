import { ArrowLeftIcon, XIcon } from '@phosphor-icons/react';
import { useRef, useEffect } from 'react';

export interface PlanMockupSnapshot {
  html: string;
  notes?: string | null;
  version?: number;
  revision: string;
  label: string;
  vi: boolean;
}

export function mockupTitle({ vi, version, revision }: PlanMockupSnapshot) {
  return (
    'Mockup · ' +
    (version != null
      ? (vi ? 'Bản ' : 'Version ') + version
      : revision.slice(0, 12))
  );
}

export function PlanMockup({
  snapshot,
  onBack,
  onClose,
  expanded,
  onToggleExpand,
}: {
  snapshot: PlanMockupSnapshot;
  onBack?: () => void;
  onClose: () => void;
  expanded?: boolean;
  onToggleExpand?: () => void;
}) {
  const { vi, html, notes, label, revision } = snapshot;
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className="flex h-full min-h-0 flex-col bg-primary text-normal">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-secondary px-3 py-1.5 text-xs">
        {onBack && (
          <button
            ref={back}
            type="button"
            className="flex items-center gap-1 rounded border border-border px-2 py-1 hover:text-high"
            onClick={onBack}
          >
            <ArrowLeftIcon />
            {vi ? 'Về hộp duyệt' : 'Back to review'}
          </button>
        )}
        <strong className="text-sky-300">{mockupTitle(snapshot)}</strong>
        <span className="min-w-0 flex-1 truncate text-low">
          {label} · {revision.slice(0, 12)}
        </span>
        {onToggleExpand && (
          <button
            type="button"
            className="rounded border border-border px-2 py-1 hover:text-high"
            onClick={onToggleExpand}
          >
            {expanded
              ? vi
                ? 'Thu gọn'
                : 'Collapse'
              : vi
                ? 'Mở rộng'
                : 'Expand'}
          </button>
        )}
        <button
          type="button"
          className="rounded p-1 hover:bg-tertiary"
          aria-label={vi ? 'Đóng mockup' : 'Close mockup'}
          onClick={onClose}
        >
          <XIcon className="size-4" />
        </button>
      </header>
      <iframe
        className="block min-h-0 w-full flex-1 border-0"
        title={mockupTitle(snapshot)}
        sandbox="allow-scripts"
        srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">${html}`}
      />
      {notes && (
        <details className="max-h-[25%] shrink-0 overflow-auto whitespace-pre-wrap break-words border-t border-border px-3 py-1 text-xs">
          <summary className="cursor-pointer">
            {vi ? 'Ghi chú mockup' : 'Mockup notes'}
          </summary>
          {notes}
        </details>
      )}
    </section>
  );
}
