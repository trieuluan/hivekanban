interface Node {
  a: number;
  b: number;
  dock?: boolean;
}

// Intermediate nodes include driveways along an otherwise straight street.
export function laneOffset(
  path: Node[],
  index: number,
  distance: number,
  length: number
) {
  const start = path[index],
    end = path[index + 1];
  if (start.dock || end.dock) return 0;
  const straight = (node?: Node) =>
    node &&
    !node.dock &&
    (end.a - start.a) * (node.b - start.b) ===
      (end.b - start.b) * (node.a - start.a);
  const t = Math.min(
    1,
    straight(path[index - 1]) ? 1 : distance / 28,
    straight(path[index + 2]) ? 1 : (length - distance) / 28
  );
  return 8 * t * t * (3 - 2 * t);
}

// Size dashes in screen pixels, independently of the number of parked trucks.
export function routeWidth(part: string, scale: number, focused: boolean) {
  if (part !== 'empty' && part !== 'run' && part !== 'return') return 0;
  const pixels = Math.min(4, Math.max(2.5, 3 * scale));
  return (focused ? pixels + 1.5 : pixels) / scale;
}
