// Distinguish ordinary pairs ("trace/vị thế", "A/B") from paths.
// Reject explicit roots, traversal, nested paths, dotfiles and file suffixes.
export function containsPath(text: string) {
  return /\\|(?:^|[\s("'\x60=:<>[])(?:~|\.{1,2})?\/\S|\/[^/\s]+\/\S|\/(?:\.[\w-]+|[^\s/]+\.[\w-]+)|\b[a-z][a-z\d+.-]*:\/\//iu.test(
    text
  );
}

// Keep drafts and previous messages in this editor's memory only.
export function eligible(text: string, next = false) {
  return (
    (next
      ? text.length <= 4096 && new TextEncoder().encode(text).length <= 4096
      : text.length <= 384) &&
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
    suggestion.length > 160 ||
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
