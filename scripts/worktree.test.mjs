import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  existsSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { check, run } from './worktree.mjs';

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hive-pnpm-test-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'main'),
    other = join(base, 'topic with spaces');
  mkdirSync(root);
  return { root, other };
}
function link(src, dest) {
  mkdirSync(join(dest, '..'), { recursive: true });
  symlinkSync(src, dest, 'dir');
}
test('accepts private hoisted packages and rejects the same links after loss of their targets', (t) => {
  const { root } = fixture(t);
  const pkg = join(root, 'node_modules/.pnpm/pkg/node_modules/@scope/pkg');
  mkdirSync(pkg, { recursive: true });
  link(pkg, join(root, 'node_modules/.pnpm/node_modules/@scope/pkg'));
  check(root);
  rmSync(pkg, { recursive: true });
  assert.throws(() => check(root), /Broken/);
});
test('setup refuses shared module directories before pnpm can mutate them', (t) => {
  for (const dir of [
    'node_modules',
    'node_modules/.pnpm',
    'node_modules/.pnpm/node_modules',
    'packages/web/node_modules',
  ]) {
    const { root, other } = fixture(t);
    mkdirSync(other);
    link(other, join(root, dir));
    assert.throws(() => run(root, ['setup']), /Refusing shared/);
  }
});
test('protects the retained checkout and respects Git dirty worktree checks', (t) => {
  const { root, other } = fixture(t);
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'initial',
  );
  git('worktree', 'add', '-b', 'feature', other);
  const linkPath = join(root, 'node_modules/.pnpm/node_modules/@scope/pkg');
  const pkg = join(other, 'node_modules/.pnpm/pkg/node_modules/@scope/pkg');
  mkdirSync(pkg, { recursive: true });
  link(pkg, linkPath);
  assert.throws(() => run(root, ['remove', other]), /cross-worktree/);
  assert(existsSync(pkg));
  unlinkSync(linkPath);
  writeFileSync(join(other, 'edit.txt'), 'uncommitted');
  assert.throws(() => run(root, ['remove', other]));
  assert(existsSync(join(other, 'edit.txt')));
  rmSync(join(other, 'edit.txt'));
  run(root, ['remove', other]);
  assert(!existsSync(other));
  check(root);
});

test('a nested worktree cannot be removed while its parent depends on it', (t) => {
  const { root } = fixture(t);
  const nested = join(root, '.worktrees', 'topic');
  mkdirSync(nested, { recursive: true });
  link(nested, join(root, 'node_modules/example'));
  assert.throws(() => check(root, nested), /cross-worktree/);
});

test('removal checks transitive dependencies inside virtual store entries', (t) => {
  const { root, other } = fixture(t);
  mkdirSync(other);
  link(other, join(root, 'node_modules/.pnpm/tool@1/node_modules/@scope/lib'));
  assert.throws(() => check(root, other), /cross-worktree/);
});
