// Run one foreground service under the execution's existing lifetime socket.
// Only the readiness probe stays attached to the agent's command session.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { get } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

function endpoint(raw) {
  const url = new URL(raw);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    !Number(url.port) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Expected a local HTTP readiness URL with an explicit port'
    );
  return url;
}

// Reject a listener already running before spawn, including an IPv6 Vite
// server on a port that was free on the IPv4 loopback interface.
async function checkFree(url) {
  const hosts =
    url.hostname === 'localhost'
      ? ['::1', '127.0.0.1']
      : [url.hostname.replace(/[\[\]]/g, '')];
  for (const host of hosts) {
    await new Promise((resolve, reject) => {
      const socket = createConnection({ host, port: Number(url.port) });
      const timer = setTimeout(
        () => socket.destroy(new Error('Port check timed out')),
        1500
      );
      socket.once('close', () => clearTimeout(timer));
      socket.once('connect', () => {
        socket.destroy();
        reject(new Error('Port already in use: ' + url.port));
      });
      socket.once('error', (e) => {
        if (
          e.code === 'ECONNREFUSED' ||
          (host === '::1' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(e.code))
        )
          resolve();
        else reject(e);
      });
    });
  }
}

function healthy(url, signal) {
  return new Promise((resolve) => {
    // Do not follow redirects. A connection that sends headers and stalls
    // must also respect the deadline. Never collect arbitrary response bodies.
    const req = get(
      url,
      {
        agent: false,
        signal,
        // Never use an external DNS result for a local probe.
        lookup: (_host, options, cb) => {
          if (options.all)
            cb(null, [
              { address: '::1', family: 6 },
              { address: '127.0.0.1', family: 4 },
            ]);
          else cb(null, '127.0.0.1', 4);
        },
      },
      (res) => {
        res.on('error', () => resolve(false));
        res.on('end', () =>
          resolve(res.complete && res.statusCode >= 200 && res.statusCode < 300)
        );
        res.resume();
      }
    );
    req.on('error', () => resolve(false));
    const timer = setTimeout(
      () => req.destroy(new Error('Probe timed out')),
      2000
    );
    req.once('close', () => clearTimeout(timer));
  });
}

// Match the backend wake guard. Neither a suspended monotonic clock nor a
// long scheduling gap should consume the remaining startup budget.
export function budget(ms, clock = () => [performance.now(), Date.now()]) {
  let [prev, wall] = clock();
  return () => {
    const [now, date] = clock();
    const elapsed = now - prev;
    if (
      elapsed >= 30000 ||
      date - wall >= 30000 ||
      date - wall - elapsed > 2000
    )
      ms = Math.max(ms, 120000);
    else ms -= Math.max(0, elapsed);
    prev = now;
    wall = date;
    return ms;
  };
}

async function main(args) {
  const sep = args.indexOf('--');
  if (sep < 1 || sep > 8 || !args[sep + 1])
    throw new Error('Usage: qa-server.mjs URL [URL ...] -- command [args ...]');
  const urls = args.slice(0, sep).map(endpoint);
  const {
    HIVEKANBAN_RUN_SUPERVISOR: supervisor,
    HIVEKANBAN_RUN_SOCKET: socket,
    HIVEKANBAN_TEMP_DIR: temp,
    HIVEKANBAN_QA_TIMEOUT_MS: timeout = '1200000',
    ...env
  } = process.env;
  if (!supervisor || !temp || !socket || socket === '--detached-parent')
    throw new Error('A supervised crew execution is required');
  if (!Number.isSafeInteger(+timeout) || +timeout < 1 || +timeout > 1200000)
    throw new Error('QA timeout must be between 1 and 1200000 ms');
  await Promise.all(urls.map(checkFree));

  const logs = join(temp, 'logs');
  mkdirSync(logs, { recursive: true });
  const log = join(logs, 'qa-' + randomUUID() + '.log');
  const fd = openSync(log, 'wx', 0o600);
  let child;
  try {
    child = spawn(
      supervisor,
      ['--hivedeck-stdio-mcp', socket, ...args.slice(sep + 1)],
      {
        env: { ...env, HIVEKANBAN_TEMP_DIR: temp },
        stdio: ['ignore', fd, fd],
        detached: true,
      }
    );
  } finally {
    closeSync(fd);
  }

  const controller = new AbortController();
  const { signal } = controller;
  const fail = (err) => controller.abort(err);
  const cancel = () => fail(new Error('QA startup cancelled'));
  child.once('error', fail);
  child.once('exit', (code, sig) =>
    fail(new Error('Service exited before readiness (' + (sig ?? code) + ')'))
  );
  const signals = ['SIGINT', 'SIGHUP', 'SIGTERM'];
  for (const sig of signals) process.once(sig, cancel);
  const remaining = budget(+timeout);
  const timer = setInterval(
    () => {
      if (remaining() <= 0) fail(new Error('QA startup timed out'));
    },
    Math.min(250, +timeout)
  );
  const progress = setInterval(
    () => console.log('Waiting for HTTP readiness. Log: ' + log),
    15000
  );
  try {
    console.log('Starting isolated QA service. Log: ' + log);
    while (true) {
      const results = await Promise.all(
        urls.map((url) => healthy(url, signal))
      );
      signal.throwIfAborted();
      if (results.every(Boolean)) break;
      await delay(500, null, { signal });
    }
    console.log('QA ready: ' + urls.join(' ') + ' (owned by this execution)');
    child.unref();
  } catch (error) {
    // The supervisor owns the process group. Never signal a PID from disk
    // or a process found by inspecting an occupied port.
    if (child.pid && child.exitCode == null && child.signalCode == null)
      child.kill('SIGTERM');
    throw signal.reason ?? error;
  } finally {
    clearInterval(timer);
    clearInterval(progress);
    for (const sig of signals) process.off(sig, cancel);
  }
}

if (
  import.meta.main ??
  (process.argv[1] &&
    pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)
) {
  main(process.argv.slice(2)).catch((error) => {
    console.error('[qa-server]', error.message);
    process.exitCode = 1;
  });
}
