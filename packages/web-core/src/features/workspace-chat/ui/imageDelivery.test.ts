import { describe, expect, it } from 'vitest';
import { BaseCodingAgent as Agent } from 'shared/types';
import { imageDelivery } from './imageDelivery';

const image = (alt: string) => ({ src: '.vibe-attachments/' + alt, alt });
const png = image('a.png');

describe('image delivery preflight', () => {
  it.each([Agent.CODEX, Agent.CLAUDE_CODE])(
    'counts distinct images for %s',
    (agent) => {
      const images = Array.from({ length: 9 }, (_, i) => image(i + '.png'));
      expect(imageDelivery(agent, '', [images[0], ...images])).toEqual({
        mode: 'native',
        count: 9,
        warnings: ['8.png'],
      });
      expect(imageDelivery(agent, ' /compact', [png]).mode).toBe('links');
    }
  );
  it('distinguishes tool reads, plain links and no selection', () => {
    expect(imageDelivery(Agent.ANTIGRAVITY, '', [png]).mode).toBe('tool');
    expect(imageDelivery(Agent.CLAUDE_CODE_HEADED, '', [png]).mode).toBe(
      'links'
    );
    expect(imageDelivery(null, '', [png]).mode).toBe('unknown');
  });
  it('flags unsupported types and oversized originals, independent of encoded limits', () => {
    const file = {
      path: png.src,
      proxy_url: '/api/attachments/a/file',
      file_name: png.alt,
      format: 'png',
      mime_type: 'image/png',
      size_bytes: 20 * 1024 * 1024,
    };
    const check = (size_bytes: number) =>
      imageDelivery(
        Agent.CODEX,
        '',
        [png, image('b.svg')],
        [{ ...file, size_bytes }]
      );
    expect(check(file.size_bytes)).toMatchObject({ warnings: ['b.svg'] });
    expect(check(file.size_bytes + 1)).toMatchObject({
      warnings: ['a.png', 'b.svg'],
    });
  });
});
