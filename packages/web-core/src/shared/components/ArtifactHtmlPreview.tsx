import { useMemo, useState } from 'react';
import {
  DesktopIcon,
  DeviceTabletIcon,
  DeviceMobileIcon,
  CodeIcon,
  EyeIcon,
} from '@phosphor-icons/react';
import { artifactDocument } from '@/shared/lib/artifactHtml';
import { cn } from '@/shared/lib/utils';

const devices = [
  { label: 'Desktop', width: '100%', icon: DesktopIcon },
  { label: 'Tablet', width: 768, icon: DeviceTabletIcon },
  { label: 'Mobile', width: 390, icon: DeviceMobileIcon },
];
const modes = [
  { label: 'Preview', icon: EyeIcon },
  { label: 'Source Code', icon: CodeIcon },
];

export function ArtifactHtmlPreview({
  issueId,
  path,
  content,
  name,
}: {
  issueId: string;
  path: string;
  content: string;
  name: string;
}) {
  const [device, setDevice] = useState(0);
  const [mode, setMode] = useState(0);
  const srcDoc = useMemo(
    () => artifactDocument(content, window.location.origin, issueId, path),
    [content, issueId, path]
  );
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-center gap-3 text-xs">
        {[modes, devices].map((items, group) => (
          <div
            key={group}
            className="inline-flex gap-1 rounded-lg border border-white/10 bg-zinc-900 p-1"
          >
            {items.map(({ label, icon: Icon }, i) => {
              const active = (group ? device : mode) === i;
              return (
                <button
                  key={label}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={active}
                  disabled={group === 1 && mode === 1}
                  onClick={() => (group ? setDevice(i) : setMode(i))}
                  className={cn(
                    'flex items-center gap-1.5 rounded-md px-2 py-1.5 disabled:opacity-40',
                    active
                      ? 'bg-brand/15 text-brand'
                      : 'text-zinc-300 hover:bg-white/10'
                  )}
                >
                  <Icon className="size-4" />
                  <span className={group ? 'hidden md:inline' : ''}>
                    {label}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <iframe
        title={name}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        style={{ width: devices[device].width }}
        className={cn(
          'mx-auto min-h-0 max-w-full flex-1 rounded-lg bg-white',
          mode === 1 && 'hidden'
        )}
      />
      {mode === 1 && (
        <pre
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto rounded-lg border border-white/10 bg-zinc-900 p-5 font-mono text-xs leading-relaxed whitespace-pre text-zinc-100"
        >
          {content}
        </pre>
      )}
    </>
  );
}
