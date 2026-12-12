export function parseBackgroundWait(message: string | null) {
  if (!message) return null;
  const [text, label] = message.trim().split(' · ', 2);
  const match =
    /^waiting for (\d+) background task/i.exec(text) ??
    /^đang chờ (\d+) tác vụ nền/i.exec(text);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isSafeInteger(count) || count < 1) return null;
  return { count, suffix: label ? ` · ${label}` : '' };
}
