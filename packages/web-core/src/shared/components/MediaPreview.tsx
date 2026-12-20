import { useEffect, useState } from 'react';
import {
  pdfLimit,
  previewBytes,
  type mediaKind,
} from '@/shared/lib/mediaPreview';

export type MediaKind = NonNullable<ReturnType<typeof mediaKind>>;

export function MediaPreview({
  src,
  name,
  kind,
}: {
  src: string;
  name: string;
  kind: MediaKind;
}) {
  const [failed, setFailed] = useState(false);
  const [pdf, setPdf] = useState('');
  useEffect(() => {
    if (kind !== 'pdf') return;
    // Keep the download endpoint sandboxed. Only pass a bounded, typed PDF
    // to the browser viewer, never a navigable arbitrary HTML response.
    const controller = new AbortController();
    let url = '';
    fetch(src, { signal: controller.signal })
      .then((response) => previewBytes(response, pdfLimit))
      .then((bytes) => {
        if (controller.signal.aborted) return;
        if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-')
          throw new Error('Invalid PDF');
        url = URL.createObjectURL(
          new Blob([bytes], { type: 'application/pdf' })
        );
        setPdf(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [src, kind]);

  const fallback = (
    <p role="status" className="p-4 text-center text-sm">
      Không thể xem trước {name}. Hãy tải tệp xuống để mở.
    </p>
  );
  if (failed || !src) return fallback;
  if (kind === 'pdf')
    return pdf ? (
      <object
        aria-label={name}
        type="application/pdf"
        data={pdf}
        className="h-full w-full"
        onClick={(e) => e.stopPropagation()}
      >
        {fallback}
      </object>
    ) : (
      <span role="status">Đang tải PDF…</span>
    );
  const props = {
    src,
    controls: true,
    preload: 'metadata' as const,
    'aria-label': name,
    onError: () => setFailed(true),
  };
  return kind === 'video' ? (
    <video
      {...props}
      playsInline
      onClick={(e) => e.stopPropagation()}
      className="max-h-full w-full rounded-lg bg-black object-contain"
    />
  ) : (
    <div
      className="flex w-full max-w-lg flex-col items-center gap-3 rounded-xl border border-white/10 bg-zinc-900 p-6 text-zinc-100"
      onClick={(e) => e.stopPropagation()}
    >
      <p className="break-all text-sm font-medium">{name}</p>
      <audio {...props} className="w-full" />
    </div>
  );
}
