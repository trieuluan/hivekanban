import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import type { SafeStorage } from 'electron';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';

const origin = 'chrome-extension://aibbbikelcfjhkmkdekgiflpibkkmehg';
type Request = {
  id: string;
  execution: string;
  role: string;
  workspace: string;
  params: { action: string; op?: string };
};

export class ChromeBridge {
  private listener?: WebSocketServer;
  private peer?: WebSocket;
  private ready = false;
  private enrollment?: NodeJS.Timeout;
  private runs = new Set<string>();
  private pending = new Map<
    string,
    {
      execution: string;
      finish: (error?: string, result?: unknown) => void;
    }
  >();

  private store?: {
    file: string;
    vault: Pick<SafeStorage, 'encryptString' | 'decryptString'>;
  };
  private retry?: NodeJS.Timeout;

  async restore(
    file: string,
    vault: Pick<SafeStorage, 'encryptString' | 'decryptString'>
  ) {
    this.store = { file, vault };
    if (!existsSync(file)) return;
    const code = vault.decryptString(readFileSync(file));
    if (!/^[1-9]\d{0,4}:[0-9a-f]{64}$/.test(code))
      throw Error('Invalid Chrome pairing');
    const [port, key] = code.split(':');
    try {
      await this.listen(Number(port), key);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      this.retry = setTimeout(
        () =>
          void this.restore(file, vault).catch(() =>
            console.warn('Cannot restore Chrome pairing')
          ),
        15000
      );
    }
  }

  async pair() {
    this.unpair();
    return this.listen(0, randomBytes(32).toString('hex'));
  }

  private async listen(port: number, key: string) {
    let fresh = port === 0;
    const listener = new WebSocketServer({
      host: '127.0.0.1',
      port,
      maxPayload: 2 * 1024 * 1024,
      verifyClient: (info: { origin: string }) => info.origin === origin,
    });
    this.listener = listener;
    if (fresh)
      this.enrollment = setTimeout(() => {
        if (this.listener === listener && fresh) this.stop();
      }, 120000);
    listener.on('connection', (ws) => {
      const challenge = randomBytes(24).toString('hex');
      const sign = (message: string) =>
        createHmac('sha256', key).update(message).digest('hex');
      const deadline = setTimeout(() => ws.terminate(), 5000);
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        clearTimeout(deadline);
        if (this.peer !== ws) return;
        this.ready = false;
        this.peer = undefined;
        for (const call of this.pending.values())
          call.finish('Chrome disconnected. Check state before retrying.');
      });
      ws.send(JSON.stringify({ challenge }));
      ws.on('message', (raw) => {
        try {
          if (listener !== this.listener) return ws.terminate();
          const msg = JSON.parse(raw.toString());
          if (this.peer !== ws) {
            const expected = sign('extension:' + challenge + ':' + msg.nonce);
            if (
              this.peer ||
              !/^[a-f0-9]{48}$/.test(msg.nonce) ||
              typeof msg.proof !== 'string' ||
              msg.proof.length !== expected.length ||
              !timingSafeEqual(Buffer.from(msg.proof), Buffer.from(expected))
            )
              return ws.terminate();

            const proof = sign('desktop:' + msg.nonce + ':' + challenge);
            const enroll = fresh;
            if (enroll) {
              const addr = listener.address();
              if (!this.store || !addr || typeof addr === 'string')
                throw Error('Pairing store unavailable');
              const { file, vault } = this.store;
              const next = sign('pair:' + challenge + ':' + msg.nonce);
              const encrypted = vault.encryptString(addr.port + ':' + next);
              const temp = file + '.' + randomBytes(8).toString('hex');
              writeFileSync(temp, encrypted, { mode: 0o600, flag: 'wx' });
              try {
                renameSync(temp, file);
              } finally {
                rmSync(temp, { force: true });
              }
              key = next;
              clearTimeout(this.enrollment);
              fresh = false;
            }
            this.peer = ws;
            ws.send(
              JSON.stringify({
                proof,
                enroll,
                runs: [...this.runs],
              })
            );
            return;
          }
          if (msg.ready === true) {
            clearTimeout(deadline);
            this.ready = true;
            return;
          }
          if (msg.unpair === true) return this.unpair();
          if (msg.ping) return ws.send('{"pong":true}');
          this.pending.get(msg.id)?.finish(msg.error, msg.result);
        } catch {
          ws.terminate();
        }
      });
    });
    await once(listener, 'listening');
    const addr = listener.address();
    if (this.listener !== listener || !addr || typeof addr === 'string')
      throw Error('Cannot start Chrome bridge');
    return addr.port + ':' + key;
  }

  async execute(req: Request) {
    const ws = this.peer;
    if (!this.ready || !ws || ws.readyState !== WebSocket.OPEN)
      throw Error('Pair HiveDeck Companion from the HiveKanban menu first.');
    if ([...this.pending.values()].some((c) => c.execution === req.execution))
      throw Error('A Chrome action is already pending for this execution.');
    this.runs.add(req.execution);
    return new Promise<unknown>((resolve, reject) => {
      const finish = (error?: string, result?: unknown) => {
        clearTimeout(timer);
        this.pending.delete(req.id);
        if (error) reject(Error(String(error)));
        else resolve(result);
      };
      const timer = setTimeout(
        () => {
          this.send({ cancel: req.id });
          finish('Chrome timeout. Verify before retrying.');
        },
        ['click', 'key', 'drag', 'select'].includes(req.params.op ?? '')
          ? 105000
          : 12000
      );
      this.pending.set(req.id, { execution: req.execution, finish });
      ws.send(JSON.stringify(req));
    });
  }

  private send(data: object) {
    if (this.peer?.readyState === WebSocket.OPEN)
      this.peer.send(JSON.stringify(data));
  }

  end(execution: string) {
    if (!this.runs.delete(execution)) return;
    for (const call of this.pending.values())
      if (call.execution === execution) call.finish('Execution ended');
    this.send({ ended: execution });
  }

  reset() {
    for (const run of this.runs) this.end(run);
  }

  unpair() {
    this.stop(true);
    if (this.store) rmSync(this.store.file, { force: true });
  }

  stop(forget = false) {
    clearTimeout(this.enrollment);
    clearTimeout(this.retry);
    this.ready = false;
    this.reset();
    const listener = this.listener;
    this.listener = undefined;
    this.peer = undefined;
    listener?.clients.forEach((client) =>
      client.close(1000, forget ? 'unpaired' : 'shutdown')
    );
    listener?.close();
  }
}
