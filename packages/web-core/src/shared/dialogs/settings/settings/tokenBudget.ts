export const units = ['unlimited', 'K', 'M', 'B'] as const;
type Unit = (typeof units)[number];
export type BudgetDraft = { unit: Unit; amount: string };
const places = { K: 3, M: 6, B: 9 };

export function displayBudget(
  tokens: number,
  unit: Unit = tokens === 0
    ? 'unlimited'
    : tokens >= 1e9
      ? 'B'
      : tokens >= 1e6
        ? 'M'
        : 'K'
): BudgetDraft {
  if (unit === 'unlimited' || !tokens) return { unit, amount: '' };
  const digits = places[unit];
  const amount = (tokens / 10 ** digits).toFixed(digits).replace(/\.?0+$/, '');
  return { unit, amount };
}

// Shift decimal digits as text so even one token survives a change of unit.
export function parseBudget({ unit, amount }: BudgetDraft): number | null {
  if (unit === 'unlimited') return 0;
  const input = amount.trim();
  if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(input)) return null;
  const [whole, part = ''] = input.split(/[.,]/);
  const fraction = part.replace(/0+$/, '');
  if (fraction.length > places[unit]) return null;
  const tokens = Number(whole + fraction.padEnd(places[unit], '0'));
  return tokens > 0 && tokens <= 1_000_000_000 ? tokens : null;
}
