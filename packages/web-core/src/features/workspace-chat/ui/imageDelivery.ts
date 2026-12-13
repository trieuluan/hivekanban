import { BaseCodingAgent } from 'shared/types';
import type { LocalAttachmentMetadata } from '@vibe/ui/components/WorkspaceContext';

// Preflight only. The executor verifies workspace ownership, bytes and encoded
// sizes at send time (ADR-063). A route may still reject vision inputs.
export function imageDelivery(
  executor: BaseCodingAgent | null,
  markdown: string,
  images: readonly { src: string; alt: string }[],
  uploads: readonly LocalAttachmentMetadata[] = []
) {
  const distinct = new Map(images.map((image) => [image.src, image.alt]));
  const count = distinct.size;
  if (!executor) return { mode: 'unknown', count } as const;
  if (executor === BaseCodingAgent.ANTIGRAVITY)
    return { mode: 'tool', count } as const;
  if (
    ![BaseCodingAgent.CLAUDE_CODE, BaseCodingAgent.CODEX].includes(executor) ||
    markdown.trimStart().startsWith('/')
  )
    return { mode: 'links', count } as const;

  const warnings: string[] = [];
  let index = 0;
  for (const [path, alt] of distinct) {
    const upload = uploads.find((a) => a.path === path || a.proxy_url === path);
    const name = upload?.file_name || alt || path;
    if (
      ++index > 8 ||
      (upload && upload.size_bytes > 20 * 1024 * 1024) ||
      (upload?.mime_type.startsWith('image/')
        ? !/^image\/(png|jpe?g|webp|gif)$/i.test(upload.mime_type)
        : /\.(bmp|svg|avif|heic|heif)$/i.test(path))
    ) {
      warnings.push(name);
    }
  }
  return { mode: 'native', count, warnings } as const;
}
