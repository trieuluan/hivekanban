// Run directly with Node: pnpm can change node_modules before a script starts.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  readlinkSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
function roots(repo) {
  return git(repo, 'worktree', 'list', '--porcelain', '-z')
    .split('\0')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice(9))
    .filter(existsSync)
    .map((p) => realpathSync(p));
}
function packages(root) {
  const dir = join(root, 'packages');
  return existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => join(dir, e.name))
    : [];
}
function* links(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, e.name);
    if (e.isSymbolicLink()) yield file;
    else if (e.isDirectory() && e.name.startsWith('@')) yield* links(file);
  }
}

export function check(root, removing) {
  root = realpathSync(root);
  const local = (dest) =>
    inside(root, dest) && (!removing || !inside(removing, dest));
  const modules = join(root, 'node_modules');
  const store = join(modules, '.pnpm');
  const hoisted = join(store, 'node_modules');
  const dirs = [
    modules,
    store,
    hoisted,
    ...packages(root).map((dir) => join(dir, 'node_modules')),
  ];
  for (const dir of dirs) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink()))
      throw Error('Refusing shared or invalid dependency directory: ' + dir);
  }
  // On removal also inspect the transitive links in each virtual store entry.
  // Keep the dev startup check limited to public and hoisted dependencies.
  if (removing && existsSync(store)) {
    for (const entry of readdirSync(store, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const dir = join(store, entry.name, 'node_modules');
      if (entry.isSymbolicLink())
        throw Error('Refusing shared virtual store entry: ' + entry.name);
      if (!entry.isDirectory()) continue;
      const stat = lstatSync(dir, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory())
        throw Error('Refusing shared or invalid dependency directory: ' + dir);
      if (stat) dirs.push(dir);
    }
  }
  for (const dir of dirs) {
    if (dir === store || !existsSync(dir)) continue;
    for (const link of links(dir)) {
      const dest = resolve(dirname(link), readlinkSync(link));
      if (!local(dest) || !existsSync(link) || !local(realpathSync(link))) {
        throw Error(
          'Broken or cross-worktree dependency: ' +
            link +
            ' -> ' +
            dest +
            '. Restore a private installation before continuing.',
        );
      }
    }
  }
}
function install(root) {
  check(root);
  execFileSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['install', '--frozen-lockfile'],
    { cwd: root, stdio: 'inherit' },
  );
  check(root);
}

export function run(repo, [action, path, branch, base = 'HEAD']) {
  repo = realpathSync(repo);
  if (action === 'check') return check(repo);
  if (action === 'setup') return install(repo);
  if (action === 'add' && path && branch) {
    check(repo);
    const target = resolve(repo, path);
    git(repo, 'worktree', 'add', '-b', branch, '--', target, base);
    // Never delete the new checkout on installation failure. Allow a setup retry.
    install(target);
    check(repo);
    return;
  }
  if (action === 'remove' && path) {
    const target = realpathSync(resolve(repo, path));
    const trees = roots(repo);
    if (target === repo || !trees.slice(1).includes(target))
      throw Error('Expected another registered linked worktree');
    const retained = trees.filter((tree) => tree !== target);
    if (retained.some((tree) => inside(target, tree)))
      throw Error('Worktree contains another registered checkout');
    for (const tree of retained) check(tree, target);
    git(repo, 'worktree', 'remove', '--', target);
    for (const tree of retained) check(tree, target);
    return;
  }
  throw Error(
    'Usage: node scripts/worktree.mjs check | setup | add PATH BRANCH [BASE] | remove PATH',
  );
}
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    run(
      resolve(dirname(fileURLToPath(import.meta.url)), '..'),
      process.argv.slice(2),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
