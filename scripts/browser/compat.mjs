// Only enabled by an explicit "node --import ...". Never set NODE_OPTIONS
// globally or intercept an unrelated project's imports in other processes.
import { register } from 'node:module';
import { isMainThread } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { resolve as absolute } from 'node:path';

let legacy;
export function initialize(url) {
  legacy = url;
}

export function resolve(specifier, context, next) {
  if (/^(?:file:|\/|\.\.?\/)/.test(specifier)) {
    const url = new URL(specifier, context.parentURL);
    if (url.href === legacy)
      return {
        url: new URL('./cdp.mjs', import.meta.url).href,
        shortCircuit: true,
      };
  }
  return next(specifier, context);
}

if (isMainThread) {
  register(import.meta.url, {
    data: pathToFileURL(absolute('scripts/browser/cdp.mjs')).href,
  });
}
