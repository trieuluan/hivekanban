// Run in a disposable Electron profile on macOS. The production guide and
// preload run in real windows. Only permission state and Settings are simulated.
const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const wait = require('node:timers/promises').setTimeout;
app.on('window-all-closed', () => {});
app.setActivationPolicy('accessory');
const dir = path.resolve(__dirname, '../dist');
const build = path.join(dir, 'permission-test.cjs');
require('esbuild').buildSync({
  entryPoints: [path.resolve(__dirname, '../src/permission-guide.ts')],
  bundle: true,
  platform: 'node',
  external: ['electron'],
  outfile: build,
});
const { PermissionGuide, helperBundle } = require(build);
fs.unlinkSync(build);
const binary = path.join(dir, 'computer-test', 'hive-computer-use');
const bundle = path.join(
  dir,
  'computer-test',
  'HiveKanban Computer Use Test.app'
);
assert.equal(helperBundle(binary), bundle);
const packaged = '/Applications/HiveKanban.app/Contents/Resources/bin';
assert.equal(
  helperBundle(path.join(packaged, 'hive-computer-use')),
  path.join(packaged, 'HiveKanban Computer Use.app')
);
const urls = [];
let revealed;
shell.openExternal = async (url) => urls.push(url);
shell.showItemInFolder = (file) => {
  revealed = file;
};
const status = { capture: false, accessibility: false };
const requests = [];
const guide = new PermissionGuide({
  binary,
  permissions: async (kind) => {
    if (kind) requests.push(kind);
    return { ...status };
  },
});
app
  .whenReady()
  .then(async () => {
    const history = path.join(
      app.getPath('userData'),
      path.basename(bundle) + '.permissions.json'
    );
    fs.writeFileSync(
      history,
      JSON.stringify({ capture: 'previous-signature' })
    );
    console.log({ bundle, packaged: app.isPackaged });
    await assert.rejects(guide.open('other', true));
    await guide.open('capture', true);
    const win = BrowserWindow.getAllWindows()[0];
    const js = (code) => win.webContents.executeJavaScript(code);
    const click = (id) =>
      js('document.getElementById(' + JSON.stringify(id) + ').click()');
    await wait(450);
    assert.ok(win.isAlwaysOnTop());
    assert.match(
      await js('document.querySelector("#hint").innerText'),
      /Chữ ký đã thay đổi/
    );
    assert.equal(
      await js(
        'document.querySelector("#name").scrollWidth <= document.querySelector("#name").clientWidth'
      ),
      true
    );
    assert.equal(
      await js('document.querySelector("#name").textContent'),
      path.basename(bundle)
    );
    assert.equal(
      await js('document.querySelector("#icon").naturalWidth>0'),
      true
    );
    assert.equal(await js('document.body.scrollHeight<=innerHeight'), true);
    assert.deepEqual(requests, []);
    await click('request');
    await wait(150);
    assert.deepEqual(requests, ['capture']);
    await click('finder');
    await wait(100);
    assert.equal(revealed, bundle);
    await click('accessibility');
    await wait(200);
    assert.deepEqual(
      urls.map((x) => x.split('?')[1]),
      ['Privacy_ScreenCapture', 'Privacy_Accessibility']
    );
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    assert.match(
      await js('document.querySelector("h1").textContent'),
      /Trợ năng/
    );
    if (Number(process.getSystemVersion().split('.')[0]) >= 27)
      assert.match(
        await js('document.querySelector("#description").innerText'),
        /Protection Override|Device Control/
      );
    assert.equal(await js('document.body.scrollHeight<=innerHeight'), true);
    const override = (
      await js('document.querySelector("#description").innerText')
    ).includes('Protection Override');
    if (override) {
      assert.match(
        await js('document.querySelector("#hint").innerText'),
        /Choose App….*HiveKanban Computer Use Test.*Override System Protections.*−/
      );
      assert.equal(await js('document.querySelector("#tile").hidden'), true);
    }
    assert.match(
      await js('document.querySelector("#description").innerText'),
      /mọi ứng dụng/
    );
    await click('request');
    await wait(150);
    assert.deepEqual(requests, ['capture', 'accessibility']);
    if (override) {
      assert.match(
        await js('document.querySelector("#hint").innerText'),
        /Override System Protections/
      );
      assert.doesNotMatch(
        await js('document.body.innerText'),
        /Choose Apps|Ask First/
      );
    }
    status.accessibility = true;
    await click('refresh');
    await wait(180);
    assert.equal(await js('document.querySelector("#tile").hidden'), true);
    if (override)
      assert.match(
        await js('document.querySelector("#hint").innerText'),
        /Đã cấp quyền/
      );
    await click('next');
    await wait(200);
    assert.match(
      await js('document.querySelector("h1").textContent'),
      /Ghi màn hình/
    );

    status.capture = true;
    await wait(2100);
    assert.equal(
      await js('document.querySelector("#progress").innerText'),
      '2/2 quyền'
    );
    assert.notEqual(
      JSON.parse(fs.readFileSync(history, 'utf8')).capture,
      'previous-signature'
    );
    await click('close');
    await wait(150);
    assert(win.isDestroyed());
    status.accessibility = false;
    await guide.open('accessibility', false);
    await wait(150);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    if (override) {
      const english = BrowserWindow.getAllWindows()[0].webContents;
      await wait(300);
      assert.match(
        await english.executeJavaScript('document.body.innerText'),
        /all apps/
      );
      assert.match(
        await english.executeJavaScript(
          'document.querySelector("#hint").innerText'
        ),
        /Override System Protections.*−/
      );
      assert.equal(
        await english.executeJavaScript(
          'document.body.scrollHeight<=innerHeight'
        ),
        true
      );
    }
    guide.dispose();
    console.log('PASS panes, Finder, permissions, lifecycle');
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
setTimeout(() => app.exit(2), 25000);
