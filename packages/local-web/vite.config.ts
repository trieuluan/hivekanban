// vite.config.ts
import { createLogger, defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import path from 'path';
import fs from 'fs';
import pkg from './package.json';

function createFilteredLogger() {
  const logger = createLogger();
  const originalError = logger.error.bind(logger);

  let lastRestartLog = 0;
  const DEBOUNCE_MS = 2000;

  logger.error = (msg, options) => {
    const isProxyError =
      msg.includes('ws proxy socket error') ||
      msg.includes('ws proxy error:') ||
      msg.includes('http proxy error:');

    if (isProxyError) {
      const now = Date.now();
      if (now - lastRestartLog > DEBOUNCE_MS) {
        logger.warn('Proxy connection closed, auto-reconnecting...');
        lastRestartLog = now;
      }
      return;
    }
    originalError(msg, options);
  };

  return logger;
}

function executorSchemasPlugin(): Plugin {
  const VIRTUAL_ID = 'virtual:executor-schemas';
  const RESOLVED_VIRTUAL_ID = '\0' + VIRTUAL_ID;

  return {
    name: 'executor-schemas-plugin',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID; // keep it virtual
      return null;
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_ID) return null;

      const schemasDir = path.resolve(__dirname, '../../shared/schemas');
      const files = fs.existsSync(schemasDir)
        ? fs.readdirSync(schemasDir).filter((f) => f.endsWith('.json'))
        : [];

      const imports: string[] = [];
      const entries: string[] = [];

      files.forEach((file, i) => {
        const varName = `__schema_${i}`;
        const importPath = `shared/schemas/${file}`; // uses your alias
        const key = file.replace(/\.json$/, '').toUpperCase(); // claude_code -> CLAUDE_CODE
        imports.push(`import ${varName} from "${importPath}";`);
        entries.push(`  "${key}": ${varName}`);
      });

      // IMPORTANT: pure JS (no TS types), and quote keys.
      const code = `
${imports.join('\n')}

export const schemas = {
${entries.join(',\n')}
};

export default schemas;
`;
      return code;
    },
  };
}

// The companion build consumes a compiled renderer. Classic has no game dependency.
const world = process.env.HIVEWORLD_ENTRY;
export default defineConfig({
  customLogger: createFilteredLogger(),
  publicDir: path.resolve(__dirname, '../public'),
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    world && {
      name: 'companion-entry',
      enforce: 'pre',
      load(id) {
        if (id !== path.resolve(__dirname, 'src/HiveWorldLauncher.tsx')) return;
        return [
          'import ' +
            JSON.stringify(path.join(path.dirname(world), 'style.css')),
          'export { default } from ' + JSON.stringify(world),
        ].join(';');
      },
    },
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: false,
    }),
    react({
      babel: {
        plugins: [
          [
            'babel-plugin-react-compiler',
            {
              target: '18',
              sources: [
                path.resolve(__dirname, 'src'),
                path.resolve(__dirname, '../web-core/src'),
              ],
              environment: {
                enableResetCacheOnSourceFileChanges: true,
              },
            },
          ],
        ],
      },
    }),
    executorSchemasPlugin(),
  ],
  resolve: {
    dedupe: world
      ? [
          'react',
          'react-dom',
          '@tanstack/react-query',
          '@tanstack/react-router',
          'react-compiler-runtime',
        ]
      : [],
    alias: [
      {
        find: '@hiveworld/host-v1',
        replacement: path.resolve(
          __dirname,
          '../web-core/src/shared/hiveworld/host-v1.ts'
        ),
      },
      {
        find: '@web',
        replacement: path.resolve(__dirname, 'src'),
      },
      {
        find: /^@\//,
        replacement: `${path.resolve(__dirname, '../web-core/src')}/`,
      },
      {
        find: 'shared',
        replacement: path.resolve(__dirname, '../../shared'),
      },
    ],
  },
  server: {
    port: parseInt(process.env.FRONTEND_PORT || '3000'),
    // 127.0.0.1, not `localhost`: Node resolves localhost to ::1 first, so any
    // other process listening on [::1]:<port> (e.g. a dev server an agent
    // started in a worktree) silently captured every /api and /v1 request
    // and WebSocket, making the app take seconds per call.
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.BACKEND_PORT || '3001'}`,
        changeOrigin: true,
        ws: true,
      },
      // Local kanban API (projects/issues/statuses/...) served from local SQLite.
      '/v1': {
        target: `http://127.0.0.1:${process.env.BACKEND_PORT || '3001'}`,
        changeOrigin: true,
      },
    },
    fs: {
      allow: [path.resolve(__dirname, '.'), path.resolve(__dirname, '../..')],
    },
    open: process.env.VITE_OPEN === 'true',
    allowedHosts: [
      '.trycloudflare.com', // allow all cloudflared tunnels
    ],
  },
  optimizeDeps: {
    exclude: ['wa-sqlite'],
  },
  build: { sourcemap: false },
});
