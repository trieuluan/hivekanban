/**
 * Strips leading redundant parent or origin issue-key prefixes from an issue
 * title at display time when that relationship is already shown via a badge.
 *
 * Examples:
 * - `"BOTT-132 · Lập kế hoạch..."` with `["BOTT-132"]` -> `"Lập kế hoạch..."`
 * - `"BOTT-127: Chặn lệnh..."` with `["BOTT-127"]` -> `"Chặn lệnh..."`
 */
export function stripRedundantIssuePrefix(
  title: string,
  contextKeys: readonly (string | null | undefined)[]
): string {
  const trimmedTitle = title.trim();
  if (!trimmedTitle) return title;

  const keys = contextKeys
    .map((key) => key?.trim())
    .filter((key): key is string => Boolean(key));
  if (keys.length === 0) return title;

  const escapedKeys = keys
    .sort((a, b) => b.length - a.length)
    .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  const pattern = new RegExp(
    `^(?:\\[)?(?:${escapedKeys.join('|')})(?:\\])?(?:\\s*[:·—–-]+\\s*)+`,
    'i'
  );
  const stripped = trimmedTitle.replace(pattern, '').trim();
  return stripped.length > 0 ? stripped : title;
}
