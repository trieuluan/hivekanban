import { ChromeBridge } from './chrome-bridge';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import type {
  ComputerSession,
  ComputerStatus,
  Prompt,
  TrustedApp,
  Grant,
  OwnerAction,
  Role,
} from '../../ui/src/lib/computerUse';

type Params = {
  action: string;
  op?: string;
  grant?: string;
  app?: string;
  control?: boolean;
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
  readonly chrome = new ChromeBridge();
  private readonly grants = new Map<string, Permission>();
  private socket?: WebSocket;
  private timer?: NodeJS.Timeout;
  private retry?: NodeJS.Timeout;
  constructor(
    readonly binary: string,
    private ownPid = process.pid,
    private store?: string
  ) {
    if (store) {
      try {
        const rows: TrustedApp[] = JSON.parse(readFileSync(store, 'utf8'));
        if (Array.isArray(rows))
          this.trusted = rows.filter(
            (r) =>
              r?.signer &&
              r.bundle &&
              typeof r.control === 'boolean' &&
              ['crew', 'captain'].includes(r.role)
          );
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
          console.warn('Invalid Computer Use trust file');
      }
    }
  }
  private trusted: TrustedApp[] = [];
  private pending = new Map<
    string,
    { prompt: Prompt; settle: (grant?: Permission) => void }
  >();
  prompts() {
    return [...this.pending.values()].map((x) => x.prompt);
  }
  private save(rows: TrustedApp[]) {
    if (this.store) {
      const temp = this.store + '.' + randomUUID();
      writeFileSync(temp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' });
      renameSync(temp, this.store);
    }
    this.trusted = rows;
  }
  private revoke(id: string) {
    this.revision++;
    const trustId = this.grants.get(id)?.trustId ?? id;
    for (const [key, g] of this.grants)
      if (key === id || g.trustId === trustId) {
        this.close(g);
        this.grants.delete(key);
      }
    if (this.trusted.some((t) => t.id === trustId))
      this.save(this.trusted.filter((t) => t.id !== trustId));
  }
  private allow(prompt: Prompt, trustId?: string) {
    const g = { ...prompt, trustId };
    this.grants.set(g.id, g);
    return g;
  }
  private discovering = new Map<string, string>();
  private async request({ id, role, workspace, execution, params }: Request) {
    const name = params.app?.trim().toLowerCase();
    if (!name || name.length > 255)
      throw Error('Provide exact app name or bundle ID');
    const revision = this.revision;
    this.discovering.set(id, execution);
    let d: Discovery;
    try {
      d = await this.discover(false);
    } catch (e) {
      this.discovering.delete(id);
      throw e;
    }
    if (!this.discovering.delete(id) || revision !== this.revision)
      throw Error('Request cancelled');
    if (!d.capture || !d.accessibility)
      throw Error(
        'Open Settings → Computer Use to enable Accessibility and Screen Recording'
      );
    const matches = d.targets.filter(
      (t) => t.name.toLowerCase() === name || t.bundle.toLowerCase() === name
    );
    if (matches.length !== 1)
      throw Error('Expected one visible window of the requested app');
    const target = matches[0],
      control = params.control === true;
    const current = [...this.grants.values()].find(
      (g) =>
        g.role === role &&
        (!g.execution || g.execution === execution) &&
        g.target.key === target.key &&
        (!control || g.control)
    );
    if (current) return current;
    const prompt = {
      id: randomUUID(),
      execution,
      workspace,
      role,
      target,
      control,
    };
    const trust = this.trusted.find(
      (t) =>
        target.signer &&
        t.signer === target.signer &&
        t.bundle === target.bundle &&
        t.role === role &&
        (!control || t.control)
    );
    if (trust) return this.allow(prompt, trust.id);
    if (this.prompts().some((p) => p.execution === execution))
      throw Error('Approval already pending');
    return new Promise<Permission>((resolve, reject) => {
      const settle = (grant?: Permission) => {
        clearTimeout(timer);
        this.pending.delete(prompt.id);
        if (grant) resolve(grant);
        else reject(Error('Access denied or request cancelled. Do not retry.'));
      };
      const timer = setTimeout(() => settle(), 105000);
      this.pending.set(prompt.id, { prompt, settle });
    });
  }
  // Local owner UI only. Never forward command arguments, AX text or MCP credentials.
  onActivity?: () => void;
  onSessionChange?: (execution: string) => void;

  // The short run label in the panel is for display only.
  sessionFor(execution: string): ComputerSession | null {
    for (const { lease, target, control } of this.grants.values()) {
      if (
        lease?.started &&
        lease.execution === execution &&
        lease.idleUntil > Date.now()
      )
        return { id: lease.id, name: target.name, control };
    }
    return null;
  }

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
    if (revoke) return this.revoke(g.id);
    this.close(g);
  }

  // Only the owner panel gets frames, independently of the MCP lease timer.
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
      !signal.aborted && g.lease?.id === id && g.lease.idleUntil > Date.now();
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
        const { jpeg } = (await helper.call({ action: 'watch' })) as {
          jpeg: string;
        };
        if (
          typeof jpeg === 'string' &&
          jpeg.startsWith('/9j/') &&
          jpeg.length < 2_000_000
        )
          value = jpeg;
      } catch {
        helper?.stop();
        helper = undefined;
      }
      if (!valid()) return stop();
      source(value);
      timer = setTimeout(next, value ? 250 : 2000);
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
        this.chrome.reset();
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
    this.chrome.stop();
    clearInterval(this.timer);
    clearTimeout(this.retry);
    const old = this.socket;
    this.socket = undefined;
    old?.terminate();
    this.clear();
  }
  private close(g: Permission) {
    const lease = g.lease;
    lease?.helper.stop();
    delete g.lease;
    if (lease?.started) this.onSessionChange?.(lease.execution);
    this.onActivity?.();
  }
  finish(execution: string) {
    this.chrome.end(execution);
    for (const [id, run] of this.discovering)
      if (run === execution) this.discovering.delete(id);
    for (const p of this.pending.values())
      if (p.prompt.execution === execution) p.settle();
    for (const [id, g] of this.grants) {
      if (g.lease?.execution === execution) this.close(g);
      if (g.execution === execution) this.grants.delete(id);
    }
  }
  private revision = 0;
  stopAll() {
    this.chrome.reset();
    this.clear();
    if (this.trusted.length) this.save([]);
  }
  private clear() {
    this.revision++;
    for (const p of this.pending.values()) p.settle();
    for (const g of this.grants.values()) this.close(g);
    this.grants.clear();
  }
  private expire() {
    for (const g of this.grants.values())
      if (g.lease && g.lease.idleUntil <= Date.now()) this.close(g);
  }
  async permissions(
    request?: 'accessibility' | 'capture'
  ): Promise<Pick<Discovery, 'accessibility' | 'capture'>> {
    const helper = new Helper(this.binary, [
      request ? '--request-' + request : '--status',
    ]);
    try {
      const { accessibility, capture } = (await helper.call()) as Discovery;
      return { accessibility, capture };
    } finally {
      helper.stop();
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
    if (command.action === 'stop') this.stopAll();
    if (command.action === 'revoke') this.revoke(command.id);
    if (command.action === 'decide' && command.choice === 'deny')
      this.pending.get(command.id)?.settle();
    const revision = this.revision;
    const discovery = await this.discover(command.action === 'permissions');
    const connected = this.socket?.readyState === WebSocket.OPEN;
    if (!discovery.accessibility || !discovery.capture) this.clear();
    if (command.action === 'decide' && command.choice !== 'deny') {
      const entry = this.pending.get(command.id);
      if (
        !entry ||
        !connected ||
        revision !== this.revision ||
        !['always', 'once'].includes(command.choice)
      )
        throw Error('Request expired');
      const p = entry.prompt;
      const { name, signer, bundle, key } = p.target;
      if (
        !discovery.targets.some(
          (t) => t.key === key && t.signer === signer && t.bundle === bundle
        )
      ) {
        entry.settle();
        throw Error('Window changed');
      }
      let trustId: string | undefined;
      if (command.choice === 'always') {
        if (!signer || !bundle) throw Error('Unverified application');
        const old = this.trusted.find(
          (t) => t.role === p.role && t.signer === signer && t.bundle === bundle
        );
        trustId = old?.id ?? randomUUID();
        this.save([
          ...this.trusted.filter((t) => t !== old),
          {
            name,
            signer,
            bundle,
            role: p.role,
            control: p.control || !!old?.control,
            id: trustId,
          },
        ]);
      }
      entry.settle(this.allow(p, trustId));
    }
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
      });
    }
    return {
      ...discovery,
      trusted: this.trusted,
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
    if (p.action === 'chrome') return this.chrome.execute(req);
    if (p.action === 'request') {
      const g = await this.request(req);
      return { grant: g.id, name: g.target.name, control: g.control };
    }
    const grants = [...this.grants.values()];
    const available = grants.filter(
      (g) => g.role === role && (!g.execution || g.execution === execution)
    );
    if (p.action === 'list')
      return available.map((g) => ({
        grant: g.id,
        name: g.target.name,
        bundle: g.target.bundle,
        control: g.control,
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
        this.onSessionChange?.(execution);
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
