// macOS only. Run after building the desktop package, with a disposable user-data-dir.
// Pass HIVE_PIP_FIXTURE_PID only for a dedicated scripts/computer-use/Native.swift window.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
app.setActivationPolicy('accessory');
const dir = path.resolve(__dirname, '../dist');
const bundle = path.join(dir, 'pip-test-' + process.pid + '.cjs');
function load(name) {
  require('esbuild').buildSync({
    entryPoints: [path.resolve(__dirname, '../src/' + name + '.ts')],
    bundle: true,
    platform: 'node',
    external: ['electron'],
    outfile: bundle,
  });
  try {
    delete require.cache[bundle];
    return require(bundle);
  } finally {
    fs.unlinkSync(bundle);
  }
}
const { ComputerPip } = load('computer-pip');
const { ComputerHost } = load('computer-use');
const panel = () => BrowserWindow.getAllWindows()[0];
const js = (source) => panel().webContents.executeJavaScript(source);
async function until(check) {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await wait(75);
  }
  throw Error('Timeout: ' + check);
}
const click = async (selector) => {
  await js('document.querySelector(' + JSON.stringify(selector) + ').click()');
  await wait(150);
};
async function checkPanel() {
  await until(() => panel()?.isVisible());
  assert.equal(panel().isFocused(), false);
  assert.equal(
    await js('document.querySelector("main").offsetHeight===innerHeight'),
    true
  );
}
async function multiple() {
  const one = {
    id: '1',
    role: 'captain',
    name: 'Linear',
    control: true,
    started: Date.now(),
    action: 'press',
    run: 'd9991234',
    busy: true,
  };
  const two = {
    ...one,
    id: '2',
    role: 'crew',
    control: false,
    name: 'Test <img> & long app name',
    action: 'snapshot',
  };
  const captain = 'd9991234-0000-4000-8000-000000000001';
  const crew = 'd9991234-0000-4000-8000-000000000002';
  const host = new ComputerHost('unused');
  const ended = [];
  host.onSessionChange = (run) => ended.push(run);
  for (const [execution, row] of [[captain, one], [crew, two]]) {
    host.grants.set(row.id, {
      id: row.id,
      role: row.role,
      control: row.control,
      target: { name: row.name },
      lease: {
        ...row,
        execution,
        idleUntil: Date.now() + 120000,
        helper: { stop() {} },
      },
    });
  }
  assert.equal(host.sessionFor(one.run), null);
  assert.deepEqual(host.sessionFor(crew), {
    id: two.id,
    name: two.name,
    control: false,
  });
  const streams = [];
  host.preview = (id, signal, frame) => streams.push({ id, signal, frame });
  const pip = new ComputerPip(host);
  try {
    host.onActivity();
    await checkPanel();
    assert.equal(streams.length, 1);
    assert.equal(pip.showFor(crew, one.id), false);
    assert.equal(pip.showFor(captain, one.id), true);
    assert.equal(streams.length, 1);
    await click('nav button:last-child');
    assert.equal(streams[0].signal.aborted, true);
    assert.equal(streams[1].id, '2');
    const jpeg = require('electron')
      .nativeImage.createFromPath(path.join(dir, '../assets/icon.png'))
      .toJPEG(60)
      .toString('base64');
    streams[0].frame(jpeg);
    assert.equal(
      await js('!!document.querySelector("img").getAttribute("src")'),
      false
    );
    assert.equal(
      await js('document.querySelector("#name").textContent'),
      two.name
    );
    streams[1].frame(jpeg);
    await until(() =>
      js(
        'document.querySelector("img").naturalWidth>0 && !document.querySelector("img").hidden'
      )
    );
    streams[1].frame(null);
    await until(() => js('document.querySelector("img").hidden'));
    await click('#toggle');
    assert.equal(streams[1].signal.aborted, true);
    await checkPanel();
    assert.equal(panel().getBounds().height, 52);
    await click('#toggle');
    await click('#hide');
    assert.equal(pip.showFor(crew, 'stale'), false);
    assert.equal(panel(), undefined);
    assert.equal(pip.showFor(crew, two.id), true);
    await checkPanel();
    assert.equal(streams.at(-1).id, two.id);
    await click('#revoke');
    assert.equal(host.sessionFor(crew), null);
    assert.equal(host.grants.has(two.id), false);
    assert.deepEqual(ended, [crew]);
    await checkPanel();
    assert.equal(
      await js('document.querySelector("#role").textContent'),
      'Captain'
    );
    await click('#hide');
    assert.equal(panel(), undefined);
    host.onActivity();
    assert.equal(panel(), undefined);
    pip.show();
    await checkPanel();
    host.grants.get(one.id).lease.idleUntil = Date.now() - 1;
    assert.equal(pip.showFor(captain, one.id), false);
    host.finish(captain);
    assert.equal(pip.showFor(captain, one.id), false);
    assert.deepEqual(ended, [crew, captain]);
    assert.equal(panel(), undefined);
    console.log(
      'PASS switch, stale frame, collapse, revoke, hide, restore, teardown'
    );
  } finally {
    pip.dispose();
  }
}
async function native(pid) {
  const host = new ComputerHost(path.join(dir, 'computer-test','hive-computer-use'));
  const pip = new ComputerPip(host);
  const { WebSocketServer } = require('ws');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await require('node:events').once(server, 'listening');
  try {
    host.start(server.address().port, 'test');
    await require('node:events').once(server, 'connection');
    const target = (await host.owner({ action: 'status' })).targets.find(
      (t) => t.pid === pid && t.name === 'HiveNative'
    );
    assert.ok(target, 'Only use the dedicated HiveNative fixture');
    const {
      grants: [grant],
    } = await host.owner({
      action: 'grant',
      role: 'crew',
      key: target.key,
      control: true,
    });
    const call = (params) =>
      host.execute({
        id: 'test',
        execution: 'test-run',
        workspace: 'test',
        role: 'crew',
        params,
      });
    const { session } = await call({ action: 'open', grant: grant.id });
    const idle = () =>
      host
        .owner({ action: 'status' })
        .then((s) => s.grants[0].session.idleUntil);
    const deadline = await idle();

    await checkPanel();
    const videoReady = () =>
      js(
        'document.querySelector("img").naturalWidth>0 && !document.querySelector("img").hidden'
      );
    await until(videoReady);
    await click('#toggle');
    assert.equal(
      await js('document.querySelector("img").getAttribute("src")'),
      null
    );
    await click('#toggle');
    await until(videoReady);
    assert.equal(await idle(), deadline);
    assert.ok(
      (await call({ action: 'screenshot', session })).jpeg.startsWith('/9j/')
    );
    console.log('PASS MCP screenshot with live PiP');
    const snapshot = async () =>
      (await call({ action: 'snapshot', session })).elements.find(
        (e) => e.label === 'Probe click'
      );
    const before = await snapshot();
    await wait(800);
    await call({ action: 'press', session, element: before.element });
    assert.notEqual((await snapshot()).value, before.value);
    assert.equal(panel().isFocused(), false);
    const second = Number(process.env.HIVE_PIP_SECOND_PID);
    if (second) {
      const other = (await host.owner({ action: 'status' })).targets.find(
        (t) => t.pid === second && t.name === 'HiveCaptain'
      );
      assert.ok(other, 'Second Native.swift fixture must be named HiveCaptain');
      const result = await host.owner({
        action: 'grant',
        role: 'captain',
        key: other.key,
        control: false,
      });
      const captain = (params) =>
        host.execute({
          id: 'second',
          execution: 'capt-run',
          workspace: 'other',
          role: 'captain',
          params,
        });
      await captain({
        action: 'open',
        grant: result.grants.find((g) => g.role === 'captain').id,
      });
      await until(() =>
        js('document.querySelectorAll("nav button").length===2')
      );
      await click('nav button:last-child');
      await until(videoReady);
      assert.equal(
        await js('document.querySelector("#name").textContent'),
        'HiveCaptain'
      );
      await click('nav button:first-child');
      await until(videoReady);
      await call({ action: 'snapshot', session });
      await wait(250);
    }
    if (process.env.HIVE_PIP_SCREENSHOT)
      fs.writeFileSync(
        process.env.HIVE_PIP_SCREENSHOT,
        (await panel().webContents.capturePage()).toJPEG(95)
      );
    await click('#stop');
    if (second) {
      await until(videoReady);
      assert.equal(
        await js('document.querySelector("#role").textContent'),
        'Captain'
      );
      await click('#revoke');
      assert.equal((await host.owner({ action: 'status' })).grants.length, 1);
      console.log(
        'PASS concurrent Captain and Crew windows, old track ended, fallback and revoke'
      );
    }
    assert.equal(panel(), undefined);
    assert.equal((await call({ action: 'list' })).length, 1);
    await assert.rejects(call({ action: 'snapshot', session }), /session/);
    await call({ action: 'open', grant: grant.id });
    await checkPanel();
    host.stopAll();
    assert.equal(panel(), undefined);
    console.log(
      'PASS AppKit frames, idle deadline, AX action, close and stop all'
    );
  } finally {
    pip.dispose();
    host.shutdown();
    server.close();
  }
}
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(async () => {
    await multiple();
    if (process.env.HIVE_PIP_FIXTURE_PID)
      await native(Number(process.env.HIVE_PIP_FIXTURE_PID));
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
