// Run with Electron and a disposable --user-data-dir.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { buildSync } = require('esbuild');
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/plan-mockup.ts')],
  platform: 'node',
  bundle: true,
  external: ['electron'],
  write: false,
});
const mod = { exports: {} };
new Function('module', 'require', bundle.outputFiles[0].text)(mod, require);
const { openPlanMockup, closeFocusedPlanMockup } = mod.exports;
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await wait(30);
  }
  throw Error(String(check));
}
app
  .whenReady()
  .then(async () => {
    const owner = new BrowserWindow({ show: false });
    const preview = {
      issue: 'test',
      title: 'Mockup · Test · Bản 1',
      vi: true,
      revision: 'rev',
      notes: '<b>Notes</b>',
      html: `<script>document.body || document.write('<body>');document.body.textContent = typeof require + '/' + typeof window.hivekanbanDesktop;window.open('https://example.invalid')</script>`,
    };
    await openPlanMockup(owner, preview);
    const windows = () =>
      BrowserWindow.getAllWindows().filter((w) => w !== owner);
    const win = windows()[0];
    const contents = win.webContents;
    const run = (expr) => contents.executeJavaScript(expr);
    await until(() => contents.mainFrame.frames[0]?.url === 'about:srcdoc');
    const frame = contents.mainFrame.frames[0];
    await until(
      async () =>
        (await frame.executeJavaScript('document.body?.textContent')) ===
        'undefined/undefined'
    );
    assert.equal(
      await run("document.querySelector('iframe').sandbox.value"),
      'allow-scripts'
    );
    assert.equal(
      await run("document.querySelector('iframe').contentDocument"),
      null
    );
    assert.equal(await run('button.click(); notes.textContent'), preview.notes);
    assert.equal(await run('notes.childElementCount'), 0);
    await openPlanMockup(owner, preview);
    assert.deepEqual(windows(), [win]);
    assert.equal(await run('notes.hidden'), false);
    await openPlanMockup(owner, { ...preview, revision: 'rev2' });
    assert.equal(windows().length, 2);
    win.focus();
    const escape = () =>
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    escape();
    await until(() => run('notes.hidden'));
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    escape();
    await until(() => win.isDestroyed());
    const other = windows()[0];
    const loaded = new Promise((resolve) =>
      other.webContents.once('did-finish-load', resolve)
    );
    other.reload();
    await loaded;
    await until(
      () => other.webContents.mainFrame.frames[0]?.url === 'about:srcdoc'
    );
    other.focus();
    await until(() => other.isFocused());
    assert.equal(closeFocusedPlanMockup(), true);
    await until(() => other.isDestroyed());
    assert.equal(owner.isDestroyed(), false);
    await openPlanMockup(owner, preview);
    owner.destroy();
    assert.equal(windows().length, 0);
    console.log('Plan mockup passed');
    app.exit(0);
  })
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
