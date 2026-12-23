import type { WebContents } from 'electron';
import type { BrowserIssue, PointTarget } from './types';

// Never forward headers, query strings, fragments or raw API payloads to chat.
export function scrub(text: string) {
  return text
    .slice(0, 2400)
    .replace(
      /(?:authorization|cookie|password|passwd|secret|token|api[-_]?key|session[_-]?id|bearer)\b.*/gi,
      '[redacted]',
    )
    .replace(/[?#][^\s)]*/g, '')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, '[email]')
    .replace(/[A-Za-z0-9_-]{28,}/g, '[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 320);
}
function endpoint(raw: string) {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol)
      ? scrub(url.origin + url.pathname)
      : url.protocol;
  } catch {
    return '';
  }
}
export function payloadSummary(raw?: string) {
  if (!raw || raw.length > 32768) return '';
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
    const fields = Object.keys(obj)
      .filter(
        (key) =>
          /^[a-zA-Z_][\w-]{0,36}$/.test(key) &&
          !/pass|auth|secret|cookie|token|key|session|email|phone/i.test(key),
      )
      .slice(0, 14);
    return fields
      .map((key) => {
        const value = obj[key];
        const safeCode =
          (typeof value === 'string' || typeof value === 'number') &&
          /^(code|status|error_code)$/i.test(key) &&
          /^(?:[A-Z_]{2,24}|\d{3})$/.test(String(value));
        return (
          key +
          ': ' +
          (safeCode ? value : Array.isArray(value) ? 'array' : typeof value)
        );
      })
      .join(', ');
  } catch {
    return '';
  }
}

export class FeedbackLog {
  constructor(private readonly responses = true) {}
  private rows = new Map<string, BrowserIssue>();
  private pending = new Map<
    string,
    { label: string; request: string; row?: BrowserIssue }
  >();
  private seq = 0;
  clear(kind?: BrowserIssue['kind']) {
    if (!kind) {
      this.rows.clear();
      this.pending.clear();
      return;
    }
    for (const [key, row] of this.rows)
      if (row.kind === kind) this.rows.delete(key);
  }
  list() {
    return [...this.rows.values()].reverse();
  }
  private add(kind: BrowserIssue['kind'], title: string, detail: string) {
    const key = JSON.stringify([kind, title, detail]);
    const row = this.rows.get(key) ?? {
      kind,
      title,
      detail,
      count: 0,
      id: String(++this.seq),
    };
    row.count++;
    this.rows.delete(key);
    this.rows.set(key, row);
    if (this.rows.size > 40) this.rows.delete(this.rows.keys().next().value!);
    return row;
  }
  // Protocol parameters originate in Electron's debugger message callback.
  event(wc: WebContents, method: string, p: any, changed: () => void) {
    if (
      method === 'Runtime.exceptionThrown' ||
      (method === 'Runtime.consoleAPICalled' && p.type === 'error') ||
      (method === 'Log.entryAdded' &&
        p.entry?.level === 'error' &&
        p.entry.source !== 'network')
    ) {
      const e = p.exceptionDetails ?? p.entry ?? p;
      const message =
        e.exception?.description ??
        e.text ??
        e.args
          ?.slice(0, 8)
          .map((a: any) => a.value ?? a.description)
          .join(' ');
      const stack = (e.stackTrace?.callFrames ?? [])
        .slice(0, 10)
        .map(
          (f: any) =>
            scrub(f.functionName || '(anonymous)').slice(0, 64) +
            ' ' +
            endpoint(f.url) +
            ':' +
            (Number(f.lineNumber) + 1) +
            ':' +
            (Number(f.columnNumber) + 1),
        )
        .join('\n');
      this.add(
        'console',
        scrub(String(message ?? 'Error').split('\n')[0]),
        stack || endpoint(e.url),
      );
      changed();
      return;
    }
    const id = p.requestId;
    if (!id) return;
    if (method === 'Network.requestWillBeSent') {
      this.pending.set(id, {
        label: scrub(p.request.method) + ' ' + endpoint(p.request.url),
        request: payloadSummary(p.request.postData),
      });
      if (this.pending.size > 400)
        this.pending.delete(this.pending.keys().next().value!);
      return;
    }
    const req = this.pending.get(id);
    if (!req) return;
    if (method === 'Network.responseReceived' && p.response.status >= 400) {
      req.row = this.add(
        'network',
        p.response.status + ' ' + req.label,
        req.request ? 'Request { ' + req.request + ' }' : '',
      );
      if (!this.responses || !/json/i.test(p.response.mimeType))
        req.row = undefined;
      changed();
    } else if (
      method === 'Network.loadingFailed' ||
      method === 'Network.loadingFinished'
    ) {
      this.pending.delete(id);
      if (method === 'Network.loadingFailed' && !p.canceled && !req.row) {
        this.add(
          'network',
          scrub(p.errorText || 'Failed') + ' ' + req.label,
          req.request,
        );
        changed();
      } else if (
        method === 'Network.loadingFinished' &&
        req.row &&
        p.encodedDataLength > 0 &&
        p.encodedDataLength <= 32768
      ) {
        const row = req.row;
        void wc.debugger
          .sendCommand('Network.getResponseBody', { requestId: id })
          .then((r) => {
            const summary = !r.base64Encoded && payloadSummary(r.body);
            if (
              summary &&
              this.rows.get(
                JSON.stringify([row.kind, row.title, row.detail]),
              ) === row
            ) {
              row.response = 'Response { ' + summary + ' }';
              changed();
            }
          })
          .catch(() => {});
      }
    }
  }
}

