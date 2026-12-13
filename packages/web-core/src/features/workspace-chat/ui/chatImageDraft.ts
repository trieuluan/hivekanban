import { isImageAttachment } from '@vibe/ui/lib/is-image-attachment';

export interface ExtractedChatImage {
  raw: string;
  alt: string;
  src: string;
}

const IMAGE_MARKDOWN_RE =
  /!\[((?:\\.|[^\]\\\r\n])*)\]\((\/api\/attachments\/[^)\s]+|\.vibe-attachments\/[^)\s]+)\)/g;

export function splitChatImageAttachments(markdown: string): {
  images: ExtractedChatImage[];
  text: string;
} {
  const images: ExtractedChatImage[] = [];
  const text = markdown
    .replace(IMAGE_MARKDOWN_RE, (raw, alt: string, src: string) => {
      if (src.startsWith('/api/attachments/') || isImageAttachment(src, alt)) {
        images.push({ raw, alt, src });
        return '';
      }
      return raw;
    })
    .replace(/^\n+|\n+$/g, '')
    .replace(/\n{3,}/g, '\n\n');
  return { images, text };
}

export function combineChatImageAttachments(
  images: ExtractedChatImage[],
  text: string
): string {
  if (images.length === 0) return text;
  const imgBlock = images.map((img) => img.raw).join('\n');
  if (!text.trim()) return imgBlock;
  return `${imgBlock}\n\n${text}`;
}

// A late Lexical update can still hold the images from before send/remove.
// Only the current draft owns attachments. Ignore events for retired images.
export function applyChatTextChange(
  current: string,
  renderedImages: ExtractedChatImage[],
  nextText: string
): string | null {
  const { images } = splitChatImageAttachments(current);
  if (
    images.length !== renderedImages.length ||
    images.some((image, index) => image.raw !== renderedImages[index].raw)
  ) {
    return null;
  }
  return combineChatImageAttachments(images, nextText);
}
