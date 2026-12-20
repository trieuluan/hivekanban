export const textLimit = 2 * 1024 * 1024;
export const pdfLimit = 32 * 1024 * 1024;

export function mediaKind(name: string, contentType = '') {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  // mime_guess also uses video/mp2t for TypeScript sources.
  if (/\.ts$/i.test(name)) return null;
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf') return 'pdf';
  if (/\.(mp4|m4v|mov|webm|ogv|mkv|avi)$/i.test(name)) return 'video';
  if (/\.(mp3|m4a|wav|flac|ogg|oga|opus|aac)$/i.test(name)) return 'audio';
  if (/\.pdf$/i.test(name)) return 'pdf';
  return null;
}

// Bound the actual stream even if the server omits Content-Length.
export async function previewBytes(response: Response, limit: number) {
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('content-length')) > limit
  ) {
    await response.body?.cancel();
    throw new Error('Không thể xem trước tệp hoặc tệp quá lớn.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw new Error('Tệp quá lớn để xem trước.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const data = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

export async function previewText(response: Response) {
  const mime = response.headers.get('content-type') ?? '';
  if (
    /^(audio\/|video\/(?!mp2t)|image\/(?!svg\+xml)|application\/pdf)/i.test(
      mime
    )
  ) {
    await response.body?.cancel();
    throw new Error('Tệp nhị phân.');
  }
  const data = await previewBytes(response, textLimit);
  if (data.includes(0)) throw new Error('Tệp nhị phân.');
  return new TextDecoder('utf-8', { fatal: true }).decode(data);
}