// Serialized into the inspected page. Only numeric coordinates cross into this expression.
function pick(x: number, y: number, full: boolean) {
  const vw = window.visualViewport?.width || innerWidth,
    vh = window.visualViewport?.height || innerHeight;
  const node = document.elementFromPoint(x * vw, y * vh);
  if (!node) return null;
  const r = node.getBoundingClientRect();
  const bounds = {
    x: Math.max(0, r.left),
    y: Math.max(0, r.top),
    width: Math.min(vw, r.right) - Math.max(0, r.left),
    height: Math.min(vh, r.bottom) - Math.max(0, r.top),
  };
  if (bounds.width < 1 || bounds.height < 1) return null;
  const tag = node.localName;
  const base = {
    tag,
    x: bounds.x / vw,
    y: bounds.y / vh,
    w: bounds.width / vw,
    h: bounds.height / vh,
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
  if (!full) return base;
  const parts: string[] = [];
  for (
    let el: Element | null = node;
    el && parts.length < 7;
    el = el.parentElement
  ) {
    if (el.id && /^[a-z][\w-]{0,48}$/i.test(el.id)) {
      parts.unshift('#' + CSS.escape(el.id));
      break;
    }
    const parent: Element | null = el.parentElement;
    const siblings = parent
      ? Array.from(parent.children).filter((a) => a.localName === el!.localName)
      : [];
    const cls = Array.from(el.classList)
      .filter((c) => /^[a-z][\w-]{0,36}$/i.test(c))
      .slice(0, 2);
    parts.unshift(
      el.localName +
        cls.map((c) => '.' + CSS.escape(c)).join('') +
        (siblings.length > 1
          ? ':nth-of-type(' + (siblings.indexOf(el) + 1) + ')'
          : ''),
    );
  }
  const css = getComputedStyle(node);
  const styles = Object.fromEntries(
    [
      'display',
      'color',
      'background-color',
      'font-size',
      'font-weight',
      'padding',
      'margin',
      'border-radius',
      'gap',
      'align-items',
    ].map((k) => [k, css.getPropertyValue(k).slice(0, 80)]),
  );
  let source = '',
    component = '';
  try {
    const key = Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
    let fiber = key && (node as any)[key];
    for (let i = 0; fiber && i < 32; i++, fiber = fiber.return) {
      if (!component && typeof fiber.type !== 'string')
        component = String(
          fiber.type?.displayName || fiber.type?.name || '',
        ).slice(0, 80);
      const debug = fiber._debugSource;
      if (
        !source &&
        typeof debug?.fileName === 'string' &&
        Number.isInteger(debug.lineNumber)
      )
        source =
          debug.fileName.split(/[\\/]/).slice(-4).join('/') +
          ':' +
          debug.lineNumber;
      if (source && component) break;
    }
  } catch {
    /* Production builds can omit React metadata. */
  }
  const sensitive = Array.from(
    document.querySelectorAll(
      'input[type=password],input[autocomplete*=cc-],input[autocomplete=one-time-code],iframe,[data-private]',
    ),
  ).some((el) => {
    const b = el.getBoundingClientRect();
    return (
      b.right > r.left &&
      b.left < r.right &&
      b.bottom > r.top &&
      b.top < r.bottom
    );
  });
  return {
    ...base,
    selector: parts.join(' > '),
    dom: {
      parent: node.parentElement?.localName,
      role: node.getAttribute('role')?.slice(0, 40),
      type: node.getAttribute('type')?.slice(0, 40),
      disabled: node.matches(':disabled, [aria-disabled=true]'),
      children: Array.from(node.children)
        .slice(0, 8)
        .map((child) => child.localName),
    },
    source,
    component,
    styles,
    viewport: vw + '×' + vh,
    clip: sensitive
      ? null
      : {
          ...bounds,
          x: bounds.x + scrollX,
          y: bounds.y + scrollY,
          scale: Math.min(1, 900 / Math.max(bounds.width, bounds.height)),
        },
  };
}

export async function inspectPoint(
  wc: WebContents,
  x: number,
  y: number,
  full: boolean,
): Promise<PointTarget | null> {
  if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n < 1)) return null;
  const url = wc.getURL();
  if (!/^https?:/.test(url)) return null;
  const result = await wc.debugger.sendCommand('Runtime.evaluate', {
    expression:
      '(' + pick.toString() + ')(' + x + ',' + y + ',' + Boolean(full) + ')',
    returnByValue: true,
    timeout: 750,
  });
  if (!result.result?.value || wc.getURL() !== url) return null;
  const { clip, ...target } = result.result.value;
  // A page may override its own DOM APIs. Only allow a crop returned by Chromium.
  delete target.png;
  if (
    full &&
    clip &&
    [clip.x, clip.y, clip.width, clip.height, clip.scale].every(
      Number.isFinite,
    ) &&
    clip.width > 0 &&
    clip.height > 0 &&
    clip.width <= 16384 &&
    clip.height <= 16384 &&
    clip.scale > 0 &&
    clip.scale <= 1
  ) {
    const shot = await wc.debugger
      .sendCommand('Page.captureScreenshot', {
        format: 'png',
        clip,
        captureBeyondViewport: true,
      })
      .catch(() => null);
    if (shot?.data?.length < 4 * 1024 * 1024) target.png = shot.data;
  }
  return wc.getURL() === url ? { ...target, url: endpoint(url) } : null;
}
