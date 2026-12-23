import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });

if (process.platform === 'darwin') {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const name = 'HiveKanban Computer Use';
  const bundle = path.join(__dirname, 'dist', name + '.app');
  const contents = path.join(bundle, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  fs.copyFileSync(
    path.join(__dirname, 'native/ComputerUse.plist'),
    path.join(contents, 'Info.plist')
  );
  fs.copyFileSync(
    path.join(__dirname, 'assets/icon.icns'),
    path.join(contents, 'Resources/icon.icns')
  );
  const compile = (...args) =>
    execFileSync(
      'xcrun',
      [
        'swiftc',
        '-parse-as-library',
        '-target',
        arch + '-apple-macos14.0',
        'native/ComputerChannel.swift',
        ...args,
      ],
      { cwd: __dirname, stdio: 'inherit' }
    );
  compile('-DLAUNCHER', '-o', 'dist/hive-computer-use');
  compile('native/ComputerUse.swift', '-o', path.join(contents, 'MacOS', name));
  execFileSync('codesign', [
    '--force',
    '--sign',
    process.env.HIVEKANBAN_HELPER_SIGN_ID || '-',
    bundle,
  ]);
}

const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'electron-updater'],
  logLevel: 'info',
};

await esbuild.build({
  ...common,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.cjs',
});

await esbuild.build({
  ...common,
  entryPoints: ['src/preload.ts'],
  outfile: 'dist/preload.cjs',
});

await esbuild.build({
  ...common,
  entryPoints: ['src/pip-preload.ts'],
  outfile: 'dist/pip-preload.cjs',
});
fs.copyFileSync('src/pip.html', 'dist/pip.html');

await esbuild.build({
  ...common,
  entryPoints: ['src/guide-preload.ts'],
  outfile: 'dist/guide-preload.cjs',
});
fs.copyFileSync('src/guide.html', 'dist/guide.html');
