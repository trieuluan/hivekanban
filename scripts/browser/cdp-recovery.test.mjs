import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Page, launch } from './cdp.mjs';
import { activeTimeout } from './cdp-transport.mjs';

function fakeChrome(t, intercept) {
  const sessions = [];
  const original = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  globalThis.WebSocket = class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    calls = [];
    constructor(url) {
      super();
      this.url = url;
      sessions.push(this);
      queueMicrotask(() => {
        if (this.readyState === 0) {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
        }
      });
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
    send(raw) {
      const msg = JSON.parse(raw);
      this.calls.push(msg);
      if (intercept?.(this, msg, sessions)) return;
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent('message', {
            data: JSON.stringify({ id: msg.id, result: { ok: true } }),
          })
        )
      );
    }
  };
  return sessions;
}
const url = 'ws://127.0.0.1:12345/devtools/page/only-this-tab';
test('closed between requests: share one reconnect and restore settings before sending', async (t) => {
  const sessions = fakeChrome(t);
  const page = await Page.connect(url);
  t.after(() => page.close());
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390 });
  await page.send('Fetch.enable', { patterns: [] });
  sessions[0].close();
  await Promise.all([
    page.send('Page.getLayoutMetrics'),
    page.send('Page.captureScreenshot'),
  ]);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1].url, url);
  assert.deepEqual(
    sessions[1].calls.map((m) => m.method),
    [
      'Page.enable',
      'Runtime.enable',
      'Emulation.setDeviceMetricsOverride',
      'Fetch.enable',
      'Page.getLayoutMetrics',
      'Page.captureScreenshot',
    ]
  );
  assert.equal(sessions[1].calls[2].params.width, 390);
});
test('lost response never replays arbitrary evaluate, even if the next call reconnects', async (t) => {
  const sessions = fakeChrome(t, (socket, msg) => {
    if (msg.method === 'Runtime.evaluate') {
      socket.close();
      return true;
    }
  });
  const page = await Page.connect(url);
  t.after(() => page.close());
  await assert.rejects(page.evaluate('submitOrder()'), /outcome unknown/);
  await page.send('Page.getLayoutMetrics');
  assert.equal(
    sessions
      .flatMap((s) => s.calls)
      .filter((c) => c.method === 'Runtime.evaluate').length,
    1
  );
});
test(
  'silent socket times out and retries a read at most once',
  { timeout: 3000 },
  async (t) => {
    const sessions = fakeChrome(
      t,
      (_, msg) => msg.method === 'Page.captureScreenshot'
    );
    const page = await Page.connect(url, { commandTimeoutMs: 35 });
    t.after(() => page.close());
    await assert.rejects(
      page.send('Page.captureScreenshot'),
      /stopped responding/
    );
    assert.equal(sessions.length, 2);
    assert.equal(sessions[1].readyState, 3);
  }
);
test('intentional close rejects in-flight work without reconnecting', async (t) => {
  const sessions = fakeChrome(
    t,
    (_, msg) => msg.method === 'Page.captureScreenshot'
  );
  const page = await Page.connect(url);
  const call = page.send('Page.captureScreenshot');
  await delay(5);
  page.close();
  await assert.rejects(call, /closed/);
  await assert.rejects(page.send('Page.getLayoutMetrics'), /closed/);
  assert.equal(sessions.length, 1);
});
test('an overnight scheduling gap is excluded from a command deadline', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let fired = false;
  const cancel = activeTimeout(2000, () => {
    fired = true;
  });
  now += 8 * 3600000;
  t.mock.timers.tick(1000);
  assert.equal(fired, false);
  now += 1000;
  t.mock.timers.tick(1000);
  assert.equal(fired, false);
  now += 1000;
  t.mock.timers.tick(1000);
  assert.equal(fired, true);
  cancel();
});

test(
  'Chrome resumes the same tab after overnight disconnect, another browser is unaffected',
  {
    skip: !process.env.HIVE_TEST_CHROME,
    timeout: 60000,
  },
  async (t) => {
    const Native = globalThis.WebSocket;
    const sockets = [];
    let interrupt = false;
    globalThis.WebSocket = class extends Native {
      send(data) {
        if (interrupt && JSON.parse(data).method === 'Page.captureScreenshot') {
          interrupt = false;
          this.close();
          return;
        }
        super.send(data);
      }
      constructor(...args) {
        super(...args);
        sockets.push(this);
      }
    };
    t.after(() => {
      globalThis.WebSocket = Native;
    });
    const a = await launch();
    t.after(a.close);
    const b = await launch();
    t.after(b.close);
    await a.page.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      mobile: false,
      deviceScaleFactor: 1,
    });
    await a.page.evaluate('window.token = 42');
    await b.page.evaluate('window.token = 76');
    const original = sockets[0];
    const realNow = Date.now;
    t.mock.method(Date, 'now', () => realNow() + 8 * 3600000);
    original.close();
    assert.deepEqual(
      await a.page.evaluate('[window.token,innerWidth]'),
      [42, 390]
    );
    assert.equal(sockets[2].url, original.url);
    assert.equal(await b.page.evaluate('window.token'), 76);
    assert.equal(sockets.length, 3);
    interrupt = true;
    const [shot, token] = await Promise.all([
      a.page.send('Page.captureScreenshot'),
      b.page.evaluate('window.token'),
    ]);
    assert.ok(shot.data.length > 100);
    assert.equal(token, 76);
    assert.equal(sockets.length, 4);
    assert.equal(sockets[3].url, original.url);
    assert.deepEqual(
      await a.page.evaluate('[window.token,innerWidth]'),
      [42, 390]
    );
  }
);

test('a suspended predicate can be polled again after wake', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const page = new Page();
  let count = 0;
  page.evaluate = async () => {
    if (++count === 1) {
      now += 8 * 3600000;
      throw new Error('disconnected');
    }
    return true;
  };
  assert.equal(
    await page.waitFor('ready', { timeoutMs: 100, intervalMs: 1 }),
    true
  );
});

test('stale open socket is probed before a mutation', async (t) => {
  const sessions = fakeChrome(
    t,
    (socket, msg, all) =>
      socket === all[0] &&
      msg.method === 'Page.getFrameTree' &&
      socket.calls.length > 3
  );
  const page = await Page.connect(url, { commandTimeoutMs: 50 });
  t.after(() => page.close());
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 8 * 3600000);
  await page.send('Page.navigate', { url: 'about:blank' });
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].calls.at(-1).method, 'Page.getFrameTree');
  assert.equal(sessions[1].calls.at(-1).method, 'Page.navigate');
  assert.equal(
    sessions.flatMap((s) => s.calls).filter((c) => c.method === 'Page.navigate')
      .length,
    1
  );
});
