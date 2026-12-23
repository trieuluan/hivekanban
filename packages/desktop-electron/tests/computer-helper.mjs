// macOS smoke test. Only probe existing rights, never request them.
import os from 'node:os';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const mode = process.argv[2] || 'test';
assert.ok(['test', 'dev', 'release'].includes(mode));
const dir = resolve(
  process.argv[3] ||
    (mode === 'dev'
      ? join(os.userInfo().homedir, 'Applications/HiveKanban Dev')
      : 'dist/computer-' + mode)
);
const suffix = mode === 'test' ? ' Test' : mode === 'dev' ? ' Dev' : '';
const launcher = join(dir, 'hive-computer-use');
const bundle = join(dir, 'HiveKanban Computer Use' + suffix + '.app');
await run('/usr/bin/codesign', ['--verify', '--strict', bundle]);
const { stdout } = await run('/usr/bin/plutil', [
  '-extract',
  'CFBundleIdentifier',
  'raw',
  join(bundle, 'Contents/Info.plist'),
]);
assert.equal(
  stdout.trim(),
  'dev.hivekanban.computer-use' + (mode === 'release' ? '' : '.' + mode)
);
const probe = async () => {
  const { stdout } = await run(launcher, ['--status'], { timeout: 8500 });
  const status = JSON.parse(stdout);
  assert.deepEqual(Object.keys(status).sort(), ['accessibility', 'capture']);
  for (const flag of Object.values(status))
    assert.equal(typeof flag, 'boolean');
  return status;
};
const [first, second] = await Promise.all([probe(), probe()]);
assert.deepEqual(first, second);
await assert.rejects(
  run(join(bundle, 'Contents/MacOS/HiveKanban Computer Use'), ['--status'], {
    timeout: 3000,
  }),
  { code: 1, stdout: '' }
);
console.log(
  'PASS signature, bundle ID, concurrent status, direct launch rejected',
  first
);
