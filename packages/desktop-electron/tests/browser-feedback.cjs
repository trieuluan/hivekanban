// Run with node tests/browser-feedback.cjs from packages/desktop-electron.
const { mkdtempSync, rmSync } = require('node:fs');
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
        stdio: 'inherit',
        timeout: 35000,
      }
    );
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
} else {
  const { BrowserWindow, app } = require('electron');
  const { CdpDebuggerHost } = require('../src/cdp-host');
  app.dock?.hide();
  app
    .whenReady()
    .then(async () => {
      const server = require('node:http').createServer((req, res) => {
        if (req.url.startsWith('/failed')) {
          res.writeHead(422, { 'Content-Type': 'application/json' });
          return res.end(
            JSON.stringify({
              code: 'MISSING_FIELD',
              password: 'PRIVATE',
              name: 'PRIVATE',
            })
          );
        }
        res.setHeader('Content-Type', 'text/html');
        res.end(
          '<style>body{margin:0}button{width:50vw;height:50vh}</style><button id="checkout">Buy</button>'
        );
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const origin = 'http://127.0.0.1:' + server.address().port;
      const host = new CdpDebuggerHost(() => null, '');
      const win = new BrowserWindow({
        show: false,
        webPreferences: { webviewTag: true },
      });
      try {
        const attached = new Promise((resolve) =>
          win.webContents.once('did-attach-webview', (_event, wc) =>
            resolve(wc)
          )
        );
        await win.loadURL(
          'data:text/html,' +
            encodeURIComponent(
              '<webview style="width:640px;height:400px" src="' +
                origin +
                '"></webview>'
            )
        );
        const wc = await attached;
        if (wc.isLoading())
          await new Promise((r) => wc.once('did-finish-load', r));
        await host.registerWebview({
          workspaceId: 'ws',
          projectKey: 'p',
          tabId: 'a',
          webContentsId: wc.id,
        });
        const pick = () => host.inspectPoint('ws', 'a', 0.2, 0.2, true);
        await wc.executeJavaScript(
          'checkout.__reactFiber$demo={type:{displayName:"Checkout"},_debugSource:{fileName:"src/Order.tsx",lineNumber:43}}; true'
        );
        const hit = await pick();
        assert.equal(hit.selector, '#checkout');
        assert.equal(hit.component, 'Checkout');
        assert.equal(hit.source, 'src/Order.tsx:43');
        assert.equal(hit.w, 0.5);
        assert.ok(hit.png?.startsWith('iVBOR'));
        assert.equal(
          await host.inspectPoint('other', 'a', 0.2, 0.2, true),
          null
        );
        assert.equal(await host.inspectPoint('ws', 'a', NaN, 0, true), null);
        await wc.executeJavaScript(`for(let n=0;n<2;n++)console.error("sample error", "Bearer PRIVATE");
 fetch('/failed?token=PRIVATE',{method:'POST',body:JSON.stringify({quantity:1,sessionToken:'PRIVATE'})}).then(r=>r.text())`);
        await new Promise((r) => setTimeout(r, 280));
        const rows = host.browserIssues('ws', 'a');
        assert.equal(
          rows.find((row) => row.title.includes('sample error'))?.count,
          2
        );
        assert.ok(
          rows.some(
            (row) =>
              row.title.includes('422 POST') &&
              row.detail.includes('quantity') &&
              row.response?.includes('MISSING_FIELD')
          ),
          JSON.stringify(rows)
        );
        assert.ok(!JSON.stringify(rows).includes('PRIVATE'));
        assert.deepEqual(host.browserIssues('ws', 'b'), []);
        host.clearBrowserIssues('ws', 'a', 'console');
        assert.equal(
          host.browserIssues('ws', 'a').some((row) => row.kind === 'console'),
          false
        );
        assert.equal(
          host.browserIssues('ws', 'a').some((row) => row.kind === 'network'),
          true
        );
        await wc.executeJavaScript(
          'checkout.innerHTML="<input type=password>";true'
        );
        assert.ok(!(await pick()).png);
        await wc.loadURL(origin + '/next');
        assert.deepEqual(host.browserIssues('ws', 'a'), []);
        await wc.executeJavaScript('console.error("after-nav"); true');
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(host.browserIssues('ws', 'a').length, 1);
        host.clearBrowserIssues('ws', 'a');
        assert.deepEqual(host.browserIssues('ws', 'a'), []);
        console.log('Electron feedback passed');
      } finally {
        host.stop();
        win.destroy();
        server.close();
      }
    })
    .then(() => app.exit(0))
    .catch((err) => {
      console.error(err);
      app.exit(1);
    });
}
