import { expect, it } from 'vitest';
import { cameraCenter, cameraTransform } from './camera';
const view = { cx: 535, cy: 443, x: 920, y: 254, zoom: 1.26 };
it('tracks the visible pose without accumulating offsets across rooms', () => {
  const pilot = { x: 765.25, y: 350 };
  const start = cameraTransform(view, pilot);
  for (let i = 0; i < 3000; i++)
    cameraTransform({ ...view, x: i }, { x: i / 4, y: i / 3 });
  expect(cameraTransform({ ...view, x: 1200, y: 810 }, pilot)).toBe(start);
  expect(start).toBe('translate3d(-429.22px,22.16px,0) scale(1.26)');
});
it.each([0.22, 0.92, 1.26, 2.6])(
  'keeps the same center when starting a pan at zoom %s',
  (zoom) => {
    const v = { ...view, zoom };
    const pilot = { x: 1250, y: 700 };
    const center = cameraCenter(v, pilot);
    expect(cameraTransform({ ...v, ...center })).toBe(
      cameraTransform(v, pilot)
    );
  }
);
