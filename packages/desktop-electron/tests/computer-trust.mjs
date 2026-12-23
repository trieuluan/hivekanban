// Only run with a disposable, signed-out Linear profile as its sole visible window.
import { buildSync } from 'esbuild';
import { WebSocketServer } from 'ws';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { rmSync, mkdtempSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
const dir = mkdtempSync(resolve('dist', 'trust-'));
const file = resolve(dir, 'host.cjs');
buildSync({
  entryPoints: ['src/computer-use.ts'],
  bundle: true,
  platform: 'node',
  outfile: file,
  external: ['ws'],
});
const { ComputerHost } = createRequire(import.meta.url)(file);
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(server, 'listening');
let host;
const connect = async () => {
  host?.shutdown();
  host = new ComputerHost(
    resolve('dist/computer-test/hive-computer-use'),
    process.pid,
    resolve(dir, 'rules')
  );
  host.start(server.address().port, randomUUID());
  await once(server, 'connection');
  await wait(50);
};
const workspace = randomUUID();
const rpc = (execution, role, action, args = {}) =>
  host.execute({
    execution,
    role,
    id: randomUUID(),
    workspace,
    params: { action, ...args },
  });
const ask = async (execution, role, choice, control = false) => {
  const response = rpc(execution, role, 'request', { app: 'Linear', control });
  const decided = (async () => {
    for (let i = 0; i < 200 && !host.prompts().length; i++) await wait(50);
    const [p] = host.prompts();
    assert.ok(p, 'expected chat approval');
    assert.equal(p.execution, execution);
    assert.equal(p.target.pid, Number(process.argv[2]));
    assert.equal(p.control, control);
    await host.owner({ action: 'decide', id: p.id, choice });
  })();
  return (await Promise.all([response, decided]))[0];
};
try {
  await connect();
  const status = await host.owner({ action: 'status' });
  const target = status.targets.find(
    (t) => t.pid === Number(process.argv[2]) && t.bundle === 'com.linear'
  );
  assert.ok(
    target,
    'Linear not available. Check macOS permissions and window state'
  );
  assert.equal(target.signer, '7VZ2S3V9RV');
  for (const role of ['captain', 'crew']) {
    const run = randomUUID();
    await assert.rejects(ask(run, role, 'deny'), /denied/);
    assert.deepEqual(await rpc(run, role, 'list'), []);
    const onceGrant = await ask(run, role, 'once');
    assert.deepEqual(await rpc(randomUUID(), role, 'list'), []);
    const now = Date.now;
    try {
      Date.now = () => now() + 3600_000;
      assert.equal((await rpc(run, role, 'list'))[0].grant, onceGrant.grant);
    } finally {
      Date.now = now;
    }
    const { session } = await rpc(run, role, 'open', onceGrant);
    assert.equal(host.sessions().length, 1);
    assert.ok(
      (await rpc(run, role, 'screenshot', { session })).jpeg.startsWith('/9j/')
    );
    const snapshot = await rpc(run, role, 'snapshot', { session });
    if (process.env.HIVE_REQUIRE_AX === '1') {
      assert.ok(
        snapshot.elements.length,
        'Expected a populated Linear AX tree'
      );
      console.log('AX elements', snapshot.elements.length);
    }
    if (!snapshot.elements.length) {
      assert.match(snapshot.hint, /screenshot/);
      console.log('AX empty, verified screenshot fallback');
    }
    await assert.rejects(rpc(run, role, 'press', { session }), /not granted/);
    host.finish(run);
    assert.equal(host.sessions().length, 0);
    assert.deepEqual(await rpc(run, role, 'list'), []);
    console.log(
      'PASS',
      role,
      'deny, once, isolation, real screenshot, AX, observe-only, finish'
    );
    const cancelled = rpc(run, role, 'request', { app: 'Linear' });
    const rejection = assert.rejects(cancelled, /cancelled/);
    for (let i = 0; i < 100 && !host.prompts().length; i++) await wait(50);
    const stale = host.prompts()[0].id;
    host.finish(run);
    await rejection;
    await assert.rejects(
      host.owner({ action: 'decide', id: stale, choice: 'always' }),
      /expired/
    );
    const other = randomUUID();
    await ask(other, role, 'always');
    await connect();
    const trusted = await rpc(other, role, 'request', { app: 'com.linear' });
    assert.equal(trusted.control, false);
    await assert.rejects(ask(other, role, 'deny', true), /denied/);
    await assert.rejects(
      ask(randomUUID(), role === 'crew' ? 'captain' : 'crew', 'deny'),
      /denied/
    );
    const active = await rpc(other, role, 'open', trusted);
    host.endSession(active.session, true);
    await connect();
    assert.equal((await host.owner({ action: 'status' })).trusted.length, 0);
    console.log(
      'PASS',
      role,
      'restart, escalation, role isolation, PiP revocation'
    );
  }
} finally {
  host?.shutdown();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
