import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const run = (cmd, ...args) =>
  execFileSync(cmd, args, {
    cwd: root,
    // Isolated dev redirects HOME. Only Apple's signing tools need the
    // login user's keychain. Keep the app and compiler caches isolated.
    env:
      cmd === '/usr/bin/security' || cmd === '/usr/bin/codesign'
        ? { ...process.env, HOME: os.userInfo().homedir }
        : process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
export function modeFor(env, release, worktree) {
  if (release) return 'release';
  if (
    env.CI === 'true' ||
    env.NODE_ENV === 'test' ||
    env.VK_WORKSPACE_ID ||
    [
      env.HIVEKANBAN_ISOLATION_ACTIVE,
      env.HIVEKANBAN_ISOLATED,
      env.VK_ISOLATED,
      env.ISOLATED,
    ].some((x) => /^(1|true|yes|on)$/i.test(x))
  )
    return 'test';
  return worktree ? 'test' : 'dev';
}

export function selectIdentity(list, pinned) {
  const valid = [
    ...list.matchAll(
      /^\s*\d+\) ([A-Fa-f0-9]{40}) "(Apple Development: [^"]+)"/gm
    ),
  ];
  const matches = pinned
    ? valid.filter(
        ([, hash, name]) => hash === pinned.toUpperCase() || name === pinned
      )
    : valid;
  if (matches.length !== 1)
    throw Error(
      'Select one valid Apple Development certificate with HIVEKANBAN_HELPER_SIGN_ID or ~/.config/hivekanban/computer-use-sign-id. Run security find-identity -v -p codesigning.'
    );
  return matches[0][1];
}

function signer(mode) {
  const override = process.env.HIVEKANBAN_HELPER_SIGN_ID;
  if (mode === 'release') return override || '-';
  const pin = path.join(
    os.userInfo().homedir,
    '.config/hivekanban/computer-use-sign-id'
  );
  const configured =
    override || (fs.existsSync(pin) && fs.readFileSync(pin, 'utf8').trim());
  if (mode === 'test' && process.env.CI === 'true' && !configured) return '-';
  return selectIdentity(
    run('/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning'),
    configured
  );
}

const digest = (files) => {
  const hash = createHash('sha256');
  for (const name of files)
    hash.update(fs.readFileSync(path.resolve(root, name)));
  return hash.digest('hex');
};

export function buildComputer(mode, force = false) {
  const identity = signer(mode);
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const name = 'HiveKanban Computer Use';
  const label = name + { dev: ' Dev', test: ' Test', release: '' }[mode];
  const identifier =
    'dev.hivekanban.computer-use' + (mode === 'release' ? '' : '.' + mode);
  const out =
    mode === 'dev'
      ? path.join(os.userInfo().homedir, 'Applications', 'HiveKanban Dev')
      : path.join(root, 'dist', 'computer-' + mode);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (
    fs.existsSync(out) &&
    (fs.lstatSync(out).isSymbolicLink() ||
      !fs.existsSync(path.join(out, 'build.json')))
  )
    throw Error('Refusing to replace unmanaged helper directory ' + out);
  const inputs = digest([
    'computer-build.mjs',
    'native/ComputerUse.swift',
    'native/ComputerChannel.swift',
    'native/ComputerUse.plist',
    'assets/icon.icns',
  ]);
  const key = JSON.stringify([
    inputs,
    identity,
    arch,
    mode,
    run('xcrun', '--show-sdk-path'),
    run('xcrun', 'swiftc', '--version'),
  ]);
  const valid = () => {
    const bundle = path.join(out, label + '.app');
    const stamp = JSON.parse(
      fs.readFileSync(path.join(out, 'build.json'), 'utf8')
    );
    if (
      stamp.key !== key ||
      stamp.launcher !== digest([path.join(out, 'hive-computer-use')])
    )
      return false;
    run('/usr/bin/codesign', '--verify', '--strict', bundle);
    return (
      stamp.executable === digest([path.join(bundle, 'Contents/MacOS', name)])
    );
  };
  if (!force && fs.existsSync(path.join(out, 'build.json'))) {
    try {
      if (valid()) {
        console.log(label + ' unchanged');
        return;
      }
    } catch {
      /* rebuild missing or damaged files */
    }
  }
  const stage = fs.mkdtempSync(path.join(path.dirname(out), '.cu-'));
  try {
    const bundle = path.join(stage, label + '.app');
    const contents = path.join(bundle, 'Contents');
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(contents, 'Resources'));
    const plist = path.join(contents, 'Info.plist');
    fs.copyFileSync(path.join(root, 'native/ComputerUse.plist'), plist);
    run(
      'plutil',
      '-replace',
      'CFBundleIdentifier',
      '-string',
      identifier,
      plist
    );
    run('plutil', '-replace', 'CFBundleName', '-string', label, plist);
    run('plutil', '-insert', 'CFBundleDisplayName', '-string', label, plist);
    fs.copyFileSync(
      path.join(root, 'assets/icon.icns'),
      path.join(contents, 'Resources/icon.icns')
    );
    const compile = (...args) =>
      run(
        'xcrun',
        'swiftc',
        '-parse-as-library',
        '-target',
        arch + '-apple-macos14.0',
        'native/ComputerChannel.swift',
        ...args
      );
    const launcher = path.join(stage, 'hive-computer-use');
    const executable = path.join(contents, 'MacOS', name);
    compile('-DLAUNCHER', '-DHIVE_' + mode.toUpperCase(), '-o', launcher);
    const [major, minor] = run('xcrun', '--show-sdk-version')
      .split('.')
      .map(Number);
    const supportsAllApps = major > 27 || (major === 27 && minor >= 3);
    compile(
      ...(supportsAllApps ? ['-DHIVE_AX_ALL_APPS'] : []),
      'native/ComputerUse.swift',
      '-o',
      executable
    );
    run('/usr/bin/codesign', '--force', '--sign', identity, bundle);
    run('/usr/bin/codesign', '--verify', '--strict', bundle);
    fs.writeFileSync(
      path.join(stage, 'build.json'),
      JSON.stringify({
        key,
        launcher: digest([launcher]),
        executable: digest([executable]),
      })
    );
    // Only replace our own files. A Finder window may add other entries.
    fs.mkdirSync(out, { recursive: true });
    const moved = [];
    try {
      for (const file of [label + '.app', 'hive-computer-use', 'build.json']) {
        const target = path.join(out, file);
        const backup = path.join(stage, file + '.old');
        if (fs.existsSync(target)) fs.renameSync(target, backup);
        moved.push({ target, backup, file });
        fs.renameSync(path.join(stage, file), target);
      }
    } catch (error) {
      for (const { target, backup, file } of moved.reverse()) {
        if (fs.existsSync(target))
          fs.renameSync(target, path.join(stage, file));
        if (fs.existsSync(backup)) fs.renameSync(backup, target);
      }
      throw error;
    }
    console.log('Built ' + label);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
