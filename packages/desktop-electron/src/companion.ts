import { net, session } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function companionRoute(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 512)
    throw new Error('Invalid route');
  const url = new URL(raw, 'http://localhost');
  if (
    !raw.startsWith('/') ||
    raw.startsWith('//') ||
    url.origin !== 'http://localhost' ||
    url.pathname !== '/operations/orbit'
  )
    throw new Error('Invalid destination');
  const id = url.searchParams.get('id');
  if (id && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
    throw new Error('Invalid project');
  const result = new URL('/operations/orbit', url);
  if (id) result.searchParams.set('id', id);
  if (url.searchParams.get('run') === 'demo')
    result.searchParams.set('run', 'demo');
  return result.pathname + result.search;
}

// Keep the original loopback origin for API requests, streams and WebSockets.
// Only immutable files in the companion release can replace renderer resources.
export function companionSession(directory: string, origin: string) {
  const base = fs.realpathSync(directory);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(base, 'hiveworld.json'), 'utf8')
  );
  if (manifest.api !== 1 || !fs.existsSync(path.join(base, 'index.html')))
    throw new Error('Incompatible HiveWorld release');
  const index = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
  const entry = index.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  if (!entry || !fs.existsSync(path.join(base, entry)))
    throw new Error('Missing companion renderer');
  const ses = session.fromPartition('persist:hiveworld-v1');
  if (!ses.protocol.isProtocolHandled('http')) {
    ses.protocol.handle('http', async (request) => {
      const url = new URL(request.url);
      if (
        url.origin === origin &&
        request.method === 'GET' &&
        !/^\/(api|v1)(\/|$)/.test(url.pathname)
      ) {
        const name =
          request.mode === 'navigate' || url.pathname === '/operations/orbit'
            ? 'index.html'
            : url.pathname.slice(1);
        if (!name || name.includes('..') || /\.(cjs|map)$/.test(name))
          return new Response(null, { status: 404 });
        const file = path.join(base, name);
        if (
          fs.existsSync(file) &&
          fs.realpathSync(file).startsWith(base + path.sep) &&
          fs.statSync(file).isFile()
        ) {
          return net.fetch(pathToFileURL(file).href);
        }
        if (url.pathname.startsWith('/assets/'))
          return new Response(null, { status: 404 });
      }
      return net.fetch(request, { bypassCustomProtocolHandlers: true });
    });
  }
  return ses;
}
