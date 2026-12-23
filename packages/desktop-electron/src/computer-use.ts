import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import type {
  ComputerStatus,
  Grant,
  OwnerAction,
  Role,
} from '../../ui/src/lib/computerUse';

type Params = {
  action: string;
  grant?: string;
  session?: string;
  element?: string;
  text?: string;
  direction?: string;
};
type Request = {
  id: string;
  execution: string;
  workspace: string;
  role: Role;
  params: Params;
};
type Discovery = Pick<ComputerStatus, 'accessibility' | 'capture' | 'targets'>;
const IDLE = 120_000;
const TTL = 30 * 60_000;

class Helper {
  private readonly proc;
  private waiting?: {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
  };
  private ended = false;
  constructor(binary: string, args: string[]) {
    this.proc = spawn(binary, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME },
    });
    const lines = createInterface({ input: this.proc.stdout });
    lines.on('line', (line) => {
      const pending = this.waiting;
      this.waiting = undefined;
      try {
        const result = JSON.parse(line);
        if (result.error) pending?.reject(new Error(result.error));
        else pending?.resolve(result);
      } catch {
        pending?.reject(Error('Invalid macOS response'));
      }
    });
    this.proc.stdin.on('error', () => this.stop());
    this.proc.once('error', () => this.stop());
    this.proc.once('close', () => this.stop());
  }
  stop() {
    if (this.ended) return;
    this.ended = true;
    this.proc.kill('SIGKILL');
    this.waiting?.reject(Error('Desktop helper stopped. Verify state.'));
    this.waiting = undefined;
  }
  async call(params?: Params): Promise<unknown> {
    if (this.ended || this.waiting) throw Error('Desktop helper unavailable');
    const timer = setTimeout(() => this.stop(), params ? 10000 : 15000);
    try {
      return await new Promise((resolve, reject) => {
        this.waiting = { resolve, reject };
        if (params) this.proc.stdin.write(JSON.stringify(params) + '\n');
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

type Lease = {
  id: string;
  execution: string;
  workspace: string;
  idleUntil: number;
  helper: Helper;
  busy: boolean;
  started?: number;
  action: string;
};
type Permission = Omit<Grant, 'session'> & { lease?: Lease };

export class ComputerHost {
  private readonly grants = new Map<string, Permission>();
  private socket?: WebSocket;
  private timer?: NodeJS.Timeout;
  private retry?: NodeJS.Timeout;
  constructor(
    private binary: string,
    private ownPid = process.pid
  ) {}
  // Local owner UI only. Never forward command arguments, AX text or MCP credentials.
  onActivity?: () => void;

  sessions() {
    return [...this.grants.values()].flatMap(
      ({ lease, role, target, control }) =>
        lease?.started
          ? [
              {
                id: lease.id,
                role,
                name: target.name,
                control,
                started: lease.started,
                action: lease.action,
                busy: lease.busy,
                run: lease.execution.slice(0, 8),
              },
            ]
          : []
    );
  }

  private active(id: string) {
    return [...this.grants.values()].find(
      (g) => g.lease?.started && g.lease.id === id
    );
  }

  endSession(id: string, revoke: boolean) {
    const g = this.active(id);
    if (!g) return;
    if (revoke) {
      this.revision++;
      this.grants.delete(g.id);
      this.policy();
    }
    this.close(g);
  }

  // Only the owner panel receives a validated Chromium source ID. Check the OS
  // grant independently from the MCP helper, without touching lease.idleUntil.
  preview(
    id: string,
    signal: AbortSignal,
    source: (value: string | null) => void
  ) {
    const g = this.active(id);
    if (!g || signal.aborted) return;
    let helper: Helper | undefined;
    let timer: NodeJS.Timeout | undefined;
    const valid = () =>
      !signal.aborted &&
      g.lease?.id === id &&
      g.expires > Date.now() &&
      g.lease.idleUntil > Date.now();
    const stop = () => {
      clearTimeout(timer);
      helper?.stop();
    };
    signal.addEventListener('abort', stop, { once: true });
    const next = async () => {
      if (!valid()) return stop();
      let value: string | null = null;
      try {
        helper ??= new Helper(this.binary, [g.target.key]);
        const { windowID } = (await helper.call({ action: 'watch' })) as {
          windowID: number;
        };
        if (
          Number.isSafeInteger(windowID) &&
          windowID > 0 &&
          String(windowID) === g.target.key.split('-')[1]
        )
          value = 'window:' + windowID + ':0';
      } catch {
        helper?.stop();
        helper = undefined;
      }
      if (!valid()) return stop();
      source(value);
      timer = setTimeout(next, value ? 900 : 2000);
    };
    void next();
  }

  start(port: number, secret: string) {
    if (!secret) return;
    const connect = () => {
      const ws = new WebSocket(
        'ws://127.0.0.1:' + port + '/api/computer-use/host',
        { headers: { 'x-hivekanban-electron-secret': secret } }
      );
      this.socket = ws;
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        if (this.socket !== ws) return;
        this.socket = undefined;
        this.clear();
        this.retry = setTimeout(connect, 2000);
      });
      ws.on('message', async (raw) => {
        if (this.socket !== ws) return;
        let req: Request & { ended?: string };
        try {
          req = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (req.ended) {
          this.finish(req.ended);
          return;
        }
        let response;
        try {
          response = { id: req.id, result: await this.execute(req) };
        } catch (e) {
          response = {
            id: req.id,
            error: e instanceof Error ? e.message : 'Computer Use failed',
          };
        }
        if (this.socket === ws && ws.readyState === WebSocket.OPEN)
          ws.send(JSON.stringify(response));
      });
    };
    connect();
    this.timer = setInterval(() => this.expire(), 1000);
  }
  shutdown() {
    clearInterval(this.timer);
    clearTimeout(this.retry);
    const old = this.socket;
    this.socket = undefined;
    old?.terminate();
    this.clear();
  }
  private policy() {
    const roles = { captain: false, crew: false };
    for (const g of this.grants.values()) roles[g.role] = true;
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify({ roles }));
  }
  private close(g: Permission) {
    g.lease?.helper.stop();
    delete g.lease;
    this.onActivity?.();
  }
  finish(execution: string) {
    for (const g of this.grants.values())
      if (g.lease?.execution === execution) this.close(g);
  }
  private revision = 0;
  stopAll() {
    this.clear();
  }
  private clear() {
    this.revision++;
    for (const g of this.grants.values()) this.close(g);
    this.grants.clear();
    this.policy();
  }
  private expire() {
    const now = Date.now();
    for (const [id, g] of this.grants) {
      if (g.expires <= now) {
        this.close(g);
        this.grants.delete(id);
        this.policy();
      } else if (g.lease && g.lease.idleUntil <= now) this.close(g);
    }
  }
  private async discover(prompt: boolean) {
    const helper = new Helper(this.binary, prompt ? ['--permissions'] : []);
    try {
      const result = (await helper.call()) as Discovery;
      result.targets = result.targets.filter((t) => t.pid !== this.ownPid);
      return result;
    } finally {
      helper.stop();
    }
  }
  async owner(command: OwnerAction): Promise<ComputerStatus> {
    this.expire();
    if (command.action === 'stop') this.clear();
    if (command.action === 'revoke') {
      this.revision++;
      const g = this.grants.get(command.id);
      if (g) this.close(g);
      this.grants.delete(command.id);
      this.policy();
    }
    const revision = this.revision;
    const discovery = await this.discover(command.action === 'permissions');
    const connected = this.socket?.readyState === WebSocket.OPEN;
    if (!discovery.accessibility || !discovery.capture) this.clear();
    if (command.action === 'grant') {
      const target = discovery.targets.find((t) => t.key === command.key);
      if (
        this.revision !== revision ||
        !connected ||
        !discovery.accessibility ||
        !discovery.capture ||
        !target ||
        !['captain', 'crew'].includes(command.role) ||
        typeof command.control !== 'boolean'
      )
        throw Error('Check desktop permissions and window');
      const id = randomUUID();
      if (
        [...this.grants.values()].some(
          (g) => g.target.key === target.key && g.role === command.role
        )
      )
        throw Error('Revoke the previous grant first');
      this.grants.set(id, {
        id,
        target,
        role: command.role,
        control: command.control,
        expires: Date.now() + TTL,
      });
      this.policy();
    }
    return {
      ...discovery,
      connected,
      grants: [...this.grants.values()].map(({ lease, ...grant }) => ({
        ...grant,
        session: lease && {
          execution: lease.execution,
          workspace: lease.workspace,
          idleUntil: lease.idleUntil,
        },
      })),
    };
  }
  async execute(req: Request): Promise<unknown> {
    this.expire();
    const { params: p, role, execution, workspace } = req;
    const grants = [...this.grants.values()];
    const available = grants.filter((g) => g.role === role);
    if (p.action === 'list')
      return available.map((g) => ({
        grant: g.id,
        name: g.target.name,
        bundle: g.target.bundle,
        control: g.control,
        expires: g.expires,
      }));
    if (p.action === 'open') {
      const g = available.find((g) => g.id === p.grant);
      if (!g) throw Error('No matching owner grant');
      if (
        grants.some(
          (other) =>
            other.lease &&
            (other.target.key === g.target.key ||
              other.lease.execution === execution)
        )
      )
        throw Error('Window or execution busy');
      const helper = new Helper(this.binary, [g.target.key]);
      const lease: Lease = {
        action: 'open',
        helper,
        execution,
        workspace,
        id: randomUUID(),
        busy: true,
        idleUntil: Date.now() + IDLE,
      };
      g.lease = lease;
      try {
        await helper.call({ action: 'open' });
        if (g.lease !== lease) throw Error('Grant revoked');
        lease.busy = false;
        lease.started = Date.now();
        this.onActivity?.();
        return {
          session: lease.id,
          control: g.control,
          idleSeconds: IDLE / 1000,
        };
      } catch (e) {
        if (g.lease === lease) this.close(g);
        throw e;
      }
    }
    const g = available.find(
      (g) =>
        g.lease &&
        g.lease.id === p.session &&
        g.lease.execution === execution &&
        g.lease.workspace === workspace
    );
    if (!g?.lease) throw Error('Unknown or expired session');
    if (p.action === 'close') {
      this.close(g);
      return { closed: true };
    }
    const lease = g.lease;
    if (lease.busy) throw Error('Action in progress');
    if (
      !['snapshot', 'screenshot'].includes(p.action) &&
      !(g.control && ['press', 'set_text', 'scroll'].includes(p.action))
    )
      throw Error('Action not granted');
    lease.busy = true;
    lease.action = p.action;
    this.onActivity?.();
    lease.idleUntil = Date.now() + IDLE;
    try {
      const result = await lease.helper.call(p);
      if (g.lease !== lease) throw Error('Session ended');
      return result;
    } catch (e) {
      if (g.lease === lease) this.close(g);
      throw e;
    } finally {
      lease.busy = false;
      if (g.lease === lease) this.onActivity?.();
    }
  }
}
