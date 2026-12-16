// Keep drafts and previous messages in this editor's memory only.
export function eligible(text: string) {
  return (
    text.length <= 384 &&
    text.trim().length >= 3 &&
    !/^[!>$<]|[@#\u202a-\u202e\u2066-\u2069]|[\r\n`]|(?:^|\s)\/|https?:|\b(?:password|secret|api[_ -]?key|authorization|bearer|private key|access[_ -]?token)\b|[\w-]{32,}/i.test(
      text.trimStart()
    )
  );
}

export function localSuffix(prefix: string, history: string[]) {
  const lower = prefix.toLowerCase();
  for (const message of history) {
    if (
      message.length > prefix.length &&
      message.toLowerCase().startsWith(lower)
    ) {
      return Array.from(message.slice(prefix.length)).slice(0, 120).join('');
    }
  }
  return '';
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
