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
const react = execFileSync(
  'node_modules/.bin/esbuild',
  [
    '--bundle',
    '--loader=jsx',
    '--resolve-extensions=.tsx,.js',
    '--define:process.env.NODE_ENV="production"',
  ],
  {
    encoding: 'utf8',
    input: `
import React from './packages/web-core/node_modules/react';
import {createRoot} from './packages/web-core/node_modules/react-dom/client';
function Film(){
 const [name,set]=React.useState('');
 const [message,show]=React.useState('ready');
 return <><input placeholder="Movie" value={name} onChange={e=>set(e.target.value)} onKeyDown={e=>show(e.key+':'+name)}/>
 <div role="tab" tabIndex={0} onClick={()=>show('All films: '+name)}>Tất cả</div>
 <span role="button" onMouseEnter={()=>show('hovered')}>Details</span>
 <output>{message}</output></>
}
createRoot(document.getElementById('film')).render(<Film/>);
`,
  }
);
function controlsPage(index) {
  return `<!doctype html><meta charset="utf-8"><title>Movie ${index}</title>
 <body style="background:${['#f00', '#0f0', '#00f'][index]};min-height:2200px">
 <div id="film"></div>
 <div id="panel" style="overflow:auto;height:80px"><div style="height:900px">Inner</div></div>
 <label><input type=checkbox>Filter</label>
 <select aria-label="Genre" onchange="document.querySelector('b').textContent='chosen '+this.value"><option>Film</option><option>Drama</option></select><b></b>
 <div draggable=true>Source</div><div data-droppable ondragover="event.preventDefault()" ondrop="this.textContent='dropped'">Target</div>
 <iframe title="Same site" src="/child"></iframe>
 <iframe title="Other site" src="http://127.0.0.1:${other.address().port}/foreign"></iframe>
 <button onclick="history.pushState({},'', '#next'); window.onpopstate()">More</button>
 <span id="route">first</span>
 <div id="sentinel" style="position:absolute;top:2110px">end</div>
 <script>new IntersectionObserver(([entry])=>{if(entry.isIntersecting)entry.target.innerText="intersection hit"}).observe(document.querySelector('#sentinel'))</script>
 <script>
 window.onpopstate=()=>document.querySelector('#route').textContent=location.hash?'second':'first';
 window.addEventListener('scroll',()=>{if(scrollY+innerHeight>=document.documentElement.scrollHeight-1){
 setTimeout(()=>{const n=document.createElement('article');n.style.height='2500px';n.textContent='loaded ${index}';document.body.append(n)},120)
 }});
 document.querySelector('#panel').onscroll=()=>document.querySelector('#panel div').textContent='region ${index}';
 </script><script src="/app.js"></script></body>`;
}
const site = createServer((req, res) => {
  if (req.url === '/app.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(react);
  }
  if (/^\/controls[012]$/.test(req.url)) {
    res.setHeader('Content-Type', 'text/html');
    return res.end(controlsPage(Number(req.url.at(-1))));
  }
  if (req.url === '/child') {
    res.setHeader('Content-Type', 'text/html');
    return res.end(
      `<button onclick="this.textContent='Inside frame'">Child</button>`
    );
  }

  if (req.url === '/long') {
    res.setHeader('Content-Type', 'text/html');
    return res.end(
      '<div style="width:150px;overflow:auto" id="wide"><div style="width:800px">Wide</div></div>' +
        '<a href="mailto:test@example.invalid">Mail</a>' +
        Array.from(
          { length: 75 },
          (_, i) => '<button>page ' + i + '</button>'
        ).join('') +
        '<p>' +
        'more '.repeat(2700) +
        'end of list</p>'
    );
  }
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
      if (result.content[0].type === 'image') return result.content[0];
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
    const controls = await Promise.all(
      agents.map(async (agent, i) => {
        const { tab } = await rpc(agent, {
          op: 'open',
          url: base + '/controls' + i,
          control: i !== 2,
        });
        const run = (op, options = {}) => rpc(agent, { op, tab, ...options });
        const find = async (label) => {
          const row = (await run('read')).elements.find(
            (e) => e.label === label
          );
          assert(row, 'missing ' + label);
          return row.element;
        };
        const expectText = async (text, frame) =>
          assert((await run('wait', { text, frame })).matched, text);
        await expectText('Tất cả');
        return { run, find, expectText, tab };
      })
    );
    await Promise.all(
      controls.map(async ({ run, find, expectText, tab }, i) => {
        const page = await run('read');
        assert.equal(page.frames.length, 1);
        const frame = page.frames[0].frame;
        await expectText('Child', frame);
        if (i !== 2) {
          const child = (await run('read', { frame })).elements[0];
          await run('click', { frame, element: child.element });
          await expectText('Inside frame', frame);
        }
        const panel = (await run('read')).regions.find(
          (e) => e.label === 'panel'
        );
        assert.equal(
          (await run('scroll', { element: panel.element, pixels: 180 })).y,
          180
        );
        await expectText('region ' + i);
        assert((await run('scroll', { direction: 'bottom' })).atBottom);
        await expectText('loaded ' + i);
        await expectText('intersection hit');
        assert(!(await run('read')).viewport.atBottom);
        assert.equal((await run('scroll', { direction: 'top' })).y, 0);
        assert(
          (await run('wait', { text: 'missing', timeout_ms: 150 })).timedOut
        );
      })
    );
    await Promise.all(
      controls.map(async ({ tab }, i) => {
        await assert.rejects(
          rpc(agents[(i + 1) % 3], { op: 'screenshot', tab }),
          /not owned/i
        );
      })
    );
    console.log(
      'scroll, infinite loading, wait, same-origin frame and ownership passed'
    );
    await Promise.all(
      controls.map(async ({ run }, i) => {
        const jpeg = await run('screenshot');
        assert.equal(jpeg.mimeType, 'image/jpeg');
        const pixel = await ui(`(async()=>{
        const bytes=Uint8Array.from(atob('${jpeg.data}'),c=>c.charCodeAt(0));
        const img=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
        const ctx=new OffscreenCanvas(1,1).getContext('2d');
        ctx.drawImage(img,img.width-40,img.height-40,1,1,0,0,1,1);
        return Array.from(ctx.getImageData(0,0,1,1).data);
      })()`);
        assert(
          pixel[i] > 225 && pixel[(i + 1) % 3] < 30 && pixel[(i + 2) % 3] < 30,
          JSON.stringify({ i, pixel })
        );
      })
    );
    assert.equal(await active(), personal);
    console.log(
      'three background JPEGs verified by per-tab RGB markers, personal tab active'
    );
    await Promise.all(
      controls.slice(0, 2).map(async ({ run, find, expectText }, i) => {
        const movie = 'Moon ' + i;
        await run('fill', { element: await find('Movie'), text: movie });
        await run('key', { element: await find('Movie'), key: 'Meta+A' });
        await run('key', { element: await find('Movie'), key: 'Enter' });
        await expectText('Enter:' + movie);
        await run('click', { element: await find('Tất cả') });
        await expectText('All films: ' + movie);
        await run('hover', { element: await find('Details') });
        await expectText('hovered');
        await run('key', { element: await find('Movie'), key: 'Escape' });
        await expectText('Escape:' + movie);
        await run('click', { element: await find('Filter') });
        assert(
          (await run('read')).elements.find((e) => e.label === 'Filter').checked
        );
        await run('select', { element: await find('Genre'), text: 'Drama' });
        await expectText('chosen Drama');
        const rows = (await run('read')).elements;
        await run('drag', {
          element: rows.find((e) => e.label === 'Source').element,
          target: rows.find((e) => e.label === 'Target').element,
        });
        await expectText('dropped');
        await run('click', { element: await find('More') });
        await expectText('second');
        await run('back');
        await expectText('first');
        await run('forward');
        await expectText('second');
        await run('reload');
        await expectText('ready');
      })
    );
    await assert.rejects(
      controls[2].run('key', {
        element: await controls[2].find('Movie'),
        key: 'Enter',
      }),
      /permission/i
    );
    console.log(
      'React tab, controlled input, keys, hover, checkbox, select, drag, history, reload passed'
    );
    await Promise.all(controls.map(({ run }) => run('close')));
    const longTab = (await rpc(a, { op: 'open', url: base + '/long' })).tab;
    const longPage = (op, params = {}) =>
      rpc(a, { op, tab: longTab, ...params });
    const marker = await longPage('wait', { text: 'end of list' });
    assert(marker.matched && marker.offset > 12000);
    const first = await longPage('read');
    assert.equal(first.nextStart, 60);
    assert.equal(first.nextOffset, 12000);
    const nextPage = await longPage('read', {
      start: first.nextStart,
      offset: first.nextOffset,
    });
    assert.equal(nextPage.elements[0].label, 'page 60');
    assert(nextPage.text.includes('end of list'));
    assert.equal(
      (
        await longPage('scroll', {
          direction: 'right',
          element: nextPage.regions.find((r) => r.label === 'wide').element,
          pixels: 90,
        })
      ).x,
      90
    );
    await assert.rejects(
      longPage('scroll', { element: nextPage.regions[0].element }),
      /region/i
    );
    await longPage('close');
    console.log(
      'long results, horizontal scroll and stale scroll references passed'
    );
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
    await assert.rejects(
      rpc(agents[0], { op: 'screenshot', tab: row.handle }),
      /takeover/i
    );
    await assert.rejects(
      rpc(agents[0], { op: 'scroll', tab: row.handle }),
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
