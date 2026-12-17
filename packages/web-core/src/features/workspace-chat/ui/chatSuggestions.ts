// Distinguish ordinary pairs ("trace/vị thế", "A/B") from paths.
// Reject explicit roots, traversal, nested paths, dotfiles and file suffixes.
export function containsPath(text: string) {
  return /\\|(?:^|[\s("'\x60=:<>[])(?:~|\.{1,2})?\/\S|\/[^/\s]+\/\S|\/(?:\.[\w-]+|[^\s/]+\.[\w-]+)|\b[a-z][a-z\d+.-]*:\/\//iu.test(
    text
  );
}

// Keep drafts and previous messages in this editor's memory only.
export function eligible(text: string, bounded = false) {
  return (
    (!bounded ||
      (text.length <= 4096 && new TextEncoder().encode(text).length <= 4096)) &&
    !containsPath(text) &&
    text.trim().length >= 3 &&
    !/^[!>$<]|[@#\u202a-\u202e\u2066-\u2069]|[\r\n`]|(?:^|\s)\/|https?:|\b(?:password|secret|api[_ -]?key|authorization|bearer|private key|access[_ -]?token)\b|[\w-]{32,}/i.test(
      text.trimStart()
    )
  );
}

export function cleanSuffix(prefix: string, suggestion: string) {
  if (
    !eligible(prefix + suggestion) ||
    !suggestion.trim() ||
    /[\u202a-\u202e\u2066-\u2069\r\n]/.test(suggestion)
  )
    return '';
  const suffix = suggestion.startsWith(prefix)
    ? suggestion.slice(prefix.length)
    : suggestion;
  return (/\s$/.test(prefix) ? suffix.trimStart() : suffix).trimEnd();
}

export function firstWord(text: string) {
  return text.match(/^\s*\S+/u)?.[0] ?? '';
}

// Only transmit a bounded UTF-8 tail. Check the entire draft before windowing.
export function inlinePrefix(text: string) {
  if (!eligible(text)) return '';
  const bytes = new TextEncoder().encode(text.slice(-1600));
  if (bytes.length <= 1600 && text.length <= 1600) return text;
  let start = Math.max(0, bytes.length - 1600);
  while ((bytes[start] & 0xc0) === 0x80) start++;
  const tail = new TextDecoder().decode(bytes.subarray(start));
  const boundary = tail.search(/\s/u);
  return boundary >= 0 && boundary < tail.length / 2
    ? tail.slice(boundary + 1)
    : tail;
}

// Preserve spelling and case already typed, including decomposed Vietnamese.
export function continuation(typed: string, suggestion: string) {
  const input = typed.normalize('NFC');
  const full = suggestion.normalize('NFC');
  if (full.slice(0, input.length).toLowerCase() !== input.toLowerCase())
    return undefined;
  return full.slice(input.length);
}
