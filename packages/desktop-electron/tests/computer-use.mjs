// Run only with the explicit PIDs of scripts/computer-use fixtures.
import { buildSync } from 'esbuild';
import { WebSocketServer } from 'ws';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { unlinkSync } from 'node:fs';
const file = resolve('dist', randomUUID() + '.cjs');
buildSync({
  entryPoints: ['src/computer-use.ts'],
  bundle: true,
  platform: 'node',
  outfile: file,
  external: ['ws'],
});
const { ComputerHost } = createRequire(import.meta.url)(file);
unlinkSync(file);
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(server, 'listening');
const host = new ComputerHost(resolve('dist/computer-test/hive-computer-use'));
try {
  const secret = randomUUID();
  host.start(server.address().port, secret);
  const [socket, request] = await once(server, 'connection');
  assert.equal(request.headers['x-hivekanban-electron-secret'], secret);
  const waiting = new Map();
  socket.on('message', (raw) => {
    const reply = JSON.parse(raw.toString());
    if (reply.roles) return;
    const settle = waiting.get(reply.id);
    waiting.delete(reply.id);
    settle(reply);
  });
  const workspace = randomUUID(),
    execution = randomUUID();
  const rpc = (action, args = {}, role = 'crew', run = execution) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      waiting.set(id, (r) =>
        r.error ? reject(Error(r.error)) : resolve(r.result)
      );
      socket.send(
        JSON.stringify({
          id,
          role,
          workspace,
          execution: run,
          params: { action, ...args },
        })
      );
    });
  const status = await host.owner({ action: 'status' });
  assert.deepEqual(await rpc('list'), []);
  assert.ok(process.argv.length > 2);
  for (const spec of process.argv.slice(2)) {
    const [name, pid] = spec.split('=');
    assert.ok(
      ['HiveNative', 'hive-ax-tauri', 'Electron', 'TextEdit'].includes(name)
    );
    const target = status.targets.find(
      (t) => t.pid === Number(pid) && t.name === name
    );
    assert.ok(target, 'Expected fixture ' + name);
    const { key } = target;
    await host.owner({ action: 'grant', key, role: 'crew', control: true });
    assert.deepEqual(await rpc('list', {}, 'captain'), []);
    await host.owner({ action: 'grant', key, role: 'captain', control: false });
    const [{ grant }] = await rpc('list');
    const [{ grant: read }] = await rpc('list', {}, 'captain');
    await assert.rejects(rpc('open', { grant: read }), /grant/);
    const { session } = await rpc('open', { grant });
    await assert.rejects(
      rpc('open', { grant: read }, 'captain', randomUUID()),
      /busy/
    );
    await assert.rejects(
      rpc('snapshot', { session }, 'crew', randomUUID()),
      /session/
    );
    const snapshot = async () => (await rpc('snapshot', { session })).elements;
    const shot = async () => (await rpc('screenshot', { session })).jpeg;
    const initial = await shot();
    assert.ok(initial.startsWith('/9j/'));
    if (name !== 'TextEdit') {
      const box = (rows) =>
        rows.find((r) => r.role === 'AXCheckBox' && r.label === 'Probe click');
      const before = box(await snapshot());
      assert.ok(before);
      await rpc('press', { session, element: before.element });
      assert.notEqual(box(await snapshot()).value, before.value);
      const field = (rows) => rows.find((r) => r.role === 'AXTextField');
      assert.equal(field(await snapshot()).value, '');
      for (const text of ['hive-probe@example.invalid', '']) {
        const { element } = field(await snapshot());
        assert.equal(
          (await rpc('set_text', { session, element, text })).verified,
          true
        );
        assert.equal(field(await snapshot()).value, text);
      }
    }
    const rows = await snapshot();
    const native = ['TextEdit', 'HiveNative'].includes(name);
    const low = rows.find((r) => r.value === 'Probe row 40');
    const top = rows.find((r) => r.role === 'AXTextField');
    const node = native
      ? rows.find(
          (r) =>
            r.role === 'AXScrollBar' &&
            r.actions?.includes('scroll') &&
            r.vertical
        )
      : low.y - top.y < 135
        ? rows.find((r) => r.value === 'Probe row 0')
        : low;
    assert.ok(node, 'Expected scroll target');
    const before = await shot();
    await rpc('scroll', {
      session,
      element: node.element,
      direction: native ? (node.value > 0.4 ? 'up' : 'down') : 'visible',
    });
    assert.ok(before !== (await shot()), 'Scroll must change window capture');
    await assert.rejects(
      rpc('scroll', { session, element: node.element, direction: 'down' }),
      /fresh/
    );
    const observed = await rpc('open', { grant: read }, 'captain');
    await rpc('snapshot', { session: observed.session }, 'captain');
    await assert.rejects(
      rpc('press', { session: observed.session }, 'captain'),
      /granted/
    );
    await host.owner({ action: 'revoke', id: read });
    await assert.rejects(
      rpc('snapshot', { session: observed.session }, 'captain'),
      /session/
    );
    const next = await rpc('open', { grant });
    socket.send(JSON.stringify({ ended: execution }));
    await assert.rejects(rpc('snapshot', { session: next.session }), /session/);
    const final = await rpc('open', { grant });
    assert.ok((await rpc('close', { session: final.session })).closed);
    const idle = await rpc('open', { grant });
    const now = Date.now;
    try {
      Date.now = () => now() + 121000;
      await assert.rejects(
        rpc('snapshot', { session: idle.session }),
        /session/
      );
      assert.equal((await rpc('list')).length, 1);
      Date.now = () => now() + 1801000;
      assert.equal((await rpc('list')).length, 1);
      await host.owner({ action: 'revoke', id: grant });
      assert.deepEqual(await rpc('list'), []);
    } finally {
      Date.now = now;
    }
    await host.owner({ action: 'grant', key, role: 'crew', control: false });
    await host.owner({ action: 'stop' });
    assert.deepEqual(await rpc('list'), []);
    console.log('PASS', name);
  }
} finally {
  host.shutdown();
  server.close();
}
