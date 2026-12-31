// This process lives outside the test driver's process group. Only the child
// we spawned and our own freshly allocated profile are cleanup targets.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let browser;
let profile;
let lease;
let stopping = false;
let timer;
let finished = false;

async function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  lease?.destroy();
  if (error) console.error(error.message);
  if (profile) {
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    } catch (err) {
      console.error('Could not remove temporary Chrome profile', err.message);
      process.exitCode = 1;
    }
  }
  if (process.connected) process.disconnect();
}

function stop() {
  if (stopping || finished) return;
  stopping = true;
  if (!browser) return void finish();
  browser.kill('SIGTERM');
  timer = setTimeout(() => {
    if (!finished) browser.kill('SIGKILL');
  }, 3000);
}

process.on('disconnect', stop);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
process.once('message', ({ chrome, args }) => {
  function start() {
    if (stopping || finished || !process.connected) return stop();
    try {
      profile = mkdtempSync(join(tmpdir(), 'hivekanban-cdp-'));
      browser = spawn(chrome, [`--user-data-dir=${profile}`, ...args], {
        cwd: tmpdir(),
        stdio: 'ignore',
      });
      browser.once('exit', () => finish());
      browser.on('error', (err) => {
        if (!browser.pid) void finish(err);
        else console.error(err.message);
      });
      browser.once('spawn', () => {
        if (process.connected)
          process.send(profile, (err) => {
            if (err) stop();
          });
      });
    } catch (err) {
      void finish(err);
    }
  }
  const socket = process.env.HIVEKANBAN_RUN_SOCKET;
  if (socket) {
    lease = connect(socket, start);
    lease.on('error', stop);
    lease.on('close', stop);
  } else start();
});
if (!process.connected) stop();
