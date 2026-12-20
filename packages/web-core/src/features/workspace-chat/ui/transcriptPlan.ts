export interface TranscriptFile {
  name: 'mockup.html' | 'mockup-notes.md';
  content: string;
  complete: boolean;
}

const markers = [
  '<!-- hivekanban:plan -->',
  '<!-- /hivekanban:plan -->',
  '<proposed_plan>',
  '</proposed_plan>',
];

// Derive from the current snapshot, never from the previous chunk. A replay
// can replace any prefix, including an incomplete opening or closing fence.
export function transcriptPlan(text: string) {
  const files: TranscriptFile[] = [];
  if (!text.includes('hive-') && !text.includes('<'))
    return { body: text, files };
  let fence = '';
  let file: TranscriptFile['name'] | undefined;
  let start = 0;
  let cursor = 0;
  const parts: string[] = [];
  const lines = /^[ \t]{0,3}(`{3,}|~{3,}|<)([^\r\n]*)(?:\r?\n|$)/gm;
  for (const match of text.matchAll(lines)) {
    const [line, token, suffix] = match;
    const end = match.index + line.length;
    if (fence) {
      if (token.startsWith(fence) && !suffix.trim()) {
        if (file) {
          files.push({
            name: file,
            content: text.slice(start, match.index).replace(/\r?\n$/, ''),
            complete: true,
          });
          cursor = end;
          file = undefined;
        }
        fence = '';
      }
      continue;
    }
    if (token === '<') {
      const tag = line.trim();
      if (
        markers.includes(tag) ||
        (tag.startsWith('<!-- hivekanban:choices ') &&
          (tag.endsWith('-->') ||
            (end === text.length && !line.endsWith('\n')))) ||
        /^<!--\s*\/?hivekanban:plan\s*-->$/.test(tag) ||
        /^<!-- hive-preview-sha256:[a-f0-9]{64}:[a-f0-9]{64} -->$/i.test(tag) ||
        (end === text.length &&
          !line.endsWith('\n') &&
          tag.length >= 5 &&
          (markers.some((m) => m.startsWith(tag)) ||
            /^<!-- hive-preview-sha256:[a-f0-9]{0,64}(?::[a-f0-9]{0,64}(?: -{0,2})?)?$/i.test(
              tag
            )))
      ) {
        parts.push(text.slice(cursor, match.index));
        cursor = end;
      }
      continue;
    }
    fence = token;
    const label = suffix.trim();
    if (label === 'hive-mockup' || label === 'hive-notes') {
      parts.push(text.slice(cursor, match.index));
      file = label === 'hive-mockup' ? 'mockup.html' : 'mockup-notes.md';
      start = end;
    } else if (
      end === text.length &&
      !line.endsWith('\n') &&
      label.startsWith('hive-') &&
      ['hive-mockup', 'hive-notes'].some((l) => l.startsWith(label))
    ) {
      parts.push(text.slice(cursor, match.index));
      cursor = end;
    }
  }
  if (!parts.length) return { body: text, files };
  if (file)
    files.push({ name: file, content: text.slice(start), complete: false });
  else parts.push(text.slice(cursor));
  return { body: parts.join('').trimEnd(), files };
}
