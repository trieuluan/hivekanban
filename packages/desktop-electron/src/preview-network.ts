import type { WebContents } from 'electron';

export interface NetworkRequest {
  origin?: string;
  start_path?: string;
  routes?: Record<string, unknown>;
  reload?: boolean;
  mode?: string;
  request_id?: string;
  clear?: boolean;
}

type Entry = Record<string, unknown>;
function localOrigin(wc: WebContents) {
  const url = new URL(wc.getURL());
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw Error('Requires a loopback QA tab');
  return url.origin;
}
function jsonBody(raw: unknown) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65536) return null;
  try {
    return JSON.parse(raw, (key, v) =>
      /auth|password|secret|token|cookie|key|session/i.test(key)
        ? '[redacted]'
        : v
    );
  } catch {
    return null;
  }
}

// One instance per webContents. Never put response bodies or headers into the log.
export class PreviewNetwork {
  private log: Entry[] = [];
  private frames: Entry[] = [];
  get hasFixtures() {
    return this.fixtures.size > 0;
  }
  private fixtures = new Map<string, unknown>();
  private origin = '';
  private throttled = false;
  private timer?: NodeJS.Timeout;
  summary() {
    return this.log
      .filter((r) => r.path)
      .slice(-40)
      .map((r) =>
        [
          r.status ?? (r.error ? 'ERR' : '…'),
          r.method ?? 'WS',
          String(r.path).slice(0, 120),
          r.duration_ms != null ? r.duration_ms + ' ms' : '',
          r.mocked ? 'mock' : '',
        ].join(' ')
      );
  }
  private record(entry: Entry) {
    this.log.push(entry);
    if (this.log.length > 200) this.log.shift();
  }
  private find(id: string) {
    return this.log
      .slice()
      .reverse()
      .find((e) => e.request_id === id);
  }
  event(wc: WebContents, method: string, p: Record<string, any>) {
    if (method === 'Fetch.requestPaused') {
      void this.intercept(wc, p).catch(() =>
        wc.debugger
          .sendCommand('Fetch.failRequest', {
            requestId: p.requestId,
            errorReason: 'Failed',
          })
          .catch(() => {})
      );
    } else if (method === 'Network.requestWillBeSent') {
      let url: URL;
      try {
        url = new URL(p.request.url);
      } catch {
        return;
      }
      if (!['http:', 'https:'].includes(url.protocol)) return;
      this.record({
        request_id: p.requestId,
        origin: url.origin,
        path: url.pathname,
        method: p.request.method,
        timestamp: p.timestamp,
        has_body: !!p.request.hasPostData,
      });
    } else if (method === 'Network.webSocketCreated') {
      try {
        const url = new URL(p.url);
        url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
        this.record({
          request_id: p.requestId,
          origin: url.origin,
          path: url.pathname,
          socket: true,
        });
      } catch {
        return;
      }
    } else if (
      method === 'Network.webSocketFrameReceived' ||
      method === 'Network.webSocketFrameSent'
    ) {
      const entry = this.find(p.requestId);
      if (
        entry?.socket &&
        p.response?.opcode === 1 &&
        Buffer.byteLength(p.response.payloadData ?? '') <= 4096 &&
        ['localhost', '127.0.0.1', '[::1]'].includes(
          new URL(String(entry.origin)).hostname
        )
      ) {
        const body = jsonBody(p.response.payloadData);
        if (body && typeof body === 'object') {
          this.frames.push({ socket_id: p.requestId, event: method, body });
          if (this.frames.length > 20) this.frames.shift();
        }
      }
      this.record({
        socket_id: p.requestId,
        event: method,
        timestamp: p.timestamp,
        size: Buffer.byteLength(p.response?.payloadData ?? ''),
      });
    } else if (
      [
        'Network.responseReceived',
        'Network.loadingFailed',
        'Network.loadingFinished',
      ].includes(method)
    ) {
      const entry = this.find(p.requestId);
      if (!entry) return;
      if (method === 'Network.responseReceived') {
        entry.status = p.response.status;
        entry.protocol = p.response.protocol;
        entry.cached = p.response.fromDiskCache;
        entry.timing = p.response.timing;
        entry.mime = p.response.mimeType;
      } else {
        entry.encoded_bytes = p.encodedDataLength;
        entry.duration_ms = Math.round(
          (p.timestamp - Number(entry.timestamp)) * 1000
        );
        entry.error = p.errorText ?? null;
      }
    }
  }
  private async intercept(wc: WebContents, p: Record<string, any>) {
    const requestId = p.requestId;
    if (!this.fixtures.size)
      return wc.debugger.sendCommand('Fetch.continueRequest', { requestId });
    const url = new URL(p.request.url);
    if (url.origin === this.origin && p.request.method === 'GET') {
      if (this.fixtures.has(url.pathname)) {
        const entry = this.find(p.networkId);
        if (entry) entry.mocked = true;
        return wc.debugger.sendCommand('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'application/json' },
            { name: 'Cache-Control', value: 'no-store' },
          ],
          body: Buffer.from(
            JSON.stringify(this.fixtures.get(url.pathname))
          ).toString('base64'),
        });
      }
      if (
        url.pathname !== '/api' &&
        !url.pathname.startsWith('/api/') &&
        !['XHR', 'Fetch'].includes(p.resourceType)
      )
        return wc.debugger.sendCommand('Fetch.continueRequest', { requestId });
    }
    return wc.debugger.sendCommand('Fetch.failRequest', {
      requestId,
      errorReason: 'BlockedByClient',
    });
  }
  async requests(wc: WebContents, req: NetworkRequest) {
    const requestId = req.request_id;
    if (!requestId) {
      const requests = this.log.slice();
      if (req.clear) {
        this.log = [];
        this.frames = [];
      }
      return { requests, mock_paths: [...this.fixtures.keys()] };
    }
    const entry = this.find(requestId);
    if (!entry || entry.origin !== localOrigin(wc))
      throw Error('Unknown request or origin mismatch');
    const detail = { ...entry };
    if (entry.socket)
      detail.frames = this.frames.filter((f) => f.socket_id === requestId);
    if (entry.has_body) {
      const data = await wc.debugger
        .sendCommand('Network.getRequestPostData', { requestId })
        .catch(() => null);
      detail.payload = jsonBody(data?.postData);
    }
    if (String(entry.mime).includes('json')) {
      const res = await wc.debugger.sendCommand('Network.getResponseBody', {
        requestId,
      });
      detail.body = jsonBody(res.body);
    }
    return detail;
  }
  private expire(wc: WebContents) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.reset(wc).catch(() => {});
    }, 300000);
    this.timer.unref();
  }
  async mock(wc: WebContents, req: NetworkRequest) {
    const start = req.start_path;
    if (
      start != null &&
      (wc.getURL() !== 'about:blank' ||
        req.reload ||
        !start.startsWith('/') ||
        start.startsWith('//') ||
        start.includes('\\'))
    )
      throw Error(
        'Use a same-origin start path from about:blank without reload'
      );
    const origin =
      start == null ? localOrigin(wc) : new URL(req.origin + start).origin;
    if (
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname) ||
      !/^https?:/.test(origin)
    )
      throw Error('Expected a loopback QA origin');
    const routes = Object.entries(req.routes ?? {});
    if (
      origin !== req.origin ||
      !routes.length ||
      routes.length > 40 ||
      routes.some(
        ([path]) =>
          !path.startsWith('/api/') || new URL(path, origin).pathname !== path
      )
    )
      throw Error('Expected exact local origin and /api/ paths');
    await wc.debugger.sendCommand('Network.setBypassServiceWorker', {
      bypass: true,
    });
    try {
      await wc.debugger.sendCommand('Fetch.enable', {
        patterns: [{ urlPattern: '*', requestStage: 'Request' }],
      });
    } catch (e) {
      await wc.debugger.sendCommand('Network.setBypassServiceWorker', {
        bypass: false,
      });
      throw e;
    }
    this.origin = origin;
    this.fixtures = new Map(routes);
    this.expire(wc);
    if (start != null) await wc.loadURL(origin + start);
    else if (req.reload)
      await wc.debugger.sendCommand('Page.reload', { ignoreCache: true });
    return { mock_paths: [...this.fixtures.keys()], expires_in_seconds: 300 };
  }
  async mode(wc: WebContents, mode?: string) {
    localOrigin(wc);
    if (!mode || !['online', 'offline', 'slow'].includes(mode))
      throw Error('Expected online, slow or offline');
    const slow = mode === 'slow';
    await wc.debugger.sendCommand('Network.emulateNetworkConditions', {
      offline: mode === 'offline',
      latency: slow ? 400 : 0,
      downloadThroughput: slow ? 64000 : -1,
      uploadThroughput: slow ? 32000 : -1,
    });
    this.throttled = mode !== 'online';
    this.expire(wc);
    return { mode };
  }
  async reset(wc: WebContents) {
    clearTimeout(this.timer);
    if (this.fixtures.size) {
      await wc.debugger.sendCommand('Fetch.disable');
      await wc.debugger.sendCommand('Network.setBypassServiceWorker', {
        bypass: false,
      });
      this.fixtures.clear();
    }
    if (this.throttled) {
      await wc.debugger.sendCommand('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      this.throttled = false;
    }
    return { ok: true };
  }
}
