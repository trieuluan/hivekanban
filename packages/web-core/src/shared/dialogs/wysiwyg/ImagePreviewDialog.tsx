import { ImagePreviewError } from '@/shared/components/ImagePreviewError';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { create, useModal } from '@ebay/nice-modal-react';
import {
  ArrowSquareOutIcon,
  DownloadSimpleIcon,
  ImageIcon,
  XIcon,
} from '@phosphor-icons/react';
import { InteractiveImageViewer } from '@vibe/ui/components/InteractiveImageViewer';
import { getDesktopBridge, isDesktopMac } from '@vibe/ui/lib/platform';
import { defineModal } from '@/shared/lib/modals';
import { cn, formatFileSize } from '@/shared/lib/utils';

export interface ImagePreviewDialogProps {
  imageUrl: string;
  altText: string;
  fileName?: string;
  format?: string;
  sizeBytes?: bigint | null;
}

const ImagePreviewDialogImpl = create<ImagePreviewDialogProps>((props) => {
  const modal = useModal();
  const { imageUrl, altText, fileName, format, sizeBytes } = props;
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(
    null
  );

  useEffect(() => {
    if (!modal.visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        modal.hide();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal]);

  if (!modal.visible || typeof document === 'undefined') {
    return null;
  }

  const showMacTrafficLightClearance =
    getDesktopBridge() !== null && isDesktopMac();

  const metadataParts: string[] = [];
  if (dimensions) {
    metadataParts.push(`${dimensions.w} × ${dimensions.h}`);
  }
  if (format) {
    metadataParts.push(format.toUpperCase());
  }
  const sizeStr = formatFileSize(sizeBytes);
  if (sizeStr) {
    metadataParts.push(sizeStr);
  }
  const metadataLine = metadataParts.join(' · ');

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={fileName ?? altText}
      data-no-drag=""
      onClick={() => modal.hide()}
      className="fixed inset-0 z-50 flex flex-col bg-zinc-950/95 select-none"
    >
      <header
        data-no-drag=""
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-zinc-950/80 py-2.5',
          showMacTrafficLightClearance ? 'pl-[80px] pr-4' : 'px-4'
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <ImageIcon className="size-4 shrink-0 text-brand" />
          <span className="truncate text-sm font-medium text-white">
            {fileName ?? altText}
          </span>
          {metadataLine && (
            <span className="hidden shrink-0 rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-zinc-400 tabular-nums sm:inline-flex">
              {metadataLine}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => modal.hide()}
          className="rounded-lg border border-white/10 bg-white/5 p-2 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
          aria-label="Đóng"
          title="Đóng (Esc)"
        >
          <XIcon className="size-4" weight="bold" />
        </button>
      </header>

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <InteractiveImageViewer
          errorFallback={<ImagePreviewError src={imageUrl} />}
          src={imageUrl}
          alt={altText}
          toolbarLayout="bottom-floating"
          theme="dark"
          onDimensionsChange={setDimensions}
          rightControls={
            <div className="flex items-center gap-1">
              <a
                href={imageUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-md border border-white/10 bg-white/5 p-1.5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                aria-label="Mở tab mới"
                title="Mở ở tab mới"
              >
                <ArrowSquareOutIcon className="size-3.5" />
              </a>
              <a
                href={imageUrl}
                download={fileName ?? 'image.png'}
                className="rounded-md border border-white/10 bg-white/5 p-1.5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                aria-label="Tải xuống"
                title="Tải xuống"
              >
                <DownloadSimpleIcon className="size-3.5" />
              </a>
            </div>
          }
        />
      </div>
    </div>,
    document.body
  );
});

export const ImagePreviewDialog = defineModal<ImagePreviewDialogProps, void>(
  ImagePreviewDialogImpl
);
