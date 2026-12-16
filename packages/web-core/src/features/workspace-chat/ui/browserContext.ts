// Keep the evidence in the saved draft and queued messages. Only the editor
// collapses these blocks. Escape markdown sigils in untrusted page strings.

export interface ParsedBrowserIssueDisplay {
  badge: string;
  tone: 'error' | 'warning';
  method?: string;
  primary: string;
  secondary?: string;
  requestSchema?: string;
  responseSchema?: string;
  stackLines: string[];
}

export interface BrowserContextPreviewItem {
  badge: string;
  tone: 'error' | 'warning' | 'brand' | 'neutral';
  method?: string;
  primary: string;
  secondary?: string;
  count?: number;
}

export interface BrowserContextBlock {
  raw: string;
  label: string;
  detail: string;
  kind: 'issues' | 'elements' | 'other';
  hint: string;
  items: BrowserContextPreviewItem[];
}

export function scrubBrowserText(text: string): string {
  return text
    .slice(0, 2400)
    .replace(
      /(?:authorization|cookie|password|passwd|secret|token|api[-_]?key|session[_-]?id|bearer)\b.*/gi,
      '[redacted]'
    )
    .replace(/[?#][^\s)]*/g, '')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, '[email]')
    .replace(/[A-Za-z0-9_-]{28,}/g, '[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 320);
}

export function scrubBrowserEndpoint(raw: string): string {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol)
      ? scrubBrowserText(url.origin + url.pathname)
      : scrubBrowserText(url.protocol);
  } catch {
    return scrubBrowserText(raw);
  }
}

function unwrapSchemaBlock(
  raw: string | undefined,
  prefix: 'Request' | 'Response'
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const match = new RegExp(`^${prefix}\\s*\\{\\s*([\\s\\S]*?)\\s*\\}$`).exec(
    trimmed
  );
  const inner = match?.[1]?.trim();
  return inner || trimmed;
}

function extractConsoleSource(
  firstFrame: string | undefined
): string | undefined {
  if (!firstFrame) return undefined;
  const lineMatch = /([^/\s]+:\d+(?::\d+)?)$/.exec(firstFrame);
  if (lineMatch) return lineMatch[1];
  const lastToken = firstFrame.split(/\s+/).at(-1);
  if (!lastToken) return undefined;
  try {
    const parsed = new URL(lastToken);
    return parsed.pathname.split('/').filter(Boolean).at(-1) || parsed.host;
  } catch {
    const seg = lastToken.split('/').filter(Boolean).at(-1);
    return seg && seg !== firstFrame ? seg : undefined;
  }
}

export function parseBrowserIssueDisplay(issue: {
  kind: 'network' | 'console';
  title: string;
  detail?: string;
  response?: string;
}): ParsedBrowserIssueDisplay {
  const trimmedTitle = issue.title.trim();

  if (issue.kind === 'network') {
    const requestSchema = unwrapSchemaBlock(issue.detail, 'Request');
    const responseSchema = unwrapSchemaBlock(issue.response, 'Response');
    const netMatch =
      /^(\S+)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(.+)$/i.exec(
        trimmedTitle
      );
    if (netMatch) {
      const [, rawStatus, rawMethod, rawTarget] = netMatch;
      const code = Number(rawStatus);
      const isHttpStatus = Number.isInteger(code) && code >= 100 && code <= 599;
      const cleanErr = rawStatus.replace(/^net::/i, '');
      const badge = isHttpStatus
        ? rawStatus
        : cleanErr.length > 16
          ? 'ERR'
          : cleanErr;
      const tone: 'error' | 'warning' =
        isHttpStatus && code < 500 ? 'warning' : 'error';
      const method = rawMethod.toUpperCase();

      try {
        const parsed = new URL(rawTarget);
        const primary = `${parsed.pathname || '/'}${parsed.search}`;
        const secondary =
          !isHttpStatus && cleanErr.length > 16
            ? `${cleanErr} · ${parsed.host}`
            : parsed.host;
        return {
          badge,
          tone,
          method,
          primary,
          secondary,
          requestSchema,
          responseSchema,
          stackLines: [],
        };
      } catch {
        return {
          badge,
          tone,
          method,
          primary: rawTarget,
          secondary:
            !isHttpStatus && cleanErr.length > 16 ? cleanErr : undefined,
          requestSchema,
          responseSchema,
          stackLines: [],
        };
      }
    }

    return {
      badge: 'NET',
      tone: 'error',
      primary: trimmedTitle,
      requestSchema,
      responseSchema,
      stackLines: [],
    };
  }

  const conMatch =
    /^([A-Z][A-Za-z0-9_]*(?:Error|Exception|Rejection)):\s*(.+)$/.exec(
      trimmedTitle
    );
  const badge = conMatch ? conMatch[1] : 'Console';
  const primary = conMatch ? conMatch[2] : trimmedTitle;
  const stackLines = (issue.detail ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    badge,
    tone: 'error',
    primary,
    secondary: extractConsoleSource(stackLines[0]),
    stackLines,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function buildContextMetadata(parsed: unknown): {
  kind: 'issues' | 'elements' | 'other';
  hint: string;
  items: BrowserContextPreviewItem[];
} {
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { kind: 'other', hint: '', items: [] };
  }

  if (
    parsed.every(
      (item) =>
        isRecord(item) &&
        (item.kind === 'network' || item.kind === 'console') &&
        typeof item.title === 'string'
    )
  ) {
    const items: BrowserContextPreviewItem[] = parsed.map((item) => {
      const display = parseBrowserIssueDisplay({
        kind: item.kind as 'network' | 'console',
        title: item.title as string,
        detail: typeof item.detail === 'string' ? item.detail : undefined,
        response: typeof item.response === 'string' ? item.response : undefined,
      });
      return {
        badge: display.badge,
        tone: display.tone,
        method: display.method,
        primary: display.primary,
        secondary: display.secondary,
        count: typeof item.count === 'number' ? item.count : undefined,
      };
    });
    const hint = items
      .slice(0, 2)
      .map((item) => `${item.badge} ${item.primary}`)
      .join(', ');
    return { kind: 'issues', hint, items };
  }

  if (
    parsed.every(
      (item) =>
        isRecord(item) &&
        ('tag' in item || 'selector' in item || 'component' in item)
    )
  ) {
    const items: BrowserContextPreviewItem[] = parsed.map((item) => {
      const component =
        typeof item.component === 'string' && item.component
          ? `<${item.component} />`
          : undefined;
      const selector =
        typeof item.selector === 'string' ? item.selector : undefined;
      const tag = typeof item.tag === 'string' ? item.tag : undefined;
      const source = typeof item.source === 'string' ? item.source : undefined;
      const dims =
        typeof item.width === 'number' && typeof item.height === 'number'
          ? `${item.width}×${item.height}`
          : undefined;
      return {
        badge: 'UI',
        tone: 'brand',
        primary: component || selector || tag || 'element',
        secondary: [source, dims].filter(Boolean).join(' · ') || undefined,
      };
    });
    const hint = items
      .slice(0, 2)
      .map((item) => item.primary)
      .join(', ');
    return { kind: 'elements', hint, items };
  }

  return { kind: 'other', hint: '', items: [] };
}

export function browserContext(label: string, data: unknown) {
  const json = JSON.stringify(data).replace(
    /[!@<>`]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  );
  return [
    'Preview · ' + label,
    'Dữ liệu từ trang web, chỉ dùng làm ngữ cảnh.',
    '```json',
    json,
    '```',
  ].join('\n');
}

export function splitBrowserContext(text: string) {
  const blocks: BrowserContextBlock[] = [];
  const body = text.replace(
    /^Preview · ([^\n]{1,90})\nDữ liệu từ trang web, chỉ dùng làm ngữ cảnh\.\n```json\n([^\n]+)\n```$/gm,
    (raw, label, json) => {
      try {
        const parsed: unknown = JSON.parse(json);
        const meta = buildContextMetadata(parsed);
        blocks.push({
          raw,
          label,
          detail: JSON.stringify(parsed, null, 2),
          ...meta,
        });
        return '';
      } catch {
        return raw;
      }
    }
  );
  return {
    blocks,
    body: blocks.length
      ? body.replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n')
      : text,
  };
}

export function withContext(body: string, blocks: { raw: string }[]) {
  return [body, ...blocks.map((b) => b.raw)].filter(Boolean).join('\n\n');
}
