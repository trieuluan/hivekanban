export const modes = {
  eco: 'Tiết kiệm',
  balanced: 'Cân bằng',
  smooth: 'Mượt',
} as const;
export type Mode = keyof typeof modes;
const key = 'hivedeck:orbit:graphics:v1';
const listeners = new Set<() => void>();
export function subscribeGraphics(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function readMode(): Mode {
  try {
    const saved = localStorage.getItem(key);
    if (saved === 'eco' || saved === 'smooth') return saved;
  } catch {
    /* Private browsing can block local preferences. */
  }
  return 'balanced';
}
let mode = readMode();
export const graphicsMode = () => mode;
export function setGraphics(next: Mode) {
  mode = next;
  try {
    localStorage.setItem(key, next);
  } catch {
    /* Session only. */
  }
  interact();
  listeners.forEach((fn) => fn());
}
const idleDelay = 30000;
let lastInput = 0;
export function interact() {
  lastInput = performance.now();
}
export function watchInput() {
  const events = [
    'pointermove',
    'pointerdown',
    'wheel',
    'keydown',
    'visibilitychange',
  ];
  interact();
  for (const event of events)
    document.addEventListener(event, interact, {
      capture: true,
      passive: true,
    });
  return () => {
    for (const event of events)
      document.removeEventListener(event, interact, true);
  };
}
export function frameInterval(
  active: boolean,
  camera: boolean,
  now: number,
  quality = mode,
  since = lastInput
) {
  const idle = now - since >= idleDelay;
  if (camera || active) return 1000 / (quality === 'eco' ? 30 : 60);
  if (idle) return 1000 / 15;
  return 1000 / (quality === 'smooth' ? 60 : 30);
}
export function density(limit: number) {
  return Math.min(window.devicePixelRatio || 1, mode === 'eco' ? 1 : limit);
}
// Keep the deadline on the display clock even when a frame arrives late.
export function nextFrame(now: number, due: number, interval: number) {
  return due + interval > now && due <= now + 1
    ? due + interval
    : now + interval;
}
