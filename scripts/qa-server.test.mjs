import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { budget } from './qa-server.mjs';

const launcher = fileURLToPath(new URL('./qa-server.mjs', import.meta.url));
const supervisor = process.env.HIVEKANBAN_TEST_SUPERVISOR;
const options = {
  skip: !supervisor && 'Set HIVEKANBAN_TEST_SUPERVISOR to the built server',
  timeout: 20000,
};

test('a scheduling gap or a frozen monotonic clock gives startup time to recover', () => {
  for (const slept of [0, 600000]) {
    let time = 0,
      wall = 0;
    const remaining = budget(1000, () => [time, wall]);
    time = wall = 900;
    assert.equal(remaining(), 100);
    time += slept;
    wall += 600000;
    assert.equal(remaining(), 120000);
    for (let i = 0; i < 120; i++) {
      time += 1000;
      wall += 1000;
      remaining();
    }
    assert.equal(remaining(), 0);
  }
});

async function lease(t) {
  const dir = await mkdtemp('/tmp/hd-ready-');
  const socket = join(dir, 'lease');
  const clients = new Set();
  const listener = createServer((client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
  });
  listener.listen(socket);
  await once(listener, 'listening');
  const stop = () => {
    listener.close();
    for (const c of clients) c.destroy();
  };
  t.after(async () => {
    if (listener.listening) stop();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    stop,
    env: {
      ...process.env,
      HIVEKANBAN_RUN_SUPERVISOR: supervisor,
      HIVEKANBAN_RUN_SOCKET: socket,
      HIVEKANBAN_TEMP_DIR: dir,
      HIVEKANBAN_QA_TIMEOUT_MS: '5000',
    },
  };
}

async function url() {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return 'http://127.0.0.1:' + port + '/ready';
}

function launch(owner, urls, script, timeout) {
  const child = spawn(
    process.execPath,
    [launcher, ...urls, '--', process.execPath, '-e', script],
    {
      env: {
        ...owner.env,
        ...(timeout ? { HIVEKANBAN_QA_TIMEOUT_MS: String(timeout) } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let output = '';
  for (const pipe of [child.stdout, child.stderr])
    pipe.on('data', (c) => (output += c));
  const finished = once(child, 'close').then(([code]) => ({ code, output }));
  return { child, finished };
}

function server(addr, body = 'res.end("ready")', wait = 0) {
  return `setTimeout(()=>require('http').createServer((req,res)=>{${body}}).listen(${new URL(addr).port},'127.0.0.1'),${wait});`;
}

async function alive(addr) {
  try {
    const res = await fetch(addr, { signal: AbortSignal.timeout(300) });
    return (await res.text()) === 'ready';
  } catch {
    return false;
  }
}
async function waitFor(addr, expected) {
  for (let i = 0; i < 60; i++) {
    if ((await alive(addr)) === expected) return;
    await delay(80);
  }
  assert.fail('Endpoint did not reach expected state ' + expected);
}

test(
  'two executions return on readiness and release only their own servers',
  options,
  async (t) => {
    const a = await lease(t),
      b = await lease(t);
    const front = await url(),
      back = await url(),
      other = await url();
    const results = await Promise.all([
      launch(a, [front, back], server(front) + server(back, undefined, 700))
        .finished,
      launch(b, [other], server(other)).finished,
    ]);
    for (const result of results) {
      assert.equal(result.code, 0, result.output);
      assert.match(result.output, /QA ready/);
    }
    for (const addr of [front, back, other]) assert.ok(await alive(addr));
    const collision = await launch(a, [other], 'process.exit(42)').finished;
    assert.notEqual(collision.code, 0);
    assert.match(collision.output, /already in use/);
    a.stop();
    await waitFor(front, false);
    await waitFor(back, false);
    assert.ok(await alive(other));
    b.stop();
    await waitFor(other, false);
  }
);

test(
  'fail early on process exit and reject external targets',
  options,
  async (t) => {
    const a = await lease(t);
    const failure = await launch(a, [await url()], 'process.exit(42)').finished;
    assert.notEqual(failure.code, 0);
    assert.match(failure.output, /exited before readiness.*42/);
    const invalid = await launch(
      a,
      ['http://example.invalid:9000/'],
      'process.exit(42)'
    ).finished;
    assert.match(invalid.output, /local HTTP/);
  }
);

test(
  '503, redirects and stalled responses cannot keep QA waiting forever',
  options,
  async (t) => {
    const a = await lease(t),
      ok = await url(),
      bad = await url(),
      redirect = await url(),
      stuck = await url();
    const task = launch(
      a,
      [ok, bad, redirect, stuck],
      server(ok) +
        server(bad, 'res.writeHead(503).end()') +
        server(redirect, 'res.writeHead(302,{location:"' + ok + '"}).end()') +
        server(stuck, 'res.write("not complete")'),
      1300
    );
    await waitFor(ok, true);
    const res = await task.finished;
    assert.notEqual(res.code, 0);
    assert.match(res.output, /timed out/);
    await waitFor(ok, false);
  }
);

test(
  'cancellation during startup tears down the supervised service',
  options,
  async (t) => {
    const a = await lease(t),
      ok = await url(),
      pending = await url();
    const task = launch(a, [ok, pending], server(ok));
    await waitFor(ok, true);
    task.child.kill('SIGTERM');
    const result = await task.finished;
    assert.match(result.output, /cancelled/);
    await waitFor(ok, false);
  }
);

test('no command runs without a lease or with unsafe endpoints', async () => {
  const missing = await launch(
    { env: {} },
    ['http://localhost:8456/'],
    'process.exit(42)'
  ).finished;
  assert.match(missing.output, /supervised crew/);
  for (const url of [
    'http://host.invalid:8456/',
    'https://localhost:8456/',
    'http://localhost:8456/?secret=abc',
  ]) {
    const res = await launch({ env: {} }, [url], 'process.exit(42)').finished;
    assert.notEqual(res.code, 0);
    assert.match(res.output, /local HTTP/);
    assert.doesNotMatch(res.output, /secret/);
  }
});

test(
  'an owner disappearing during startup releases even a stubborn server',
  options,
  async (t) => {
    const a = await lease(t);
    const ok = await url(),
      pending = await url();
    const task = launch(
      a,
      [ok, pending],
      'process.on("SIGTERM",()=>{});' + server(ok)
    );
    await waitFor(ok, true);
    a.stop();
    const res = await task.finished;
    assert.notEqual(res.code, 0);
    assert.match(res.output, /exited before readiness/);
    await waitFor(ok, false);
  }
);
