import { modeFor, selectIdentity } from '../computer-build.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

test('isolation and distribution choose distinct targets', () => {
  assert.equal(modeFor({}, false, false), 'dev');
  assert.equal(modeFor({}, false, true), 'test');
  for (const env of [
    { CI: 'true' },
    { HIVEKANBAN_ISOLATION_ACTIVE: '1' },
    { VK_WORKSPACE_ID: 'x' },
    { NODE_ENV: 'test' },
    { HIVEKANBAN_ISOLATED: 'yes' },
  ]) {
    assert.equal(modeFor(env, false, false), 'test');
    assert.equal(modeFor(env, true, true), 'release');
  }
});
test('only accept one valid Apple Development identity and never silently switch', () => {
  const a = 'A'.repeat(40),
    b = 'B'.repeat(40);
  const first = '  1) ' + a + ' "Apple Development: First (A)"';
  const both = first + '\n  2) ' + b + ' "Apple Development: Second (B)"';
  assert.equal(selectIdentity(first), a);
  assert.equal(selectIdentity(both, b.toLowerCase()), b);
  assert.equal(selectIdentity(both, 'Apple Development: First (A)'), a);
  assert.throws(() => selectIdentity(first, b));
  assert.throws(() => selectIdentity(both));
  assert.throws(() => selectIdentity(''));
  assert.throws(() =>
    selectIdentity(
      first.replace('Apple Development', 'Developer ID Application'),
      a
    )
  );
});
