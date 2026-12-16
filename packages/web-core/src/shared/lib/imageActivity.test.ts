import { expect, it } from 'vitest';
import type { NormalizedEntry } from 'shared/types';
import { imageActivity, imageDelivery } from './imageActivity';
import { activityUrl } from './imagePath';

function tool(name: string, value: unknown) {
  return {
    type: 'tool_use',
    tool_name: name,
    status: { status: 'success' },
    action_type: {
      action: 'tool',
      tool_name: name,
      arguments: null,
      result: { type: { type: 'json' }, value },
    },
  } as Extract<NormalizedEntry['entry_type'], { type: 'tool_use' }>;
}
it('distinguishes native input, linked fallback and failed delivery', () => {
  const receipt = {
    entry_type: { type: 'system_message' as const },
    timestamp: null,
    content: '',
    metadata: {
      ok: false,
      image_delivery: { transport: 'codex_turn', native: 2, links: 1 },
    },
  };
  expect(imageDelivery(receipt)).toEqual({
    cli: 'Codex',
    ok: false,
    native: 2,
    links: 1,
  });
  receipt.metadata.image_delivery.native = -1;
  expect(imageDelivery(receipt)).toBeNull();
});
it('handles MCP text envelopes and multiple QA cases without opening remote results', () => {
  const path = '/home/.hivedeck/artifacts/issue/ws/shot 1.png';
  const result = {
    content: [{ type: 'text', text: JSON.stringify({ path }) }],
  };
  expect(
    imageActivity(tool('mcp:hivekanban-preview:preview_screenshot', result))
  ).toEqual({ kind: 'screenshot', paths: [path] });
  expect(
    imageActivity(
      tool('mcp__preview__preview_qa', {
        cases: [
          { png: path },
          { png: path },
          { png: 'b.png' },
          { png: 'https://test/a.png' },
        ],
      })
    )?.paths
  ).toEqual([path, 'b.png']);
  expect(imageActivity(tool('generate_image', { path }))?.kind).toBe(
    'generated'
  );
  expect(imageActivity(tool('unknown', result))).toBeNull();
  expect(
    imageActivity({
      ...tool('preview_screenshot', result),
      status: { status: 'failed' },
    })
  ).toBeNull();
});
it('keeps legacy artifacts local and rejects traversal', () => {
  for (const dir of ['issue/ws', 'ws/ws', 'ws'])
    expect(
      activityUrl('ws', undefined, '/root/artifacts/' + dir + '/one two.png')
    ).toBe('/api/artifact-preview/ws/one%20two.png');
  expect(activityUrl('ws', 's', 'a.png')).toBe(
    '/api/workspaces/ws/files?path=a.png&session_id=s'
  );
  for (const path of [
    '../a.png',
    '/x/artifacts/issue/other/a.png',
    'https://example/a.png',
    'data:image/png,abc',
    'a\\..\\b.png',
  ])
    expect(activityUrl('ws', 's', path)).toBeNull();
});

it('distinguishes a failed read from an unavailable chat preview', () => {
  const read = {
    ...tool('view_image', null),
    action_type: { action: 'file_read' as const, path: 'missing.png' },
  };
  expect(imageActivity({ ...read, status: { status: 'failed' } })?.kind).toBe(
    'readFailed'
  );
  expect(imageActivity({ ...read, status: { status: 'created' } })).toBeNull();
});
