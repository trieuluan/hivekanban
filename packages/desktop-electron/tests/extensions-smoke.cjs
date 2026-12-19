// Run only against a test backend, with a new --user-data-dir and HIVEWORLD_DIR.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
assert.equal(process.env.ELECTRON_DEV, '1');
const profile = app.commandLine.getSwitchValue('user-data-dir');
assert.ok(profile && process.env.HIVEWORLD_DIR && process.env.FRONTEND_PORT);
const root = path.join(profile, 'extensions', 'hiveworld');
assert.ok(!fs.existsSync(root), 'Use an empty profile');
const wait = async (fn) => {
  for (let i = 0; i < 160; i++) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error('Timeout ' + fn.toString().slice(0, 140));
};
const all = () => BrowserWindow.getAllWindows();
app.once('browser-window-created', (_, win) => {
  const c = win.webContents;
  c.setBackgroundThrottling(false);
  const evaluate = (src) => c.executeJavaScript(src);
  const button = (label) =>
    "[...document.querySelectorAll('button')].findLast(b=>b.textContent.trim().match(" +
    label +
    '))';
  const orbit = () => evaluate('!!' + button('/^Orbit$/'));
  const see = async (expected) =>
    wait(async () => (await orbit()) === expected);
  const settings = async () => {
    for (const label of [
      '/^Settings$|^Cài đặt$/',
      '/^Tiện ích ứng dụng$|^Desktop Extensions$/',
    ]) {
      const b = button(label);
      await wait(() => evaluate('!!' + b + ' && !' + b + '.disabled'));
      await evaluate(b + '.click()');
    }
    await wait(() =>
      evaluate("!!document.querySelector('[data-testid=extension-manager]')")
    );
  };
  const action = async (name) => {
    const sel = 'document.querySelector("[data-action=' + name + ']")';
    console.log('action', name);
    await wait(() =>
      evaluate('!!' + sel + ' && !' + sel + '.matches(":disabled")')
    );
    await evaluate(sel + '.click()');
  };
  const status = () =>
    evaluate('window.hivedeckDesktop.desktopExtensions.status()');
  const denied = async () =>
    assert.rejects(
      evaluate("window.hivedeckDesktop.openHiveWorld('/operations/orbit')")
    );
  c.once('did-finish-load', async () => {
    try {
      await settings();
      await see(false);
      await denied();
      await action('install');
      await see(true);
      assert.ok((await status()).enabled);
      await c.loadURL('http://localhost:' + process.env.FRONTEND_PORT + '/');
      await see(true);
      await evaluate(button('/^Orbit$/') + '.click()');
      await wait(() => all().length === 2);
      const game = all().find((w) => w !== win);
      game.webContents.setBackgroundThrottling(false);
      await wait(() =>
        game.webContents.executeJavaScript(
          "!!document.querySelector('.orbit-shell')"
        )
      );
      console.log('real window loaded');
      game.close();
      await wait(() => all().length === 1);
      await c.loadURL('http://localhost:' + process.env.FRONTEND_PORT + '/');
      await settings();
      await action('toggle');
      await see(false);
      await denied();
      assert.equal((await status()).enabled, false);
      await c.loadURL('http://localhost:' + process.env.FRONTEND_PORT + '/');
      await settings();
      await see(false);
      await action('toggle');
      await see(true);
      await action('open');
      await wait(() => all().length === 2);
      const second = all().find((w) => w !== win);
      await wait(() =>
        second.webContents.executeJavaScript(
          "!!document.querySelector('.orbit-shell')"
        )
      );
      await assert.rejects(
        evaluate("window.hivedeckDesktop.desktopExtensions.change('uninstall')")
      );
      second.close();
      await wait(() => all().length === 1);
      assert.ok((await status()).enabled);
      await action('uninstall');
      await action('confirm');
      await see(false);
      assert.equal(fs.existsSync(root), false);
      assert.ok(
        fs.existsSync(path.join(process.env.HIVEWORLD_DIR, 'hiveworld.json'))
      );
      await denied();
      console.log('PASS extension lifecycle');
      app.exit(0);
    } catch (e) {
      console.error(e.message);
      console.log(await evaluate('document.body.innerText.slice(-430)'));
      app.exit(1);
    }
  });
});
setTimeout(() => app.exit(2), 100000);
require('../dist/main.cjs');
