import { describe, expect, it } from 'vitest';
import { mediaKind, previewText, previewBytes } from './mediaPreview';

describe('media previews', () => {
  it.each<[string, string, string | null]>([
    ['qa-ytcl141-verification.mp4', '', 'video'],
    ['a.WEBM', 'application/octet-stream', 'video'],
    ['a.MOV', 'text/plain', 'video'],
    ['a', 'Video/mp4; codecs=avc1', 'video'],
    ['a.wav', 'application/octet-stream', 'audio'],
    ['a.ogg', '', 'audio'],
    ['a.mp3', 'text/plain', 'audio'],
    ['a.M4A', '', 'audio'],
    ['a.PDF', '', 'pdf'],
    ['a', 'application/pdf; charset=utf-8', 'pdf'],
    ['a.ts', 'video/mp2t', null],
    ['a.pdf.exe', 'application/octet-stream', null],
    ['x.md', 'text/markdown', null],
  ])('classifies %s with %s', (name, mime, expected) => {
    expect(mediaKind(name, mime)).toBe(expected);
  });
  it('bounds streams without content length and rejects binary or invalid UTF-8', async () => {
    await expect(previewBytes(new Response('12345'), 4)).rejects.toThrow();
    await expect(
      previewText(
        new Response('hello', { headers: { 'Content-Type': 'video/mp4' } })
      )
    ).rejects.toThrow();
    await expect(previewText(new Response('a\0b'))).rejects.toThrow();
    await expect(
      previewText(new Response(new Uint8Array([255])))
    ).rejects.toThrow();
    await expect(previewText(new Response('Tiếng Việt'))).resolves.toBe(
      'Tiếng Việt'
    );
  });
});
