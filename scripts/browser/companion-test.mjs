// Run from repo root with the server lib test binary as argv[2].
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
if (!process.argv[2]) throw Error('Supply server test executable');
const dir = fs.mkdtempSync(process.cwd() + '/target/companion-');
const profile = dir + '/profile';
const other = createServer((req, res) => res.end('unapproved origin'));
const site = createServer((req, res) => {
  if (req.url === '/redirect') {
    res.writeHead(302, {
      Location: 'http://127.0.0.1:' + other.address().port + '/elsewhere',
    });
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/personal')
    res.setHeader('Set-Cookie', 'demo=yes; HttpOnly; SameSite=Strict');
  res.end(
    '<title>Fixture</title><body>' +
      (req.headers.cookie === 'demo=yes' ? 'signed in' : 'visitor') +
      req.url +
      '<input placeholder="Search"><input type=password><button onclick="this.textContent=document.querySelector(\'input\').value">Go</button><button onclick="this.textContent=123">Delete item</button></body>'
  );
});
async function wait(fn, desc) {
  for (let i = 0; i < 160; i++) {
    const value = await fn();
    if (value) return value;
    await delay(60);
  }
  throw Error('Timeout ' + desc);
}
let p, fixture, host;
try {
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  const base = 'http://127.0.0.1:' + site.address().port;
  execFileSync('node_modules/.bin/esbuild', [
    'packages/desktop-electron/src/computer-use.ts',
    '--bundle',
    '--platform=node',
    '--outfile=' + dir + '/host.cjs',
  ]);
  const { ComputerHost } = createRequire(import.meta.url)(dir + '/host.cjs');
  // Keep the fixture away from the owner's OS keychain.
  const vault = {
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  };
  const filePath = dir + '/pairing';
  const path = dir + '/extension';
  fs.cpSync('chrome-extension', path, { recursive: true });
  for (let pass = 0; pass < 2; pass++) {
    host = new ComputerHost('/unused');
    await host.chrome.restore(filePath, vault);
    fixture = spawn(
      process.argv[2],
      [
        '--exact',
        'routes::computer_use::tests::companion_fixture',
        '--ignored',
        '--nocapture',
      ],
      { env: { ...process.env, HIVE_COMPANION_TEST: dir }, stdio: 'inherit' }
    );
    const file = (name) =>
      wait(() => {
        const path = dir + '/' + name + '.json';
        if (fs.existsSync(path))
          return JSON.parse(fs.readFileSync(path, 'utf8'));
      }, name);
    const { port, secret } = await file('host');
    host.start(port, secret);
    const agents = await file('agents');
    const code = pass === 0 ? await host.chrome.pair() : null;
    p = spawn(
      process.env.CHROME_PATH ||
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      [
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--user-data-dir=' + profile,
        '--remote-debugging-pipe',
        '--enable-unsafe-extension-debugging',
        base + '/personal',
      ],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
    );
    let id = 0,
      buf = '';
    const waits = new Map();
    p.stdio[4].setEncoding('utf8').on('data', (c) => {
      buf += c;
      while (buf.includes('\0')) {
        const j = buf.indexOf('\0'),
          msg = JSON.parse(buf.slice(0, j));
        buf = buf.slice(j + 1);
        waits.get(msg.id)?.(msg);
        waits.delete(msg.id);
      }
    });
    function call(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const n = ++id;
        const timer = setTimeout(() => reject(Error('CDP ' + method)), 5000);
        waits.set(n, (m) => {
          clearTimeout(timer);
          if (m.error) reject(Error(m.error.message));
          else resolve(m.result);
        });
        p.stdio[3].write(
          JSON.stringify({ id: n, method, params, sessionId }) + '\0'
        );
      });
    }
    console.log((await call('Browser.getVersion')).product);
    const ext = await call('Extensions.loadUnpacked', { path });
    assert.equal(ext.id, 'aibbbikelcfjhkmkdekgiflpibkkmehg');
    const { targetId } = await call('Target.createTarget', {
      url: 'chrome-extension://' + ext.id + '/popup.html',
      background: true,
    });
    const { sessionId } = await call('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    async function ui(expression) {
      const r = await call(
        'Runtime.evaluate',
        {
          expression,
          userGesture: true,
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId
      );
      if (r.exceptionDetails)
        throw Error(r.exceptionDetails.exception?.description || 'popup error');
      return r.result.value;
    }
    await wait(
      () =>
        ui(
          'document.readyState==="complete" && !!document.querySelector("#code")'
        ),
      'popup'
    );
    const owner = (m) =>
      ui('chrome.runtime.sendMessage(' + JSON.stringify(m) + ')');
    const status = () => owner({ action: 'status' });
    const active = () =>
      ui('chrome.tabs.query({active:true}).then(t=>t[0].id)');
    const personal = await active();
    if (code)
      await ui(
        'document.querySelector("#code").value=' +
          JSON.stringify(code) +
          ';document.querySelector("#pair").requestSubmit()'
      );
    await wait(async () => (await status()).online, 'pair');
    assert(fs.existsSync(filePath));
    if (code) {
      assert.notEqual(code, vault.decryptString(fs.readFileSync(filePath)));
      console.log('paired once, restarting Chrome, desktop host and MCP');
      const closed = once(p, 'exit');
      await call('Browser.close');
      await closed;
      p = null;
      host.shutdown();
      const finished = once(fixture, 'exit');
      fs.writeFileSync(dir + '/done', '');
      await finished;
      fixture = null;
      for (const f of ['done', 'host.json', 'agents.json'])
        fs.unlinkSync(dir + '/' + f);
      continue;
    }
    console.log('automatic reconnect without a new code passed');
    async function rpc(agent, args) {
      const res = await fetch('http://127.0.0.1:' + port + '/mcp/computer', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + agent.token,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++id,
          method: 'tools/call',
          params: { name: 'chrome_tabs', arguments: args },
        }),
        signal: AbortSignal.timeout(15000),
      });
      const { result, error } = await res.json();
      if (error || !result || result.isError)
        throw Error(error?.message || result?.content[0].text || 'MCP error');
      return JSON.parse(result.content[0].text);
    }
    assert.equal(
      await ui('chrome.permissions.contains({origins:["http://127.0.0.1/*"]})'),
      true
    );
    const opens = Promise.all(
      agents.map((a, i) =>
        rpc(a, { op: 'open', control: i !== 2, url: base + '/page' + i })
      )
    );
    const tabs = await opens;
    assert.equal(await active(), personal);
    assert.equal((await ui('chrome.tabGroups.query({})')).length, 3);
    console.log('three parallel groups, personal tab active');
    await Promise.all(
      agents.map(async (a, i) => {
        const tab = tabs[i].tab;
        const read = () => rpc(a, { op: 'read', tab });
        const page = await wait(() => read().catch(() => null), 'read');
        assert(page.text.includes('signed in/page' + i));
        assert.equal(page.elements.length, 3);
        assert.equal((await rpc(a, { op: 'list' })).length, 1);
        await assert.rejects(
          rpc(a, { op: 'read', tab: tabs[(i + 1) % 3].tab }),
          /not owned/i
        );
        const fill = () =>
          rpc(a, {
            op: 'fill',
            tab,
            element: page.elements[0].element,
            text: 'agent' + i,
          });
        if (i === 2) return assert.rejects(fill(), /permission/i);
        await fill();
        await assert.rejects(fill(), /stale/i);
        await rpc(a, {
          op: 'click',
          tab,
          element: (await read()).elements[1].element,
        });
        assert((await read()).text.includes('agent' + i));
      })
    );
    console.log(
      'shared login, scoped handles, read-only, fill/click and stale refs passed'
    );
    assert.equal((await status()).requests.length, 0);
    const a = agents[0],
      tab = tabs[0].tab;
    async function sensitive() {
      const view = await rpc(a, { op: 'read', tab });
      return rpc(a, { op: 'click', tab, element: view.elements[2].element });
    }
    const denied = assert.rejects(sensitive(), /cancelled/i);
    await wait(
      () =>
        ui(
          'document.querySelector("#pending button")?.textContent==="Từ chối"'
        ),
      'deny click'
    );
    await rpc(agents[1], { op: 'read', tab: tabs[1].tab });
    await ui('document.querySelector("#pending button").click()');
    await denied;
    assert((await rpc(a, { op: 'read', tab })).text.includes('Delete item'));
    await wait(
      () => ui('!document.querySelector("#pending button")'),
      'clear denial'
    );
    const accepted = sensitive();
    await wait(
      () => ui('!!document.querySelector("#pending .primary")'),
      'accept click'
    );
    await ui('document.querySelector("#pending .primary").click()');
    await accepted;
    assert((await rpc(a, { op: 'read', tab })).text.includes('123'));
    console.log('sensitive click denial and single approval passed');
    host.chrome.peer.terminate();
    await wait(async () => !(await status()).online, 'disconnected');
    await wait(async () => (await status()).online, 'reconnected');
    await rpc(agents[1], { op: 'read', tab: tabs[1].tab });
    console.log('denial and websocket recovery passed');
    await assert.rejects(
      rpc(agents[0], { op: 'open', url: 'chrome://settings/' }),
      /Only HTTP/
    );
    const extra = await rpc(agents[0], { op: 'open', url: base + '/redirect' });
    const redirected = (await status()).tabs.find(
      (t) => t.handle === extra.tab
    );
    await wait(
      async () =>
        await ui(
          'chrome.tabs.get(' +
            redirected.id +
            ').then(t=>t.status==="complete"&&t.url?.endsWith("/elsewhere"))'
        ),
      'redirect'
    );
    await assert.rejects(
      rpc(agents[0], { op: 'read', tab: extra.tab }),
      /Unexpected site/
    );
    console.log('private Chrome URLs and redirected origin blocked');
    assert.equal((await ui('chrome.tabGroups.query({})')).length, 3);
    await rpc(agents[0], { op: 'close', tab: extra.tab });
    const row = (await status()).tabs.find((t) => t.handle === tabs[0].tab);
    await ui('chrome.tabs.update(' + row.id + ',{active:true})');
    await wait(
      async () => (await status()).tabs.some((t) => t.paused),
      'pause'
    );
    await ui('chrome.tabs.update(' + personal + ',{active:true})');
    await assert.rejects(
      rpc(agents[0], { op: 'read', tab: row.handle }),
      /takeover/i
    );
    await owner({ action: 'resume', handle: row.handle });
    await rpc(agents[0], { op: 'read', tab: row.handle });
    await owner({ action: 'keep', handle: tabs[1].tab });
    await assert.rejects(
      rpc(agents[1], { op: 'close', tab: tabs[1].tab }),
      /keep/i
    );
    await owner({ action: 'release', handle: tabs[2].tab });
    await assert.rejects(
      rpc(agents[2], { op: 'read', tab: tabs[2].tab }),
      /not owned/i
    );
    const next = await rpc(agents[2], {
      op: 'open',
      url: 'http://localhost:' + site.address().port + '/again',
    });
    await wait(
      () =>
        rpc(agents[2], { op: 'read', tab: next.tab })
          .then((r) => r.text.includes('/again'))
          .catch(() => false),
      'new domain'
    );
    assert.equal((await status()).requests.length, 0);
    await rpc(agents[2], { op: 'close', tab: next.tab });
    console.log('second hostname without website prompt passed');
    const finish = (a) => fs.writeFileSync(dir + '/' + a.id, '');
    finish(agents[0]);
    await wait(async () => (await status()).tabs.length === 1, 'end captain');
    await rpc(agents[1], { op: 'read', tab: tabs[1].tab });
    agents.slice(1).forEach(finish);
    await wait(async () => (await status()).tabs.length === 0, 'end crews');
    assert.equal(await active(), personal);
    assert.equal((await ui('chrome.tabGroups.query({})')).length, 2);
    console.log('pause/resume, keep, release, independent auto-close passed');
    await owner({ action: 'disconnect' });
    await wait(() => !host.chrome.listener, 'unpair');
    await wait(async () => !(await status()).paired, 'clear pairing');
    assert(!fs.existsSync(filePath));
    console.log('listener stopped and credentials cleared on unpair');
  }
} finally {
  other.close();
  site.close();
  host?.shutdown();
  fs.writeFileSync(dir + '/done', '');
  if (p?.pid && p.exitCode === null) {
    p.kill();
    await once(p, 'exit');
  }
  if (fixture?.pid && fixture.exitCode === null) await once(fixture, 'exit');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
