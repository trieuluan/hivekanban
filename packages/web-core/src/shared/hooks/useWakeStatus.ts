import { useSyncExternalStore } from 'react';

type Status = 'sleeping' | 'recovering' | null;
let status: Status = null;
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;

function publish(next: Status) {
  if (next === status) return;
  status = next;
  for (const listener of listeners) listener();
}

// Shared across all visible turns. Only issue read-only probes. Existing
// streams own reconnects and only the executor may retry a model request.
function watch() {
  let last = Date.now();
  let generation = 0;
  let retry: number | undefined;
  const reset = () => {
    window.clearTimeout(retry);
    generation++;
    last = Date.now();
  };
  const suspend = () => {
    reset();
    publish('sleeping');
  };
  const resume = () => {
    reset();
    publish('recovering');
    const current = generation;
    const probe = async () => {
      try {
        const { makeLocalApiRequest } = await import(
          '@/shared/lib/localApiTransport'
        );
        if (current !== generation) return;
        const response = await makeLocalApiRequest('/api/router/status', {
          signal: AbortSignal.timeout(8000),
          cache: 'no-store',
        });
        const router = response.ok && (await response.json()).data;
        if (current !== generation) return;
        if (
          router &&
          !['starting', 'installing', 'updating'].includes(router.state) &&
          !(router.state === 'stopped' && router.auto_start)
        ) {
          publish(null);
          return;
        }
      } catch {
        // Network interfaces can reappear after the renderer resumes.
      }
      if (current !== generation) return;
      if (Date.now() - started >= 120000) publish(null);
      else retry = window.setTimeout(probe, 5000);
    };
    const started = Date.now();
    void probe();
  };
  window.addEventListener('hivedeck-suspend', suspend);
  window.addEventListener('hivedeck-resume', resume);
  const timer = window.setInterval(() => {
    const now = Date.now();
    if (now - last >= 30000 || status === 'sleeping') resume();
    last = now;
  }, 5000);
  return () => {
    reset();
    window.removeEventListener('hivedeck-suspend', suspend);
    window.removeEventListener('hivedeck-resume', resume);
    window.clearInterval(timer);
    status = null;
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  stop ??= watch();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}

export function useWakeStatus() {
  return useSyncExternalStore(
    subscribe,
    () => status,
    () => null
  );
}
