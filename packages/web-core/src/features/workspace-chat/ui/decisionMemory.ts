// Rebuild only from the current session. Never store messages or proposals on disk.
export type Turn = { owner: string; reply: string; automatic: boolean };
// Keep Markdown structure, independent of section names and locale.
const item = /^\s*(?:[-•+*]|\d+[.)])\s+/u;
export function reportLines(reply: string) {
  return reply
    .slice(0, 12000)
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .split('\n')
    .map((raw) =>
      raw
        .trim()
        .replace(/^\*\s+/, '- ')
        .replace(/[*#]/g, '')
        .trim()
    )
    .filter(Boolean);
}

export function listStart(lines: string[]) {
  let start = -1;
  let boundary = true;
  let scoped = false;
  for (const [i, line] of lines.entries()) {
    if (item.test(line) || label.test(line)) {
      // A run of card-led items can follow unlabelled report bullets.
      const named = /^[-•+]\s+[a-z][\w-]*-\d+\b/iu.test(line);
      if (boundary || (named && !scoped)) start = i;
      if (boundary) scoped = false;
      scoped ||= named || /^\d+[.)]/u.test(line);
      boundary = false;
    } else if (/[:：]$/u.test(line)) boundary = true;
  }
  return start;
}

const label = /^([a-z]+\d+)\s*[:.)]/iu;
const issue = /\b[A-Z][\w-]*-\d+\b/gi;
const closed =
  /(?:đã (?:tạo|xử lý|xong|hoàn thành)|bỏ qua|không (?:cần|tạo)|hủy|thay thế|\b(?:created|done|completed|skip|cancelled|replaced|declined)\b)/iu;
const stop =
  /không còn (?:việc|gì)|dừng tại đây|bỏ qua tất cả|nothing left|cancel all/iu;

export function ownerStyle(history: string[]) {
  if (history.length < 2) return;
  const recent = history.slice(0, 6);
  const lengths = recent.map((x) => x.length).sort((a, b) => a - b);
  const majority = (pattern: RegExp) =>
    recent.filter((x) => pattern.test(x)).length > recent.length / 2;
  return {
    typical_chars: lengths[Math.floor((lengths.length - 1) / 2)],
    phrasing: majority(/\?\s*$/) ? 'questions' : 'direct',
    multiple_steps: majority(/[,;]|\bthen\b| và | rồi /iu),
  };
}

// Turns are newest first. A newer decision section replaces the previous
// snapshot. A completed review may leave independent proposals in that section.
export function pendingDecisions(
  turns: Turn[],
  clean: (line: string) => string,
  primary?: string
) {
  const updates: string[] = [];
  const owners: string[] = [];
  const resolved = new Set<string>();
  for (const [i, turn] of turns.entries()) {
    if (stop.test(turn.owner)) return;
    const lines = reportLines(turn.reply);
    const plain = lines.join('\n');
    const start = listStart(lines);
    if (start >= 0) {
      if (!i && (primary || !turn.automatic)) return; // already supplied by the live decision
      const ids = new Set(
        (plain.match(issue) ?? []).map((x) => x.toUpperCase())
      );
      if (primary && !ids.has(primary.toUpperCase())) return;
      const laterIds = owners.join(' ').match(issue) ?? [];
      if (laterIds.some((id) => !ids.has(id.toUpperCase()))) return;
      if (
        !primary &&
        owners.length &&
        !laterIds.length &&
        ids.size &&
        !updates.some(
          (update) =>
            (update.match(issue) ?? []).some((id) =>
              ids.has(id.toUpperCase())
            ) || /\b[a-z]+\d+\b/iu.test(update)
        )
      )
        return;
      const proposals: string[] = [];
      const excluded: string[] = [];
      for (const raw of lines.slice(start, start + 24)) {
        const line = clean(raw);
        if (!line) continue;
        const key = label.exec(line)?.[1];
        if (!key && !item.test(raw)) continue;
        if (!primary && !key) continue;
        const refs = key ? [key] : (line.match(issue) ?? []);
        if (
          refs.length &&
          refs.every((ref) => resolved.has(ref.toUpperCase()))
        ) {
          if (key) excluded.push(key);
          continue;
        }
        if (!key && line.endsWith(':')) continue;
        if (!proposals.includes(line)) proposals.push(line);
      }
      if (!proposals.length) return;
      return {
        excluded,
        proposals: proposals.slice(0, 8).map((x) => x.slice(0, 135)),
        updates: updates.reverse().slice(-4),
      };
    }
    if (stop.test(plain)) return;
    if (turn.automatic) continue;
    if (!turn.owner) return;
    if (turn.owner) owners.push(turn.owner);
    const safe = lines.slice(-24).map(clean).filter(Boolean);
    for (const line of [...safe, turn.owner]) {
      if (line.endsWith('?')) continue;
      for (const clause of line.split(/[,.;!?\n]/u)) {
        if (
          !closed.test(clause) ||
          /chưa (?:xong|tạo|hoàn thành)|not (?:done|created)/iu.test(clause)
        )
          continue;
        for (const id of clause.match(/\b(?:[a-z][\w-]*-\d+|[a-z]+\d+)\b/gi) ??
          [])
          resolved.add(id.toUpperCase());
      }
    }
    const status = safe.slice(-2).join(' ').slice(0, 160);
    if (status) updates.push(status);
    if (turn.owner) updates.push(clean(turn.owner).slice(0, 160));
  }
}

export function repeatsAgent(text: string, replies: string[]) {
  const normalize = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/(?:->|→|[\p{P}\s])/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const candidate = normalize(text);
  return replies.some((reply) =>
    reply
      .slice(-12000)
      .split('\n')
      .some((raw) => {
        const line = normalize(raw.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, ''));
        return (
          !!line &&
          ((line === candidate &&
            raw.trim().endsWith('?') === text.trim().endsWith('?')) ||
            (text.trim().endsWith('?') &&
              line.includes(candidate) &&
              candidate.length >= 18))
        );
      })
  );
}
