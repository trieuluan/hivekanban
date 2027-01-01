import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('./electron-dev.sh', import.meta.url));

test('Electron isolates app build flags and preserves launcher arguments', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'electron-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  writeFileSync(
    join(cwd, 'scripts/dev-isolated.sh'),
    `node -e 'console.log(JSON.stringify({env: process.env, args: process.argv.slice(1)}))' -- "$@"`
  );
  writeFileSync(
    join(cwd, '.env'),
    'RUSTC_WRAPPER=""\nRUSTFLAGS="--cfg app"\nCARGO_CACHE_RUSTC_INFO=1\nBACKEND_PORT=3900\n'
  );
  for (const wrapper of [undefined, '', '/tool path/wrapper']) {
    const { env, args } = JSON.parse(
      execFileSync('bash', [launcher, '--nowatch'], {
        cwd,
        env: {
          PATH: process.env.PATH,
          RUSTFLAGS: '',
          CARGO_TARGET_DIR: '/caller',
          RUSTC_WRAPPER: wrapper,
        },
        encoding: 'utf8',
      })
    );
    assert.equal(args.at(-1), '--nowatch');
    assert.equal(env.BACKEND_PORT, '3900');
    assert.equal(env.RUSTFLAGS, '--cfg app');
    assert.equal(env.HIVEKANBAN_DEV_RESTORE_RUSTFLAGS, 'x');
    assert.equal(env.RUSTC_WRAPPER, '');
    assert.equal(env.CARGO_CACHE_RUSTC_INFO, '1');
    assert.equal(env.HIVEKANBAN_DEV_RESTORE_CARGO_CACHE_RUSTC_INFO, '');
    assert.equal(
      env.HIVEKANBAN_DEV_RESTORE_RUSTC_WRAPPER,
      wrapper === undefined ? '' : wrapper ? 'x' + wrapper : undefined
    );
    assert.equal(env.CARGO_TARGET_DIR, '/caller');
    assert.equal(env.HIVEKANBAN_DEV_RESTORE_CARGO_TARGET_DIR, undefined);
    assert.equal(env.HIVEKANBAN_DEV_RESTORE_BACKEND_PORT, undefined);
  }
});
