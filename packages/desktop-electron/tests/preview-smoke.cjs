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
        timeout: 35000,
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
          workspace_id: 'smoke',
          project_key: 'test',
          request: { action, ...args },
        });
      const evaluate = async (expression) =>
        (await rpc('eval', { expression })).value;
      const probe = '(' + readFileSync(process.env.PROBE_PATH, 'utf8') + ')';
      try {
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
        await rpc('resize', { reset: true });
        assert.equal(await evaluate('navigator.maxTouchPoints'), 0);
        const qa_id = require('node:crypto').randomUUID();
        const qa = (action, args = {}) => rpc(action, { qa_id, ...args });
        await evaluate("localStorage.owner='mine'");
        assert.deepEqual(await qa('qa_start', { qa_mode: 'auto' }), {
          qa_id,
          mode: 'auto',
        });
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
        await qa('qa_close');
        await qa('qa_start', { qa_mode: 'headless' });
        await qa('open', { url: origin });
        assert.equal(await host.qaFrame('smoke', 0), null);
        await qa('qa_close');
        await qa('qa_start', { qa_mode: 'visible' });
        await qa('open', { url: origin });
        const live = await host.qaFrame(null, 0);
        assert.ok(live);
        const win = host.qaTabs.get(live.id).hiddenWindow;
        await read('window.testValue=42');
        assert.ok(await host.takeOverQa(live.id));
        await assert.rejects(qa('snapshot'), /took over/);
        await qa('qa_close');
        assert.equal(
          await win.webContents.executeJavaScript('window.testValue'),
          42
        );
        win.destroy();
        await qa('qa_close');
        await assert.rejects(qa('snapshot'), /closed/);
        await qa('qa_start');
        host.setUserTakeOver({ workspaceId: 'smoke', active: true });
        await assert.rejects(qa('snapshot'), /closed/);
        await assert.rejects(qa('qa_start'), /took over/);
        assert.equal(host.qaTabs.size, 0);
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
