import { describe, it, expect, vi } from 'vitest';
import type { Operation } from 'rfc6902';
import { applyUpsertPatch } from './jsonPatch';
import { dedupeOps } from './streamJsonPatchEntries';

describe('dedupeOps', () => {
  it('preserves first-seen path order and keeps op: add when a new entry is updated in the same batch', () => {
    const ops: Operation[] = [
      { op: 'add', path: '/entries/1', value: 'tool-1-created' },
      { op: 'add', path: '/entries/2', value: 'tool-2-created' },
      { op: 'replace', path: '/entries/1', value: 'tool-1-completed' },
    ];

    const deduped = dedupeOps(ops);
    expect(deduped).toEqual([
      { op: 'add', path: '/entries/1', value: 'tool-1-completed' },
      { op: 'add', path: '/entries/2', value: 'tool-2-created' },
    ]);

    const state = { entries: ['entry-0'] };
    applyUpsertPatch(state, deduped);
    expect(state.entries).toEqual([
      'entry-0',
      'tool-1-completed',
      'tool-2-created',
    ]);
  });

  it('does not duplicate streaming assistant messages across subsequent batches after interleaved tool updates', () => {
    const state = { entries: ['entry-0'] };

    // Frame 1: two entries added and the first one updated in the same rAF batch
    applyUpsertPatch(
      state,
      dedupeOps([
        { op: 'add', path: '/entries/1', value: 'tool-1-created' },
        { op: 'add', path: '/entries/2', value: 'tool-2-created' },
        { op: 'replace', path: '/entries/1', value: 'tool-1-completed' },
      ])
    );

    // Frame 2: assistant message starts streaming at /entries/3
    applyUpsertPatch(
      state,
      dedupeOps([
        { op: 'add', path: '/entries/3', value: 'Đúng:' },
        { op: 'replace', path: '/entries/3', value: 'Đúng: routing' },
      ])
    );

    // Frame 3: assistant message continues streaming at /entries/3
    applyUpsertPatch(
      state,
      dedupeOps([
        {
          op: 'replace',
          path: '/entries/3',
          value: 'Đúng: routing hiện chỉ áp dụng',
        },
      ])
    );

    // Frame 4: assistant message finishes at /entries/3
    applyUpsertPatch(
      state,
      dedupeOps([
        {
          op: 'replace',
          path: '/entries/3',
          value: 'Đúng: routing hiện chỉ áp dụng Claude Code.',
        },
      ])
    );

    expect(state.entries).toEqual([
      'entry-0',
      'tool-1-completed',
      'tool-2-created',
      'Đúng: routing hiện chỉ áp dụng Claude Code.',
    ]);
  });

  it('does not collapse consecutive remove operations', () => {
    const ops: Operation[] = [
      { op: 'remove', path: '/entries/0' },
      { op: 'remove', path: '/entries/0' },
      { op: 'add', path: '/entries/0', value: 'replayed' },
    ];

    expect(dedupeOps(ops)).toEqual(ops);
  });
});

describe('log stream lifecycle', () => {
  it.each(['unexpected', 'finished', 'cancelled'])(
    'settles a %s close exactly once',
    async (mode) => {
      const { setLocalApiTransport } = await import('./localApiTransport');
      const { streamJsonPatchEntries } = await import(
        './streamJsonPatchEntries'
      );
      const socket = Object.assign(new EventTarget(), { close() {} });
      setLocalApiTransport({
        request: () => Promise.reject(),
        openWebSocket: () => socket as WebSocket,
      });
      let errors = 0;
      let finished = 0;
      try {
        const stream = streamJsonPatchEntries('/test', {
          onFinished: () => finished++,
          onError: () => errors++,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        const finish = () =>
          socket.dispatchEvent(
            new MessageEvent('message', {
              data: JSON.stringify({ finished: true }),
            })
          );
        if (mode === 'cancelled') stream.close();
        if (mode === 'finished') finish();
        socket.dispatchEvent(new Event('close'));
        finish();
        expect(errors).toBe(mode === 'unexpected' ? 1 : 0);
        expect(finished).toBe(mode === 'finished' ? 1 : 0);
      } finally {
        setLocalApiTransport(null);
      }
    }
  );
});

describe('normalized log replay', () => {
  async function replay(answer: string) {
    const { setLocalApiTransport } = await import('./localApiTransport');
    const { streamJsonPatchEntries } = await import('./streamJsonPatchEntries');
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frame = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      frame = undefined;
    });
    const finished = vi.fn();
    const errors = vi.fn();
    const entries = vi.fn();
    const connect = async () => {
      const socket = Object.assign(new EventTarget(), { close() {} });
      setLocalApiTransport({
        request: () => Promise.reject(),
        openWebSocket: () => socket as WebSocket,
      });
      const stream = streamJsonPatchEntries<string>('/test', {
        keyedEntries: true,
        onEntries: entries,
        onFinished: finished,
        onError: errors,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const send = (msg: unknown) =>
        socket.dispatchEvent(
          new MessageEvent('message', { data: JSON.stringify(msg) })
        );
      const update = (value: string, op = 'replace', id = 61) =>
        send({ JsonPatch: [{ op, path: '/entries/' + id, value }] });
      return { socket, stream, send, update };
    };
    try {
      let client = await connect();
      for (let i = 8000; i < answer.length; i += 8000) {
        const text = answer.slice(0, i);
        client.update(text);
        frame?.(0);
        expect(entries).toHaveBeenLastCalledWith([text], [61]);
        if (i % 32000 === 0) {
          const previous = client;
          previous.socket.dispatchEvent(new Event('close'));
          client = await connect();
          previous.update('stale');
          client.update(text, 'add');
          client.update(text, 'add');
          frame?.(0);
          expect(client.stream.getEntries()).toEqual([text]);
        }
      }
      // No animation frame before Finished, as in a background tab.
      client.update('tool', 'add', 4);
      client.update('obsolete', 'add', 32);
      client.update('', 'remove', 32);
      client.update(answer);
      client.send({ finished: true });
      expect(finished).toHaveBeenCalledExactlyOnceWith(
        ['tool', answer],
        [4, 61]
      );
      expect(errors.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(frame).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      setLocalApiTransport(null);
    }
  }

  it('keeps sparse entry IDs across dropped connections and final flush', async () => {
    await replay('HTML 🐝'.repeat(24000));
  });

  const log = process.env.HD_AGY_REPLAY_LOG;
  it.skipIf(!log)(
    'replays a recorded long AGY response across reconnects',
    async () => {
      const { readFileSync } = await import('node:fs');
      const raw = readFileSync(log!, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).Stdout ?? '')
        .join('');
      const events = raw
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      // ACP archives normalized Message deltas without a --print result.
      const messages = events.filter(
        (event) => typeof event.Message?.text === 'string'
      );
      if (messages.length) {
        const content = messages.map((event) => event.Message.text).join('');
        expect(content.length).toBeGreaterThan(128000);
        await replay(content);
        return;
      }
      const answer = events
        .map((e) => e.step_update?.text_delta ?? '')
        .join('');
      expect(answer).toBe(
        events.find((e) => e.result?.response)?.result.response
      );
      await replay(answer);
    }
  );
});
