type Point = { x: number; y: number };
export type View = Point & {
  cx: number;
  cy: number;
  zoom: number;
  follow?: string;
};

export function cameraCenter(view: View, pilot?: Point): Point {
  return pilot ? { x: pilot.x, y: pilot.y - 16 } : { x: view.x, y: view.y };
}

// Project the current pose directly, including during a room change. The camera
// never integrates previous offsets or chases a future room destination.
export function cameraTransform(view: View, pilot?: Point) {
  const { cx, cy, zoom } = view;
  const center = cameraCenter(view, pilot);
  const x = cx - center.x * zoom;
  const y = cy - center.y * zoom;
  return (
    'translate3d(' +
    x.toFixed(2) +
    'px,' +
    y.toFixed(2) +
    'px,0) scale(' +
    zoom +
    ')'
  );
}
