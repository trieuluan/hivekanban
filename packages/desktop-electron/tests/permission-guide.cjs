// Run in a disposable Electron profile on macOS. The production guide and
// preload run in real windows. Only permission state and Settings are simulated.
const { app, BrowserWindow, shell, clipboard } = require('electron');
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
let copied;
clipboard.writeText = (value) => {
  copied = value;
};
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
    assert.deepEqual(requests, ['capture']);
    assert.equal(await js('document.querySelector("[draggable=true]")'), null);
    await click('copy');
    await wait(100);
    assert.equal(copied, bundle);
    assert.equal(
      await js('document.querySelector("#copy").innerText'),
      'Đã sao chép'
    );
    status.capture = true;
    await click('refresh');
    await wait(350);
    assert.equal(revealed, bundle);
    assert.deepEqual(
      urls.map((x) => x.split('?')[1]),
      ['Privacy_ScreenCapture', 'Privacy_Accessibility']
    );
    assert.match(
      await js('document.querySelector("h1").innerText'),
      /Trợ năng/
    );
    assert.equal(
      await js('document.querySelector("#request").innerText'),
      'Mở cài đặt'
    );
    assert.equal(await js('document.body.scrollHeight<=innerHeight'), true);
    const override = (
      await js('document.querySelector("#description").innerText')
    ).includes('Protection Override');
    if (override)
      assert.match(
        await js('document.querySelector("#hint").innerText'),
        /Choose App….*⌘⇧G.*Override System Protections/s
      );
    await click('request');
    await wait(150);
    assert.equal(urls.at(-1).split('?')[1], 'Privacy_Accessibility');
    assert.deepEqual(requests, ['capture']);
    status.accessibility = true;
    await click('refresh');
    await wait(250);
    assert.equal(
      await js('document.querySelector("#progress").innerText'),
      '2/2 quyền'
    );
    assert.notEqual(
      JSON.parse(fs.readFileSync(history, 'utf8')).capture,
      'previous-signature'
    );
    await wait(1400);
    assert(win.isDestroyed());
    status.capture = status.accessibility = false;
    await guide.open('accessibility', false);
    await wait(400);
    const english = BrowserWindow.getAllWindows()[0].webContents;
    assert.match(
      await english.executeJavaScript('document.body.innerText'),
      /Copy path/
    );
    assert.equal(
      await english.executeJavaScript(
        'document.body.scrollHeight<=innerHeight'
      ),
      true
    );
    status.accessibility = true;
    await wait(2200);
    assert.match(
      await english.executeJavaScript('document.querySelector("h1").innerText'),
      /Screen Recording/
    );
    assert.deepEqual(requests, ['capture']);
    await english.executeJavaScript(
      'document.querySelector("#request").click()'
    );
    await wait(250);
    assert.deepEqual(requests, ['capture', 'capture']);
    await english.executeJavaScript(
      'document.querySelector("#request").click()'
    );
    await wait(100);
    assert.deepEqual(requests, ['capture', 'capture']);
    assert.ok(urls.at(-1).endsWith('Privacy_ScreenCapture'));
    guide.dispose();

    // Late completion of a screen prompt must respect navigation and closure.
    let finish;
    const slow = new PermissionGuide({
      binary,
      permissions: (kind) =>
        kind
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : Promise.resolve({ ...status }),
    });
    await slow.open('capture', true);
    await slow.open('accessibility', true);
    const count = urls.length;
    finish({ accessibility: false, capture: true });
    await wait(250);
    assert.equal(urls.length, count);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    slow.dispose();
    await slow.open('capture', true);
    slow.dispose();
    finish({ accessibility: false, capture: true });
    await wait(100);
    assert.equal(BrowserWindow.getAllWindows().length, 0);
    console.log('PASS panes, Finder, permissions, lifecycle');
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
setTimeout(() => app.exit(2), 25000);
