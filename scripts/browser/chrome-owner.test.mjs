import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

const cdp = new URL('./cdp.mjs', import.meta.url).href;
const code = `
  import { launch } from '${cdp}';
  const { page, close } = await launch();
  process.on('message', async (op) => {
    if (op === 'close') {
      await close();
      process.disconnect();
    } else process.send(await page.evaluate('++window.count'));
  });
  process.send(await page.evaluate('window.count = 1'));
`;

async function waitFor(predicate) {
  for (let i = 0; i < 160; ++i) {
    if (predicate()) return;
    await delay(75);
  }
  assert.fail('Timed out waiting for Chrome cleanup');
}

// Opt-in: needs a real local Chrome. No navigation or network login.
test(
  'a driver crash and a lost run lease only close their own Chrome',
  {
    skip: process.platform === 'win32' || !process.env.HIVE_TEST_CHROME,
    timeout: 60000,
  },
  async (t) => {
    async function launch(id) {
      const dir = mkdtempSync(join(tmpdir(), 'cdp-' + id + '-'));
      const path = join(dir, 'lease');
      const server = createServer();
      server.listen(path);
      await once(server, 'listening');
      const connection = once(server, 'connection');
      const child = spawn(
        process.execPath,
        ['--input-type=module', '-e', code],
        {
          cwd: process.env.HIVE_TEST_CWD || process.cwd(),
          env: { ...process.env, TMPDIR: dir, HIVEKANBAN_RUN_SOCKET: path },
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        }
      );
      const exited = once(child, 'exit');
      const profile = () =>
        readdirSync(dir).some((name) => name.startsWith('hivekanban-cdp-'));
      t.after(async () => {
        if (child.exitCode === null && !child.signalCode) child.kill();
        server.close();
        await waitFor(() => !profile());
        rmSync(dir, { recursive: true, force: true });
      });
      assert.equal(
        (await Promise.race([once(child, 'message'), exited]))[0],
        1
      );
      assert.ok(profile() && existsSync(path));
      const [lease] = await connection;
      return { child, lease, profile, exited };
    }

    const a = await launch('a');
    const b = await launch('b');
    a.child.kill('SIGKILL');
    await a.exited;
    await waitFor(() => !a.profile());
    assert.ok(b.profile());
    b.child.send('probe');
    assert.equal((await once(b.child, 'message'))[0], 2);
    b.lease.destroy();
    await waitFor(() => !b.profile());
    const c = await launch('c');
    c.child.send('close');
    assert.equal((await c.exited)[0], 0);
    assert.ok(!c.profile());
  }
);

test(
  'a stale execution socket prevents launch without leaving a profile',
  {
    skip: process.platform === 'win32',
    timeout: 10000,
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cdp-stale-'));
    try {
      const driver = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import {launch} from '${cdp}';
      try { await launch(); process.exitCode = 2; }
      catch (error) { if (!error.message.includes('supervisor exited')) throw error; }
    `,
        ],
        {
          env: {
            ...process.env,
            TMPDIR: dir,
            CHROME_PATH: process.execPath,
            HIVEKANBAN_RUN_SOCKET: join(dir, 'missing'),
          },
          stdio: 'inherit',
        }
      );
      assert.equal((await once(driver, 'exit'))[0], 0);
      assert.deepEqual(readdirSync(dir), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
