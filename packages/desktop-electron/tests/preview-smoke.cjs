// Run with node tests/preview-smoke.cjs from packages/desktop-electron.
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
if (!process.versions.electron) {
  const tmp = mkdtempSync(
    path.join(require('node:os').tmpdir(), 'preview-smoke-')
  );
  try {
    const outfile = path.join(tmp, 'test.cjs');
    require('esbuild').buildSync({
      entryPoints: [__filename],
      bundle: true,
      platform: 'node',
      external: ['electron', 'esbuild'],
      outfile,
    });
    const result = require('node:child_process').spawnSync(
      require('electron'),
      ['--user-data-dir=' + tmp, outfile],
      {
        env: {
          ...process.env,
          PROBE_PATH: path.resolve(
            '../../crates/services/src/services/browser_cdp/probe.js'
          ),
        },
        stdio: 'inherit',
        timeout: 60000,
      }
    );
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
} else {
  const { app } = require('electron');
  const { CdpDebuggerHost } = require('../src/cdp-host');
  app.dock?.hide();
  app
    .whenReady()
    .then(async () => {
      let hits = 0;
      const server = require('node:http').createServer((req, res) => {
        if (req.url.startsWith('/api/')) {
          hits++;
          res.setHeader('content-type', 'application/json');
          res.end('{"source":"server"}');
        } else {
          res.setHeader('content-type', 'text/html');
          if (req.url === '/chart')
            return res.end(
              `<meta name="viewport" content="width=device-width"><script>window.initial=fetch('/api/trace').then(r=>r.json()).then(v=>v.source)</script>`
            );
          res.end(
            '<meta name="viewport" content="width=device-width"><button id="layers" onclick="d.showModal()">Layers</button><dialog id="d">Test</dialog><script>window.taps=0;document.ontouchstart=()=>taps++</script>'
          );
        }
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const origin = 'http://127.0.0.1:' + server.address().port;
      const host = new CdpDebuggerHost(() => null, '');
      const rpc = (action, args = {}) =>
        host.executeRpc({
          execution_id: 'turn1',
          workspace_id: 'smoke',
          project_key: 'test',
          request: { action, ...args },
        });
      const evaluate = async (expression) =>
        (await rpc('eval', { expression })).value;
      const probe = '(' + readFileSync(process.env.PROBE_PATH, 'utf8') + ')';
      try {
        assert.equal((await rpc('state')).connection, 'unbound');
        assert.deepEqual(
          await rpc('tabs', { operation: { kind: 'tabs' } }),
          []
        );
        await assert.rejects(rpc('snapshot'), /No connected/);
        await rpc('open', {
          url: origin,
          width: 320,
          height: 568,
          mobile: true,
        });
        assert.equal(await evaluate('navigator.maxTouchPoints'), 5);
        const snap = await rpc('snapshot');
        await evaluate("layers.style.marginTop='100px';true");
        await rpc('click', { target: snap.elements[0].ref_id, probe });
        assert.equal(await evaluate('d.open'), true);
        await rpc('input', {
          steps: ['rawKeyDown', 'keyUp'].map((type) => ({
            method: 'Input.dispatchKeyEvent',
            params: {
              type,
              key: 'Escape',
              code: 'Escape',
              windowsVirtualKeyCode: 27,
            },
          })),
        });
        await evaluate(
          probe + '({target:"#layers",condition:"focused",timeout_ms:1000})'
        );
        assert.equal(await evaluate('d.open'), false);
        await assert.rejects(
          evaluate(probe + '({target:"#layers",condition:"hidden"})'),
          /Unmet condition/
        );
        await rpc('input', {
          steps: ['touchStart', 'touchEnd'].map((type) => ({
            method: 'Input.dispatchTouchEvent',
            params: {
              type,
              touchPoints:
                type === 'touchEnd' ? [] : [{ id: 0, x: 160, y: 200 }],
            },
          })),
        });
        assert.equal(await evaluate('taps'), 1);
        await rpc('open', { url: 'about:blank' });
        await rpc('mock_routes', {
          start_path: '/chart',
          origin,
          routes: {
            '/api/trace': { source: 'fixture', access_token: 'hidden' },
          },
        });
        assert.equal(await evaluate('window.initial'), 'fixture');
        const fetch = "fetch('/api/trace').then(r=>r.json()).then(r=>r.source)";
        assert.equal(await evaluate(fetch), 'fixture');
        await assert.rejects(evaluate("fetch('/api/other')"));
        await assert.rejects(evaluate("fetch('/api/trace',{method:'POST'})"));
        assert.equal(hits, 0);
        const { requests } = await rpc('requests');
        const request_id = requests.find((r) => r.mocked).request_id;
        const { body } = await rpc('requests', { request_id });
        assert.deepEqual(body, {
          source: 'fixture',
          access_token: '[redacted]',
        });
        await rpc('finish_preview');
        assert.equal(await evaluate(fetch), 'server');
        assert.equal(hits, 1);
        await rpc('network_mode', { mode: 'offline' });
        await assert.rejects(evaluate(fetch));
        await rpc('reset_routes');
        assert.equal(await evaluate(fetch), 'server');
        await rpc('resize', {
          width: 720,
          height: 450,
          mobile: false,
          zoom_percent: 200,
        });
        assert.deepEqual(
          await evaluate('[innerWidth,devicePixelRatio]'),
          [720, 4]
        );
        assert.equal((await rpc('zoom_status')).layout_emulated, true);
        await assert.rejects(rpc('zoom', { percent: 200 }), /Reset emulation/);
        await rpc('resize', { reset: true });
        assert.equal(await evaluate('navigator.maxTouchPoints'), 0);
        await rpc('resize', { width: 1440, height: 900, mobile: false });
        await assert.rejects(rpc('zoom', { percent: 301 }), /50 to 300/);
        const zoom = await rpc('zoom', { percent: 200 });
        assert.equal(zoom.verified, true);
        assert.equal(zoom.before.css_width, 1440);
        assert.equal(zoom.after.chromium_percent, 200);
        assert.equal(zoom.after.css_height, 450);
        assert.equal((await rpc('zoom_status')).css_width, 720);
        assert.equal((await rpc('zoom_status')).layout_emulated, false);
        assert.equal(
          (await rpc('zoom', { percent: 100 })).after.css_width,
          1440
        );
        await rpc('zoom', { percent: 200 });
        assert.deepEqual(
          await evaluate('[innerWidth,innerHeight,visualViewport.scale]'),
          [720, 450, 1]
        );
        await rpc('finish_preview');
        assert.equal((await rpc('zoom_status')).percent, 100);
        const qa_id = require('node:crypto').randomUUID();
        const qa = (action, args = {}) => rpc(action, { qa_id, ...args });
        await evaluate("localStorage.owner='mine'");
        assert.deepEqual(
          await qa('qa_start', {
            qa_mode: 'auto',
            plan: ['click', 'wait_for visible'],
          }),
          {
            qa_id,
            mode: 'auto',
          }
        );
        await qa('open', {
          url: origin,
          width: 320,
          height: 568,
          mobile: true,
        });
        const read = async (expression) =>
          (await qa('eval', { expression })).value;
        assert.equal(await read("localStorage.getItem('owner')"), null);
        await read(
          "localStorage.owner='worker';layers.disabled=true;setTimeout(()=>layers.disabled=false,150);true"
        );
        await qa('click', { target: '#layers', probe });
        assert.equal(await read('d.open'), true);
        assert.equal(await evaluate('localStorage.owner'), 'mine');
        const frame = await host.qaFrame('smoke', 0);
        assert.deepEqual(await host.qaLive('other', frame.id), []);
        const [details] = await host.qaLive('smoke', frame.id);
        assert.ok(details.dom.some((line) => line.includes('dialog')));
        assert.deepEqual(details.plan, ['click', 'wait_for visible']);
        assert.ok(frame.jpeg.startsWith('/9j/'));
        assert.equal(frame.cursor.label, 'Click');
        assert.equal(await host.qaFrame('elsewhere', 0), null);
        assert.equal((await host.qaFrame('smoke', 0)).id, frame.id);
        assert.equal(await read('d.open'), true);
        await qa('input', {
          steps: [
            {
              method: 'Input.dispatchMouseEvent',
              params: { type: 'mouseMoved', x: 64, y: 82, buttons: 1 },
            },
          ],
        });
        assert.deepEqual((await host.qaFrame('smoke', 0)).cursor, {
          x: 64,
          y: 82,
          label: 'Drag',
        });
        const dock = new (require('electron').BrowserWindow)({
          show: false,
          width: 880,
          height: 700,
        });
        await dock.loadURL('about:blank');
        host.getMainWindow = () => dock;
        await read('d.close();true');
        const bounds = {
          id: frame.id,
          workspaceId: 'smoke',
          x: 12,
          y: 30,
          width: 160,
          height: 284,
        };
        assert.equal(host.dockQa({ ...bounds, workspaceId: 'other' }), false);
        const baseline = await qa('screenshot');
        assert.equal(host.dockQa(bounds), true);
        await host.qaTabs.get(frame.id).surface.ready();
        assert.equal(host.qaTabs.get(frame.id).surface.scale, 0.5);
        const scaled = await qa('screenshot');
        assert.ok(baseline.png_base64);
        assert.equal(baseline.png_base64, scaled.png_base64);
        assert.deepEqual(await read('[innerWidth,innerHeight]'), [320, 568]);
        await qa('click', { target: '#layers', probe });
        assert.equal(await read('d.open'), true);
        await read(
          'd.close();window.touchX=0;document.ontouchstart=e=>window.touchX=e.touches[0].clientX;true'
        );
        await qa('input', {
          steps: [
            {
              method: 'Input.dispatchTouchEvent',
              params: { type: 'touchStart', touchPoints: [{ x: 90, y: 122 }] },
            },
            {
              method: 'Input.dispatchTouchEvent',
              params: { type: 'touchEnd', touchPoints: [] },
            },
          ],
        });
        assert.equal(await read('window.touchX'), 90);
        assert.equal(await host.takeOverQa(frame.id, 'take'), true);
        assert.equal((await qa('qa_gate', { step: 2 })).owner, true);
        assert.equal(host.qaTabs.get(frame.id).hiddenWindow.isVisible(), false);
        assert.ok(await host.qaViewport(frame.id, 390, 844, true));
        assert.equal((await host.qaLive('smoke'))[0].width, 390);
        await host.takeOverQa(frame.id, 'resume');
        assert.equal((await host.qaLive('smoke'))[0].width, 320);
        assert.equal(await host.qaViewport(frame.id, 390, 844, true), false);
        host.dockQa({ id: frame.id });
        assert.equal(await read('localStorage.owner'), 'worker');
        await qa('click', { target: '#layers', probe });
        assert.equal(await read('d.open'), true);
        await read('d.close();true');
        await qa('resize', { width: 1440, height: 900, mobile: false });
        assert.equal(host.dockQa({ ...bounds, width: 720, height: 450 }), true);
        const measured = await qa('zoom', { percent: 200 });
        assert.equal(measured.after.css_width, 720);
        assert.equal((await host.qaLive('smoke'))[0].zoomPercent, 200);
        assert.equal((await rpc('zoom_status')).percent, 100);
        await qa('click', { target: '#layers', probe });
        assert.equal(await read('d.open'), true);
        const zoomPng = Buffer.from(
          (await qa('screenshot')).png_base64,
          'base64'
        );
        assert.equal(zoomPng.readUInt32BE(16), 2880);
        host.dockQa({ id: frame.id });
        assert.equal((await qa('zoom_status')).percent, 200);
        host.getMainWindow = () => null;
        dock.destroy();
        await qa('qa_gate', {
          step: 2,
          done: true,
          timeline: [{ ok: true, elapsed_ms: 12 }],
        });
        await qa('qa_result', { result: 'PASS' });
        await qa('qa_close');
        const [result] = await host.qaLive('smoke');
        assert.equal(result.result, 'PASS');
        assert.equal(result.timeline[0].elapsed_ms, 12);
        assert.ok(result.finalFrame.startsWith('/9j/'));
        await qa('qa_start', { qa_mode: 'headless' });
        await qa('open', { url: origin });
        assert.equal(await host.qaFrame('smoke', 0), null);
        await qa('qa_close');
        await qa('qa_start', { qa_mode: 'visible' });
        await qa('open', { url: origin });
        const live = await host.qaFrame(null, 0);
        assert.ok(live);
        assert.equal(await host.qaFrame('smoke', 0, true), null);
        assert.equal((await host.qaFrame('elsewhere', 0, true)).id, live.id);
        const win = host.qaTabs.get(live.id).hiddenWindow;
        const target = host.qaTabs.get(live.id).surface.page.webContents;
        await read('window.testValue=42');
        const gate = () => qa('qa_gate', { step: 2 });
        assert.ok(await host.takeOverQa(live.id, 'pause'));
        assert.equal((await gate()).paused, true);
        assert.equal((await host.qaFrame(null, 0)).phase, 'paused');
        assert.ok(await host.takeOverQa(live.id, 'take'));
        assert.equal((await gate()).owner, true);
        await assert.rejects(qa('snapshot'), /paused/);
        assert.equal(await target.executeJavaScript('window.testValue'), 42);
        assert.ok(await host.takeOverQa(live.id, 'resume'));
        assert.deepEqual(await gate(), {
          paused: false,
          owner: false,
          assisted: true,
        });
        assert.equal(await read('window.testValue'), 42);
        assert.equal(win.isVisible(), false);
        target.debugger.detach();
        assert.equal(await read('window.testValue'), 42);
        const diagnostic = (kind, opts = {}) =>
          qa('diagnostic', { operation: { kind, ...opts } });
        assert.ok(
          (await diagnostic('metrics')).metrics.some(
            (m) => m.name === 'JSHeapUsedSize'
          )
        );
        assert.ok((await diagnostic('accessibility')).nodes.length);
        assert.ok((await diagnostic('trace')).data.startsWith('/9j/'));
        await diagnostic('dialog', { accept: true, prompt: 'ok' });
        assert.equal(await read("prompt('continue?')"), 'ok');
        await read(`(async()=>{const frame=document.createElement('iframe');frame.id='fixture';
          frame.srcdoc='<section></section>';const ready=new Promise(r=>frame.onload=()=>r(true));
          document.body.prepend(frame);await ready;
          frame.contentDocument.querySelector('section').attachShadow({mode:'open'}).innerHTML=
            '<label>Choice<input type=checkbox></label><select><option>A</option><option>B</option></select><button onclick="this.textContent=123">Save</button>';return true})()`);
        const path = '#fixture >>> section >>> ';
        const inspect = (condition, target, expected) =>
          read(
            probe +
              '(' +
              JSON.stringify({ condition, target: path + target, expected }) +
              ')'
          );
        await inspect('set_checked', 'label=Choice', true);
        assert.equal((await inspect('checked', 'input')).ok, true);
        await inspect('select', 'select', 'B');
        assert.equal((await inspect('value', 'select', 'B')).ok, true);
        await qa('click', { target: path + 'role=button|Save', probe });
        assert.equal((await inspect('visible', 'text=123')).ok, true);
        await read("document.querySelector('iframe').remove();true");
        await read(
          "document.body.innerHTML='<button id=late disabled>Go</button>'; setTimeout(()=>late.outerHTML='<button id=late onclick=window.clicked=true>Go</button>',120);true"
        );
        await qa('click', { target: '#late', probe });
        assert.equal(await read('window.clicked'), true);
        await read(
          "document.body.insertAdjacentHTML('beforeend','<div id=overlay style=position:fixed;inset:0;background:black></div>');true"
        );
        await assert.rejects(
          qa('click', { target: '#late', probe }),
          /covered.*overlay/
        );
        await qa('open', { url: 'about:blank' });
        await qa('mock_routes', {
          origin,
          start_path: '/chart',
          routes: { '/api/trace': { source: 'fixture' } },
        });
        assert.equal(await read('window.initial'), 'fixture');
        target.debugger.detach();
        await assert.rejects(qa('snapshot'), /closed/);
        await qa('qa_start');
        host.setUserTakeOver({ workspaceId: 'smoke', active: true });
        await assert.rejects(qa('snapshot'), /closed/);
        await assert.rejects(qa('qa_start'), /took over/);
        assert.equal(host.qaTabs.size, 0);
        // Mounting a Workbench no longer implicitly cancels Owner takeover.
        host.setUserTakeOver({ workspaceId: 'smoke', active: false });
        const { BrowserWindow } = require('electron');
        const windows = new Map();
        const mount = async (tabId) => {
          const win = new BrowserWindow({ show: false });
          windows.set(tabId, win);
          await win.loadURL(origin);
          await host.registerWebview({
            workspaceId: 'smoke',
            projectKey: 'test',
            tabId,
            webContentsId: win.webContents.id,
          });
        };
        // Workbench gone between turns: don't repeat input. A fresh snapshot
        // may recover the previously opened origin in a separate background tab.
        const recovering = (action, args = {}) =>
          host.executeRpc({
            workspace_id: 'recovering',
            project_key: 'test',
            request: { action, ...args },
          });
        const temp = new BrowserWindow({ show: false });
        await temp.loadURL(origin);
        await host.registerWebview({
          workspaceId: 'recovering',
          projectKey: 'test',
          tabId: 'source',
          webContentsId: temp.webContents.id,
          active: true,
        });
        await recovering('open', { url: origin });
        const old = await recovering('snapshot');
        const closed = require('node:events').once(
          temp.webContents,
          'destroyed'
        );
        temp.destroy();
        await closed;
        await assert.rejects(
          recovering('click', { target: old.elements[0].ref_id, probe }),
          /TARGET_DETACHED/
        );
        const fresh = await recovering('snapshot');
        assert.equal(fresh.connection, 'background');
        assert.equal(fresh.url, origin + '/');
        assert.notEqual(fresh.web_contents_id, old.web_contents_id);
        assert.notEqual(fresh.elements[0].ref_id, old.elements[0].ref_id);
        const background = await rpc('open', { url: origin + '/background' });
        await mount('owner');
        const afterMount = await rpc('snapshot');
        assert.equal(afterMount.url, origin + '/background');
        assert.equal(afterMount.web_contents_id, background.web_contents_id);
        assert.equal(afterMount.connection, 'background');
        const readCrew = (key) => host.crewBrowser('smoke', 'turn1', key);
        const bg = await readCrew();
        assert.equal(bg.url, origin + '/background');
        assert.equal(bg.activity[0].action, "snapshot");
        await rpc("scroll", {delta_x:0, delta_y:20});
        const latestAction = (await readCrew()).activity[0];
        assert.equal(latestAction.action, "Scroll");
        assert.ok(latestAction.point.x > 0 && latestAction.point.x <= 1);
        assert.equal(await host.crewBrowser('smoke', 'turn2'), null);
        assert.equal(await host.crewBrowser('other', 'turn1'), null);
        assert.ok((await readCrew(bg.key)).jpeg.length > 200);
        const now = Date.now;
        try {
          Date.now = () => now() + 60_000;
          const idle = await readCrew();
          assert.equal(idle.key, bg.key);
          assert.equal(idle.last, latestAction.at);
          assert.equal(idle.jpeg, undefined);
          assert.ok((await readCrew(idle.key)).jpeg.length > 200);
          assert.equal((await readCrew()).last, idle.last);
        } finally {
          Date.now = now;
        }
        // The viewer mirrors or moves the same page. Its scale must not leak
        // into responsive layout, evidence, or the agent's input coordinates.
        const viewer = new BrowserWindow({
          show: false,
          width: 1000,
          height: 760,
        });
        await viewer.loadURL('about:blank');
        viewer.showInactive();
        host.getMainWindow = () => viewer;
        const surface = host.tabs.get('smoke:__hidden__').surface;
        const show = (rect) => host.crewBrowser('smoke', 'turn1', bg.key, rect);
        const pip = {
          x: 10,
          y: 30,
          width: 360,
          height: 225,
          pip: true,
          cursor: true,
        };
        await evaluate(`
          document.body.innerHTML = '<button style="position:fixed;right:8%;bottom:12%" onclick="window.hit=true">Run</button><input style="position:fixed;left:30%;top:25%">';
          document.head.insertAdjacentHTML('beforeend','<style>::-webkit-scrollbar{display:none}button{background:#39f;color:white;border:0}</style>');
          document.body.style.margin = '0';
          document.addEventListener('touchstart',e=>{window.taps++;window.touch=[e.touches[0].clientX,e.touches[0].clientY]});
          window.identity = 987; true`);
        for (const [width, height, mobile] of [
          [1280, 800, false],
          [390, 844, true],
        ]) {
          await rpc('resize', { width, height, mobile });
          await evaluate(
            'document.activeElement.blur();document.body.style.height="80vh";document.querySelector("input").value="";scrollTo(0,0);window.hit=false;true'
          );
          await surface.ready();
          await new Promise((resolve) => setTimeout(resolve, 200));
          await evaluate(
            'window.resizes=[];window.onresize=()=>resizes.push([innerWidth,innerHeight]);true'
          );
          async function touch() {
            const taps = await evaluate('window.taps');
            await rpc('input', {
              steps: ['touchStart', 'touchEnd'].map((type) => ({
                method: 'Input.dispatchTouchEvent',
                params: {
                  type,
                  touchPoints:
                    type === 'touchEnd' ? [] : [{ id: 0, x: 160, y: 200 }],
                },
              })),
            });
            await new Promise((resolve) => setTimeout(resolve, 180));
            assert.equal(await evaluate('window.taps'), taps + 1);
            assert.deepEqual(
              await evaluate(
                '[...window.touch.map(Math.round),navigator.maxTouchPoints]'
              ),
              [160, 200, 5]
            );
          }
          if (mobile) await touch();
          const before = await rpc('screenshot');
          const pixels = (png) =>
            require('electron')
              .nativeImage.createFromBuffer(Buffer.from(png, 'base64'))
              .toBitmap();
          const expected = pixels(before.png_base64);
          for (const rect of [
            pip,
            { ...pip, width: 512, height: 480, pip: false },
            { ...pip, width: 960, height: 680, pip: false },
            pip,
          ]) {
            const live = await show(rect);
            if (process.platform === 'darwin') {
              assert.equal(live.native, false);
              assert.equal(surface.mounted, false);
              assert.equal(surface.scale, 1);
              const frame = require('electron').nativeImage
                .createFromBuffer(Buffer.from(live.jpeg, 'base64')).getSize();
              assert.ok(frame.width && Math.abs(frame.width / frame.height - width / height) < 0.01, JSON.stringify(frame));
            } else {
              assert.equal(live.native, true);
              assert.equal(live.jpeg, undefined);
            }
            await surface.ready();
            assert.deepEqual(
              await evaluate(
                '[innerWidth,innerHeight,devicePixelRatio,window.identity]'
              ),
              [width, height, 2, 987]
            );
            if (mobile) await touch();
            const png = (await rpc('screenshot')).png_base64;
            const actual = pixels(png);
            assert.equal(actual.length, expected.length);
            let different = 0;
            for (let i = 0; i < actual.length; i += 4)
              if (actual.readUInt32LE(i) !== expected.readUInt32LE(i))
                different++;
            // Chromium can rasterize text edges differently once visible.
            assert.ok(
              different < (expected.length / 4) * 0.0005,
              'PNG changed beyond antialiasing tolerance'
            );
            assert.deepEqual(await evaluate('window.resizes'), []);
          }
          await rpc('click', { target: 'button', probe });
          assert.equal(await evaluate('window.hit'), true);
          await rpc('type', { target: 'input', text: 'ok', probe });
          assert.ok(
            (await evaluate('document.querySelector("input").value')).endsWith(
              'ok'
            )
          );
          await evaluate('document.body.style.height="2000px";true');
          await rpc('scroll', { delta_x: 0, delta_y: 160 });
          await new Promise((resolve) => setTimeout(resolve, 150));
          assert.ok(await evaluate('scrollY>0'));
          await show(null);
          await surface.ready();
          assert.equal(surface.mounted, false);
          if (mobile) await touch();
          assert.equal(surface.scale, 1);
          assert.equal(
            (await rpc('snapshot')).web_contents_id,
            background.web_contents_id
          );
          assert.deepEqual(await evaluate('[innerWidth,innerHeight]'), [
            width,
            height,
          ]);
        }
        if (process.platform === 'darwin') {
          // A screenshot may grow the renderer for only part of the RPC.
          // The native page must stay out of the viewer throughout.
          const mount = surface.mount;
          let mounts = 0;
          surface.mount = function (...args) {
            mounts++;
            return mount.apply(this, args);
          };
          const decode = (data) => require('electron').nativeImage
            .createFromBuffer(Buffer.from(data, 'base64'));
          for (const [width, height] of [[1080, 700], [1920, 1080]]) {
            await show(pip);
            await rpc('resize', { width, height, mobile: false });
            await surface.ready();
            await evaluate("document.body.style.background='lime';true");
            await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
            const [shot, preview] = await Promise.all([
              rpc('screenshot'),
              show(pip),
            ]);
            assert.deepEqual(decode(shot.png_base64).getSize(), {
              width: width * 2, height: height * 2,
            });
            const image = decode(preview.jpeg);
            assert.ok(image.getSize().width <= pip.width * 2);
            // Compare with the captured PNG because macOS color profiles
            // can change the RGB representation of CSS lime.
            const pixel = image.toBitmap().subarray(0, 3);
            const reference = decode(shot.png_base64).toBitmap();
            assert.ok(pixel[1] > pixel[0] && pixel[1] > pixel[2]);
            assert.ok(pixel.every((v, i) => Math.abs(v - reference[i]) < 12));
            assert.equal(mounts, 0);
            assert.equal(surface.mounted, false);
          }
          const wc = surface.page.webContents;
          const stream = () => host.crewBrowser('smoke', 'turn1', bg.key, pip, true);
          const begin = wc.beginFrameSubscription;
          const end = wc.endFrameSubscription;
          let stops = 0;
          wc.endFrameSubscription = function () {
            stops++;
            return end.call(this);
          };
          await evaluate("window.animation = document.body.animate([{opacity:1},{opacity:0.5}],{duration:500,iterations:Infinity});true");
          assert.ok((await stream()).streaming);
          const [evidence, live] = await Promise.all([rpc('screenshot'), stream()]);
          assert.ok(evidence.png_base64);
          assert.ok(decode(live.jpeg).getSize().width <= pip.width * 2);
          assert.equal(mounts, 0);
          await show(null);
          assert.equal(stops, 1);
          // A silent source must not strand the viewer or a release request.
          wc.beginFrameSubscription = () => {};
          wc.endFrameSubscription = () => {};
          const silent = await stream();
          assert.ok(silent.jpeg && !silent.streaming);
          const pending = stream();
          await show(null);
          assert.equal(await pending, null);
          wc.beginFrameSubscription = () => {
            throw Error('subscription unavailable');
          };
          const fallback = await stream();
          assert.ok(fallback.jpeg && !fallback.streaming);
          wc.beginFrameSubscription = begin;
          wc.endFrameSubscription = end;
          await evaluate('window.animation.cancel();true');
          surface.mount = mount;
        }
        await rpc('resize', { reset: true });
        await surface.ready();
        const original = await evaluate(
          '[innerWidth, innerHeight, devicePixelRatio, navigator.maxTouchPoints]'
        );
        await evaluate('window.resizes=[];true');
        await show(pip);
        await surface.ready();
        assert.deepEqual(
          await evaluate(
            '[innerWidth,innerHeight,devicePixelRatio,navigator.maxTouchPoints]'
          ),
          original
        );
        assert.deepEqual(await evaluate('window.resizes'), []);
        // Stale cleanup from a prior viewer must not park this execution.
        await host.crewBrowser('smoke', 'turn2', bg.key, null);
        await host.crewBrowser('smoke', 'turn1', 'bad-key', null);
        if (process.platform === 'darwin') {
          assert.ok((await show(pip)).jpeg);
          assert.equal(surface.mounted, false);
        } else {
          assert.equal(surface.mounted, true);
          const events = [];
          const emit = host.emitUiEvent;
          host.emitUiEvent = (event) => events.push(event);
          await surface.shield.webContents.executeJavaScript(
            'window.onclick();true'
          );
          await new Promise((resolve) => setTimeout(resolve, 100));
          assert.ok(
            events.some((e) => e.type === 'crew_expand' && e.key === bg.key)
          );
          host.emitUiEvent = emit;
        }
        await show(null);
        await surface.ready();
        assert.equal(
          await host.crewBrowser('smoke', 'turn1', 'bad-key', pip),
          null
        );
        assert.equal(surface.mounted, false);
        assert.ok((await show({ ...pip, x: -10 })).jpeg);
        await show(pip);
        await surface.ready();
        await rpc('resize', {
          width: 720,
          height: 450,
          zoom_percent: 150,
          mobile: false,
        });
        await show({ ...pip, width: 500 });
        await surface.ready();
        assert.deepEqual(
          await evaluate('[innerWidth,innerHeight,devicePixelRatio]'),
          [720, 450, 3]
        );
        await rpc('resize', { reset: true });
        await surface.ready();
        assert.deepEqual(
          await evaluate(
            '[innerWidth,innerHeight,devicePixelRatio,navigator.maxTouchPoints]'
          ),
          original
        );
        host.setUserTakeOver({ workspaceId: 'smoke', active: true });
        assert.equal(surface.mounted, false);
        assert.ok(!(await show(pip))?.native);
        host.setUserTakeOver({ workspaceId: 'smoke', active: false });
        viewer.destroy();
        host.getMainWindow = () => null;
        await evaluate("console.error('test failure token=do-not-keep');true");
        const report = host.crew
          .history('smoke')
          .find((r) => r.execution === 'turn1');
        assert.ok(report.issues.some((r) => r.title.includes('test failure')));
        assert.ok(!JSON.stringify(report).includes('do-not-keep'));
        const owner = windows.get('owner').webContents;
        await owner.executeJavaScript(
          "document.body.innerHTML='<button>Signed in</button>'"
        );
        const reused = await rpc('open', { url: origin });
        assert.equal(reused.web_contents_id, owner.id);
        assert.equal(await readCrew(bg.key), null);
        const ownerTab = await readCrew();
        assert.ok((await readCrew(ownerTab.key)).jpeg.length > 200);
        assert.equal((await rpc('snapshot')).elements[0].label, 'Signed in');
        await assert.rejects(
          host.executeRpc({
            workspace_id: 'another',
            project_key: 'test',
            request: { action: 'snapshot' },
          }),
          /No connected/
        );
        await assert.rejects(
          host.executeRpc({
            workspace_id: 'smoke',
            project_key: 'other',
            request: { action: 'snapshot' },
          }),
          /No connected/
        );
        host.setUserTakeOver({ workspaceId: 'smoke', active: true });
        assert.equal((await readCrew(ownerTab.key)).closed, true);
        await assert.rejects(rpc('snapshot'), /took over/);
        host.setUserTakeOver({ workspaceId: 'smoke', active: false });
        host.emitUiEvent = (event) => {
          if (event.type !== 'manage_tab') return;
          if (event.action === 'open') void mount(event.tabId);
          if (event.action === 'close') windows.get(event.tabId).destroy();
        };
        const tabs = (kind, opts = {}) =>
          rpc('tabs', { operation: { kind, ...opts } });
        const { tab_id } = await tabs('new_tab', { url: origin });
        assert.equal((await tabs('tabs')).length, 2);
        assert.equal((await rpc('open', { url: origin })).tab_id, tab_id);
        await windows.get(tab_id).loadURL(origin + '/test?key=omit#private');
        assert.equal(
          (await tabs('tabs')).find((t) => t.tab_id === tab_id).url,
          origin + '/test'
        );
        await tabs('switch_tab', { tab_id: 'owner' });
        assert.equal(
          (await tabs('tabs')).find((t) => t.selected).tab_id,
          'owner'
        );
        await assert.rejects(
          tabs('close_tab', { tab_id: 'owner' }),
          /extra tab/
        );
        await tabs('close_tab', { tab_id });
        assert.ok(windows.get(tab_id).isDestroyed());
        const tab = host.findSessionForWorkspace('smoke');
        const wc = windows.get('owner').webContents;
        tab.network.event(wc, 'Network.webSocketCreated', {
          requestId: 'ws',
          url: origin.replace('http', 'ws') + '/socket',
        });
        tab.network.event(wc, 'Network.webSocketFrameReceived', {
          requestId: 'ws',
          response: {
            opcode: 1,
            payloadData: JSON.stringify({ token: 'private', count: 3 }),
          },
        });
        const detail = await rpc('requests', { request_id: 'ws' });
        assert.deepEqual(detail.frames[0].body, {
          token: '[redacted]',
          count: 3,
        });
        // Simulate the Workbench mounting a cold agent tab alongside a manual tab.
        let agentTab;
        let latest;
        host.getMainWindow = () => windows.get('owner');
        host.emitUiEvent = (event) => {
          if (event.type === 'agent_state') latest = event;
          if (event.type === 'open_tab' && !agentTab) {
            agentTab = event.tabId;
            assert.equal(event.projectKey, 'test');
            void mount(agentTab);
          }
        };
        const [opened, captured] = await Promise.all([
          rpc('open', { url: origin + '/dashboard' }),
          rpc('snapshot'),
        ]);
        assert.equal(opened.tab_id, agentTab);
        assert.equal(captured.url, origin + '/dashboard');
        assert.equal(captured.web_contents_id, opened.web_contents_id);
        const gone = require('node:events').once(
          windows.get(agentTab).webContents,
          'destroyed'
        );
        windows.get(agentTab).destroy();
        await gone;
        assert.equal((await rpc('state')).connection, 'detached');
        assert.ok(Array.isArray((await rpc('console')).entries));
        assert.ok(Array.isArray((await rpc('network')).errors));
        await mount(agentTab);
        await assert.rejects(rpc('snapshot'), /No connected/);
        await windows.get(agentTab).loadURL(origin + '/dashboard');
        await rpc('state');
        await assert.rejects(
          rpc('click', { target: '#layers', probe }),
          /STALE_REFERENCE/
        );
        const restored = await rpc('snapshot');
        assert.notEqual(
          restored.elements[0].ref_id,
          captured.elements[0].ref_id
        );
        await rpc('finish_preview', { continuing: true });
        assert.ok(latest.previewStarted);
        assert.equal(latest.agentActive, false);
        assert.equal(restored.tab_id, agentTab);
        assert.notEqual(restored.web_contents_id, opened.web_contents_id);
        assert.equal(restored.url, opened.url);
        host.unregisterWebview({
          workspaceId: 'smoke',
          tabId: agentTab,
          webContentsId: opened.web_contents_id,
        });
        assert.equal(
          (await rpc('snapshot')).web_contents_id,
          restored.web_contents_id
        );
        assert.equal(wc.getURL(), origin + '/');
        assert.equal(latest.tabId, agentTab);
        assert.ok(latest.previewStarted);
        const managed = windows.get(agentTab).webContents;
        await managed.executeJavaScript(
          "document.body.innerHTML='<input type=password>'"
        );
        await assert.rejects(rpc('snapshot'), /Sign-in required/);
        assert.ok(latest.userTookOver && latest.awaitingSignIn);
        await assert.rejects(rpc('open', { url: origin }), /Sign-in required/);
        await assert.rejects(rpc('console'), /Sign-in required/);
        await rpc('finish_preview');
        assert.equal(latest.previewStarted, undefined);
        assert.ok(latest.awaitingSignIn);
        await managed.executeJavaScript(
          "document.body.innerHTML='<button>Dashboard</button>'"
        );
        host.setUserTakeOver({
          workspaceId: 'smoke',
          tabId: agentTab,
          active: false,
        });
        assert.equal(latest.userTookOver, false);
        assert.equal(latest.awaitingSignIn, false);
        assert.equal((await rpc('snapshot')).elements.length, 1);
        await rpc('open', { url: origin + '/login' });
        assert.ok(latest.awaitingSignIn);
        windows.get(agentTab).destroy();
        windows.get('owner').destroy();
        await rpc('finish_preview');
        assert.equal(await readCrew(), null);
        host.crew.flush();
        const restarted = new CdpDebuggerHost(() => null, '');
        assert.ok(
          restarted.crew.history('smoke').some((r) => r.execution === 'turn1')
        );
        assert.deepEqual(restarted.crew.history('another'), []);
        console.log('Electron preview smoke passed');
      } finally {
        host.stop();
        server.close();
      }
    })
    .then(() => app.exit(0))
    .catch((err) => {
      console.error(err);
      app.exit(1);
    });
}
