import { afterEach, describe, it, expect, vi } from 'vitest';
import { createLoft } from './foundry';
import { wheelScale, panLimit } from './loftCamera';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('window', globalThis);
  let available = 994;
  const handlers = new Map<string, (event: object) => void>();
  const scale = vi.fn(),
    translate = vi.fn();
  const gradient = { addColorStop() {} };
  const context = new Proxy(
    {
      scale,
      translate,
      measureText: () => ({ width: 72 }),
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
    },
    { get: (t, k) => Reflect.get(t, k) ?? (() => {}) }
  );
  const canvas = {
    getContext: () => context,
    style: {},
    classList: { add() {}, remove() {} },
    setPointerCapture() {},
    addEventListener: (key: string, fn: (event: object) => void) =>
      handlers.set(key, fn),
  };
  const scene = createLoft(
    canvas,
    () => available,
    () => {}
  );
  scene.project(
    { id: 'crew', name: 'BOTT-172', state: 'waiting', roomId: 'design' },
    null
  );
  function sample() {
    scale.mockClear();
    translate.mockClear();
    scene.draw(0.033, 1, true, false);
    const i = translate.mock.calls.findIndex(
      ([x, y]) => x === innerWidth / 2 && y === innerHeight / 2
    );
    return {
      z: scale.mock.calls[0][0] as number,
      x: -translate.mock.calls[i + 1][0],
      y: -translate.mock.calls[i + 1][1],
    };
  }
  const pointer = (type: string, x: number, y: number, id = 1) =>
    handlers.get('pointer' + type)!({
      pointerId: id,
      button: 0,
      clientX: x,
      clientY: y,
    });
  return {
    scene,
    sample,
    pointer,
    layout: (width: number) => {
      available = width;
      scene.layout(true);
    },
  };
}
describe('Crew camera', () => {
  it('scales by wheel distance, supports line/page units and caps spikes', () => {
    const factor = (d: number, m = 0) => wheelScale(d, m, 900, false);
    expect(factor(0)).toBe(1);
    expect(factor(-1) ** 10).toBeCloseTo(factor(-10), 10);
    expect(factor(-1, 1)).toBe(factor(-16));
    expect(factor(-1, 2)).toBeLessThan(1.18);
    expect(factor(90) * factor(-90)).toBeCloseTo(1);
  });
  it('bounds pinch, pan and buttons and resets to fit', () => {
    const { scene, pointer, sample } = setup();
    const start = sample();
    pointer('down', 320, 350);
    pointer('down', 330, 350, 2);
    pointer('move', 1000, 350, 2);
    pointer('up', 1000, 350, 2);
    pointer('up', 320, 350);
    expect(sample().z).toBeCloseTo(2 * start.z);
    pointer('down', 420, 400);
    pointer('move', -8000, 9000);
    pointer('up', -8000, 9000);
    const dragged = sample();
    expect(dragged.x - 223 / dragged.z).toBeCloseTo(
      panLimit(1152, start.z, dragged.z)
    );
    expect(dragged.y - 12 / dragged.z).toBeCloseTo(8.5 * 32 - 0.35 * 26 - 144);
    for (let i = 0; i < 32; i++) scene.action('out');
    expect(sample()).toEqual(start);
    scene.destroy();
  });
  it('keeps relative zoom across follow, HUD and resize and clamps close-ups', () => {
    const { scene, sample, layout } = setup();
    const start = sample();
    scene.action('in');
    const manual = sample().z;
    scene.action('bot-hero');
    expect(sample().z).toBe(manual);
    scene.action('bot-qa');
    expect(sample().z).toBe(manual);
    layout(1440);
    const hidden = sample();
    vi.stubGlobal('innerHeight', 600);
    scene.resize();
    const resized = sample();
    expect(resized.z).toBeLessThan(hidden.z);
    scene.action('close');
    const close = sample().z;
    scene.action('home');
    const fit = sample().z;
    expect(resized.z / fit).toBeCloseTo(manual / start.z);
    expect(close).toBeLessThanOrEqual(2 * fit);
    scene.destroy();
  });
});
