// A CDP session is disposable. The target URL belongs to one particular tab
// in the browser that chrome-owner launched. Never fall back to another tab.
const replayable = new Set([
  'Page.captureScreenshot',
  'Page.getLayoutMetrics',
  'Page.getFrameTree',
  'Emulation.setDeviceMetricsOverride',
  'Emulation.clearDeviceMetricsOverride',
]);
const settings = new Map([
  ['Emulation.setDeviceMetricsOverride', 'metrics'],
  ['Emulation.clearDeviceMetricsOverride', 'metrics'],
  ['Fetch.enable', 'fetch'],
  ['Fetch.disable', 'fetch'],
]);

class Disconnected extends Error {}

// A delayed timer after resume is not evidence that Chrome is hung. Count
// ordinary ticks only, including when a command was in flight during sleep.
export function activeTimeout(ms, expire) {
  let last = performance.now();
  let timer;
  const schedule = () => {
    const step = Math.min(1000, ms);
    timer = setTimeout(() => {
      const now = performance.now();
      const elapsed = now - last;
      last = now;
      ms -= elapsed - step >= 30000 ? 0 : Math.max(1, elapsed);
      if (ms <= 0) expire();
      else schedule();
    }, step);
  };
  schedule();
  return () => clearTimeout(timer);
}

export class CdpTransport {
  #url;
  #emit;
  #socket;
  #connecting;
  #closed = false;
  #next = 1;
  #pending = new Map();
  #restore = new Map();
  #timeout;
  #lastReply = 0;

  constructor(url, emit, { commandTimeoutMs = 30000 } = {}) {
    this.#url = url;
    this.#emit = emit;
    this.#timeout = commandTimeoutMs;
  }

  #drop(ws, reason) {
    if (ws !== this.#socket) return;
    this.#socket = undefined;
    for (const call of this.#pending.values()) {
      call.cancel();
      call.reject(new Disconnected(reason));
    }
    this.#pending.clear();
    ws.close();
  }

  #message(ws, event) {
    if (ws !== this.#socket) return;
    const msg = JSON.parse(event.data);
    if (msg.method) return this.#emit(msg.method, msg.params);
    const call = this.#pending.get(msg.id);
    if (!call) return;
    this.#lastReply = Date.now();
    this.#pending.delete(msg.id);
    call.cancel();
    if (msg.error)
      call.reject(new Error(msg.error.message + ' (' + msg.error.code + ')'));
    else call.resolve(msg.result);
  }

  #request(ws, method, params = {}, timeout = this.#timeout) {
    if (this.#socket !== ws || ws.readyState !== WebSocket.OPEN)
      return Promise.reject(new Disconnected('Chrome socket is not open'));
    const id = this.#next++;
    const message = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const cancel = activeTimeout(timeout, () =>
        this.#drop(ws, 'Chrome stopped responding to ' + method)
      );
      this.#pending.set(id, { resolve, reject, cancel });
      try {
        ws.send(message);
      } catch {
        this.#drop(ws, 'Chrome send failed');
      }
    });
  }

  async #open() {
    const ws = new WebSocket(this.#url);
    this.#socket = ws;
    ws.addEventListener('message', (e) => this.#message(ws, e));
    const lost = () => this.#drop(ws, 'Chrome connection lost');
    ws.addEventListener('close', lost);
    ws.addEventListener('error', lost);
    try {
      await new Promise((resolve, reject) => {
        const cancel = activeTimeout(Math.min(5000, this.#timeout), () =>
          reject(new Disconnected('Chrome handshake timed out'))
        );
        // A WebSocket close or error also rejects the handshake.
        this.#pending.set(0, { cancel, reject });
        ws.addEventListener(
          'open',
          () => {
            if (this.#socket !== ws) return;
            cancel();
            this.#pending.delete(0);
            resolve();
          },
          { once: true }
        );
      });
      await this.#request(ws, 'Page.enable');
      await this.#request(ws, 'Runtime.enable');
      for (const { method, params } of this.#restore.values())
        await this.#request(ws, method, params);
      return ws;
    } catch (error) {
      this.#drop(ws, 'Chrome initialization failed');
      throw error;
    }
  }

  async #ready() {
    if (this.#closed) throw new Error('Chrome page closed');
    if (this.#connecting) return this.#connecting;
    const ws = this.#socket;
    if (ws?.readyState === WebSocket.OPEN) {
      if (Date.now() - this.#lastReply < 30000) return ws;
      // Probe an idle socket before dispatching a possibly mutating command.
      this.#connecting = this.#request(
        ws,
        'Page.getFrameTree',
        {},
        Math.min(3000, this.#timeout)
      ).then(() => ws);
    } else {
      if (ws) this.#drop(ws, 'Chrome connection lost');
      this.#connecting = this.#open();
    }
    try {
      return await this.#connecting;
    } finally {
      this.#connecting = undefined;
    }
  }

  async send(method, params = {}) {
    for (let attempt = 0; ; attempt++) {
      let dispatched = false;
      try {
        const ws = await this.#ready();
        if (ws !== this.#socket || ws.readyState !== WebSocket.OPEN)
          throw new Disconnected('Chrome connection lost before send');
        dispatched = true;
        const result = await this.#request(ws, method, params);
        const key = settings.get(method);
        if (key) {
          if (
            method === 'Fetch.disable' ||
            method === 'Emulation.clearDeviceMetricsOverride'
          )
            this.#restore.delete(key);
          else
            this.#restore.set(key, { method, params: structuredClone(params) });
        }
        return result;
      } catch (error) {
        if (this.#closed)
          throw new Error('Chrome page closed', { cause: error });
        if (!(error instanceof Disconnected)) throw error;
        if (dispatched && !replayable.has(method))
          throw new Error(
            method + ' interrupted; outcome unknown, not replayed',
            { cause: error }
          );
        if (attempt >= 1) throw error;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
  }

  get closed() {
    return this.#closed;
  }

  close() {
    this.#closed = true;
    if (this.#socket) this.#drop(this.#socket, 'Chrome page closed');
  }
}
