import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  access,
  symlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

const { outputFiles } = await build({
  entryPoints: ['src/extensions.ts'],
  write: false,
  format: 'cjs',
  platform: 'node',
});
const mod = { exports: {} };
new Function('require', 'module', outputFiles[0].text)(
  createRequire(import.meta.url),
  mod
);
const { ExtensionManager, releaseDigest } = mod.exports;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hiveworld-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'release'),
    root = join(dir, 'installed'),
    key = join(dir, 'publisher.pem');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  await writeFile(key, publicKey.export({ format: 'pem', type: 'spki' }));
  await mkdir(join(source, 'assets'), { recursive: true });
  const js = 'assets/index-test.js';
  await writeFile(
    join(source, 'index.html'),
    '<script src="/' + js + '"></script>'
  );
  async function publish(version, api = 1) {
    await writeFile(join(source, js), version);
    await writeFile(
      join(source, 'hiveworld.json'),
      JSON.stringify({ version, api })
    );
    await writeFile(
      join(source, 'hiveworld.sig'),
      sign(null, Buffer.from(await releaseDigest(source)), privateKey)
    );
  }
  const create = () => new ExtensionManager(root, source, key);
  await publish('1.0.0');
  return { source, create, publish, js, manager: create() };
}
test('install, restart, disable, enable and uninstall preserve the source', async (t) => {
  const { create, manager, source, js } = await fixture(t);
  await assert.rejects(manager.launchPath());
  assert.equal((await manager.change('install')).enabled, true);
  const installed = await create().launchPath();
  await manager.change('disable');
  await assert.rejects(create().launchPath());
  await manager.change('enable');
  await rm(join(installed, js));
  assert.equal((await manager.status()).broken, true);
  await manager.change('install');
  assert.equal(await manager.launchPath(), installed);
  await manager.change('uninstall');
  await assert.rejects(access(installed));
  await access(join(source, js));
});
test('updates keep disabled state, retain rollback and reject duplicate mutations', async (t) => {
  const { manager, publish } = await fixture(t);
  const first = manager.change('install');
  await assert.rejects(manager.change('disable'), /busy/);
  await first;
  await manager.change('disable');
  await publish('1.10.0');
  const next = await manager.change('install');
  assert.equal(next.enabled, false);
  assert.equal(next.previous, '1.0.0');
  await publish('1.9.0');
  await assert.rejects(manager.change('install'), /newer/);
  assert.equal((await manager.change('rollback')).version, '1.0.0');
  assert.equal((await manager.change('rollback')).version, '1.10.0');
});
test('reject unsigned, tampered, linked and incompatible builds without replacing the working version', async (t) => {
  const { manager, source, js, publish } = await fixture(t);
  await manager.change('install');
  const good = await manager.launchPath();
  await publish('2.0.0', 2);
  await assert.rejects(manager.change('install'), /Incompatible/);
  await publish('2.0.0');
  await writeFile(join(source, js), 'unexpected');
  await assert.rejects(manager.change('install'), /signature/);
  await rm(join(source, 'hiveworld.sig'));
  await assert.rejects(manager.change('install'));
  await symlink(join(source, js), join(source, 'linked'));
  await assert.rejects(manager.change('install'), /entry/);
  assert.equal(await manager.launchPath(), good);
  await writeFile(join(good, js), 'changed');
  await assert.rejects(manager.launchPath());
  assert.equal((await manager.status(true)).enabled, false);
  await assert.rejects(manager.change('unexpected'));
});
