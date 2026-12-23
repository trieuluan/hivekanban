import { buildComputer, modeFor } from './computer-build.mjs';
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });

const mode = process.argv.includes('--test')
  ? 'test'
  : modeFor(
      process.env,
      process.argv.includes('--release'),
      fs
        .statSync(path.join(__dirname, '../../.git'), { throwIfNoEntry: false })
        ?.isFile()
    );
if (process.platform === 'darwin')
  buildComputer(mode, process.argv.includes('--rebuild-helper'));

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
  define: { HIVE_COMPUTER_DIR: JSON.stringify('computer-' + mode) },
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
