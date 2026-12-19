import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { outputFiles } = await build({
  entryPoints: ['src/companion.ts'],
  write: false,
  platform: 'node',
  format: 'cjs',
});
const module = { exports: {} };
new Function('require', 'module', outputFiles[0].text)(
  (id) => (id === 'electron' ? {} : require(id)),
  module
);
const { companionRoute, companionSession } = module.exports;
test('launcher accepts only the Orbit route with supported parameters', () => {
  const id = '7fdc0220-d037-4f39-92a8-9f418fd4738e';
  const route = '/operations/orbit?id=' + id + '&run=demo';
  assert.equal(companionRoute(route + '&agent=wrong'), route);
  for (const value of [
    null,
    '//localhost/operations/orbit',
    'https://example.org/operations/orbit',
    '/operations/orbit?id=bad',
    '/api/workspaces',
    '/operations/orbit?id=' + 'a'.repeat(600),
  ])
    assert.throws(() => companionRoute(value));
});
test('missing game never falls back to the launcher as the game', () => {
  assert.throws(
    () => companionSession('missing-release', 'http://localhost'),
    /ENOENT/
  );
});
