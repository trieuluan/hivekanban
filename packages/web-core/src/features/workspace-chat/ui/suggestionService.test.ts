import { afterEach, expect, it, vi } from 'vitest';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import {
  conversation,
  localPrompt,
  SuggestionService,
  type Preferences,
} from './suggestionService';

function history(...texts: string[]) {
  return conversation(
    texts.map(
      (content, index): PatchTypeWithKey => ({
        type: 'NORMALIZED_ENTRY',
        executionProcessId: String(index),
        patchKey: String(index),
        content: {
          entry_type: {
            type: index % 2 === 0 ? 'user_message' : 'assistant_message',
          },
          timestamp: null,
          content,
        },
      })
    )
  );
}
const info = history('check it', 'Tests passed');
const prefs: Preferences = {
  suggestion_provider: 'router',
  suggestion_model: 'fast',
  suggestion_base_url: '',
  suggestion_long: false,
  suggestion_ai_first: false,
};
afterEach(() => vi.unstubAllGlobals());
it('learns a prior follow-up for similar replies within this session', () => {
  const a = history(
    'test it',
    'Tests passed',
    'show coverage',
    'here it is',
    'test again',
    'Tests passed'
  );
  expect(localPrompt(a, false)).toBe('show coverage');
  expect(localPrompt(info, false)).not.toBe('show coverage');
  expect(
    localPrompt(
      history(
        'test it',
        'Tests passed',
        'deploy now',
        'ready',
        'test it',
        'Tests passed'
      ),
      false
    )
  ).not.toContain('deploy');
});
it('ignores ticks, secrets and unfinished turns', () => {
  expect(history('<!-- hivekanban:auto-tick -->', 'tests passed').reply).toBe(
    ''
  );
  expect(history('request', 'response', 'more').reply).toBe('');
  expect(history('password: hello', 'answer').history).toEqual([]);
});
it('uses local matching first and never contacts a model in local mode', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  expect(
    await new SuggestionService(prefs).suggest(
      'check',
      info,
      'captain',
      'demo',
      false,
      signal
    )
  ).toBe(' it');
  expect(
    await new SuggestionService({
      ...prefs,
      suggestion_provider: 'local',
    }).suggest('', info, 'crew', 'demo', true, signal)
  ).toMatch(/kiểm thử/);
  expect(fetch).not.toHaveBeenCalled();
});
it('requests once per turn and falls back on unsafe output', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: 'deploy now' }),
  });
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService(prefs);
  const suggest = () =>
    service.suggest(
      '',
      info,
      'captain',
      'demo',
      false,
      new AbortController().signal
    );
  expect(await suggest()).toBe(localPrompt(info, false));
  await suggest();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
    next: true,
    prefix: '',
    provider: 'router',
    model: 'fast',
  });
});
it('ignores stale results without caching and avoids repeated CLI spawns', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ data: ' logs' }) });
  vi.stubGlobal('fetch', fetch);
  const ac = new AbortController();
  const service = new SuggestionService(prefs);
  const request = service.suggest(
    'review',
    info,
    'crew',
    'test',
    false,
    ac.signal
  );
  ac.abort();
  expect(await request).toBe('');
  const cli = new SuggestionService({ ...prefs, suggestion_provider: 'codex' });
  const signal = new AbortController().signal;
  expect(await cli.suggest('review', info, 'crew', 'test', false, signal)).toBe(
    ' logs'
  );
  await cli.suggest('review again', info, 'crew', 'test', false, signal);
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('backs off after network errors and still completes locally', async () => {
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
    suggestion_ai_first: true,
  });
  const signal = new AbortController().signal;
  expect(
    await service.suggest('check', info, 'crew', 'demo', false, signal)
  ).toBe(' it');
  await service.suggest('another', info, 'crew', 'demo', false, signal);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('extracts excerpts from markdown assistant replies containing backticks, paths, and code blocks', () => {
  const md = history(
    'check bugs',
    '```ts\nconst x = 1;\n```\n- Fixed bug in `crates/server/src/routes/chat.rs` for issue #123 and all tests passed'
  );
  expect(md.reply).toBe(
    'Fixed bug in crates/server/src/routes/chat.rs for issue #123 and all tests passed'
  );
  expect(localPrompt(md, true)).toMatch(/kiểm thử/);
});

it('allows Vietnamese technical phrases like trình duyệt while blocking approval phrases', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: ' và API' }),
  });
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
    suggestion_ai_first: true,
  });
  const signal = new AbortController().signal;
  expect(
    await service.suggest(
      'Kiểm tra lỗi trên trình duyệt',
      info,
      'crew',
      'demo',
      true,
      signal
    )
  ).toBe(' và API');

  const blocked = history(
    'test it',
    'Tests passed',
    'Duyệt PR này luôn',
    'done',
    'test again',
    'Tests passed'
  );
  expect(localPrompt(blocked, true)).not.toContain('Duyệt');
});

it('does not permanently cache empty transient responses once backoff expires', async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: '' }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: ' logs' }),
      });
    vi.stubGlobal('fetch', fetch);
    const service = new SuggestionService(prefs);
    const signal = new AbortController().signal;
    expect(
      await service.suggest('review', info, 'crew', 'demo', false, signal)
    ).toBe('');
    vi.advanceTimersByTime(5000);
    expect(
      await service.suggest('review', info, 'crew', 'demo', false, signal)
    ).toBe(' logs');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
