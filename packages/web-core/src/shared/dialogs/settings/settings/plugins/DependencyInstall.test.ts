import { afterEach, describe, expect, it, vi } from 'vitest';
import { pluginsApi } from './pluginsApi';
import type { PluginDependency } from 'shared/types';

vi.mock('@/shared/lib/api', () => ({
  handleApiResponse: async (res: Response) => (await res.json()).data,
}));

const dep: PluginDependency = {
  kind: 'system',
  name: 'ffprobe',
  version: null,
  optional: false,
  provider: null,
  aliases: [],
};
afterEach(() => vi.unstubAllGlobals());

describe('system dependency transport', () => {
  it('requests a plan separately and echoes exactly the reviewed commands', async () => {
    const commands = ['brew install ffmpeg'];
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ data: { commands, manual: [], platform: 'macos' } })
      )
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              for (const part of ['$ brew install ffmpeg\n', 'OK\nDO', 'NE\n'])
                controller.enqueue(new TextEncoder().encode(part));
              controller.close();
            },
          })
        )
      );
    vi.stubGlobal('fetch', fetch);
    const plan = await pluginsApi.plan([dep]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('/api/plugins/dependencies/plan');
    const signal = new AbortController().signal;
    const update = vi.fn();
    await pluginsApi.installSystem([dep], plan.commands, signal, update);
    expect(fetch.mock.calls[1][1].signal).toBe(signal);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      dependencies: [dep],
      confirm: commands,
    });
    expect(update).toHaveBeenCalledTimes(3);
  });
  it.each(['ERROR exit status: 1', 'OK\nRECHECK', '', 'OK\n'])(
    'never reports success on incomplete output %s',
    async (log) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(log))
      );
      await expect(
        pluginsApi.installSystem(
          [dep],
          ['brew install ffmpeg'],
          new AbortController().signal,
          vi.fn()
        )
      ).rejects.toThrow();
    }
  );
  it('preserves default scopes for legacy clients and sends explicit selections', async () => {
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('/api/plugins/install');
      expect(init.method).toBe('POST');
      return Response.json({ data: {} });
    });
    vi.stubGlobal('fetch', fetch);
    await pluginsApi.install({ source: '/old' });
    await pluginsApi.install({ source: '/tts', roles: ['captain', 'crew'] });
    expect(
      fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).roles)
    ).toEqual([null, ['captain', 'crew']]);
  });
});
