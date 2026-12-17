type Point = { x: number; y: number };

/**
 * How far a card moved since the last layout, or null when it shouldn't
 * animate (new card, no real move, or a jump too large to be a move).
 */
export function flipDelta(
  before: Point | undefined,
  after: Point,
  { min = 1, max = 4000 } = {}
): Point | null {
  if (!before) return null;
  const dx = before.x - after.x;
  const dy = before.y - after.y;
  const dist = Math.hypot(dx, dy);
  if (dist < min || dist > max) return null;
  return { x: dx, y: dy };
}

type Groups = Record<string, string[]>;
export type Column = { id: string; issueIds: string[] };

function sameOrder(a: string[], b: string[] | undefined) {
  return a === b || (a.length === b?.length && a.every((id, i) => id === b[i]));
}

export function sameGroups(a: Groups, b: Groups) {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => sameOrder(a[key], b[key]))
  );
}

// Column visibility/order changes are board navigation, not card moves.
export function changedColumns(before: Column[], after: Column[]) {
  if (
    before === after ||
    before.length !== after.length ||
    before.some((col, i) => col.id !== after[i].id)
  )
    return [];
  return after
    .filter((col, i) => !sameOrder(col.issueIds, before[i].issueIds))
    .map((col) => col.id);
}
