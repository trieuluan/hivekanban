export type BudgetAlertTier =
  | 'unlimited'
  | 'normal'
  | 'warning80'
  | 'critical95'
  | 'exhausted100';

export function formatCompactTokens(tokens: number, locale = 'vi'): string {
  const safe = Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0;
  const sep = locale.toLowerCase().startsWith('vi') ? ',' : '.';
  const formatScaled = (val: number, decimals: number, suffix: string) => {
    const rounded = Number(val.toFixed(decimals));
    const text = rounded
      .toString()
      .replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1')
      .replace('.', sep);
    return `${text}${suffix}`;
  };

  if (safe >= 999_500_000) {
    return formatScaled(safe / 1_000_000_000, 2, 'B');
  }
  if (safe >= 999_950) {
    return formatScaled(safe / 1_000_000, 2, 'M');
  }
  if (safe >= 1_000) {
    return formatScaled(safe / 1_000, 1, 'K');
  }
  return safe.toString();
}

export function getBudgetAlertTier(
  used: number,
  limit: number
): BudgetAlertTier {
  if (!Number.isFinite(limit) || limit <= 0) return 'unlimited';
  const safeUsed = Number.isFinite(used) ? Math.max(0, used) : 0;
  if (safeUsed >= limit) return 'exhausted100';
  const ratio = safeUsed / limit;
  if (ratio >= 0.95) return 'critical95';
  if (ratio >= 0.8) return 'warning80';
  return 'normal';
}

export function getBudgetPercent(used: number, limit: number): number | null {
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const safeUsed = Number.isFinite(used) ? Math.max(0, used) : 0;
  if (safeUsed <= 0) return 0;
  if (safeUsed < limit) {
    return Math.min(99, Math.round((safeUsed / limit) * 100));
  }
  return Math.max(100, Math.round((safeUsed / limit) * 100));
}

export function formatRelativeRelease(
  isoTimestamp: string | null | undefined,
  locale = 'vi',
  nowMs = Date.now()
): string | null {
  if (!isoTimestamp) return null;
  const targetMs = Date.parse(isoTimestamp);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = Math.max(0, targetMs - nowMs);
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const isVi = locale.toLowerCase().startsWith('vi');

  if (totalMinutes <= 1) {
    return isVi ? '<1p' : '<1m';
  }
  if (totalMinutes < 60) {
    return isVi ? `${totalMinutes}p` : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (mins === 0) {
    return isVi ? `${hours}g` : `${hours}h`;
  }
  return isVi ? `${hours}g ${mins}p` : `${hours}h ${mins}m`;
}
