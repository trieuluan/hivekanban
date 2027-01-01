import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('legacy imports opt in per invocation and only for the root driver', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'legacy QA #'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const relative = 'scripts/browser/cdp.mjs';
  const script = join(cwd, 'check.mjs');
  writeFileSync(
    script,
    `
    import { launch } from './scripts/browser/cdp.mjs';
    import { launch as nested } from './other/scripts/browser/cdp.mjs';
    import { pathToFileURL } from 'node:url';
    import { resolve } from 'node:path';
    const dynamic = await import(pathToFileURL(resolve('scripts/browser/cdp.mjs')).href);
    console.log(typeof launch,launch===dynamic.launch,nested);
  `
  );
  for (const path of ['scripts/browser', 'other/scripts/browser']) {
    mkdirSync(join(cwd, path), { recursive: true });
    writeFileSync(join(cwd, path, 'cdp.mjs'), 'export const launch="old";');
  }
  function run(...args) {
    return execFileSync(process.execPath, [...args, script], {
      cwd,
      encoding: 'utf8',
    }).trim();
  }
  const compat = new URL('./compat.mjs', import.meta.url).href;
  assert.equal(run(), 'string true old');
  assert.equal(run('--import', compat), 'function true old');
  assert.equal(run(), 'string true old');
  rmSync(join(cwd, relative));
  assert.equal(run('--import', compat), 'function true old');
});
