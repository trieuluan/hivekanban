import { app, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { FeedbackLog, scrub } from './browser-feedback';
import type { CrewReport, CrewActivity } from './types';
import { CrewFrames } from './crew-frames';

type Target = {
  surface?: { park(): void };
  workspaceId: string;
  tabId: string;
  webContentsId: number;
  userTookOver: boolean;
  awaitingSignIn: boolean;
};
type Watch = {
  frames: CrewFrames;
  target: Target;
  execution: string;
  key: string;
  last: number;
  log: FeedbackLog;
  activity: CrewActivity[];
  url: string;
};
const limit = 80;

// One token identifies one actual WebContents for one execution. Never recover
// a viewer by URL, navigate a page or select another tab on its behalf.
export class CrewBrowser {
  constructor(private readonly notify: (workspace: string) => void) {}
  private watches = new Map<string, Watch>();
  private reports = new Map<string, CrewReport>();
  private timer?: NodeJS.Timeout;
  private path?: string;
  private load() {
    if (this.path) return;
    this.path = join(app.getPath('userData'), 'crew-browser-reports.json');
    try {
      const rows: CrewReport[] = JSON.parse(readFileSync(this.path, 'utf8'));
      for (const row of rows.slice(-limit))
        this.reports.set(row.execution, row);
    } catch {
      /* A missing or damaged cache must not block Preview. */
    }
  }
  flush() {
    if (!this.path || !this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      writeFileSync(
        this.path + '.tmp',
        JSON.stringify([...this.reports.values()]),
        { mode: 0o600 }
      );
      renameSync(this.path + '.tmp', this.path);
    } catch {
      console.warn('Could not save Crew browser reports');
    }
  }
  history(workspace: string) {
    this.load();
    return [...this.reports.values()].filter(
      (row) => row.workspace === workspace
    );
  }
  track(target: Target, execution?: string) {
    if (!execution || target.userTookOver || target.awaitingSignIn) {
      this.stop(target.workspaceId);
      return;
    }
    const workspace = target.workspaceId;
    const old = this.watches.get(workspace);
    if (old?.target === target && old.execution === execution) {
      old.last = Date.now();
      this.notify(workspace);
      return;
    }
    this.notify(workspace);
    old?.frames.stop();
    old?.target.surface?.park();
    this.watches.set(workspace, {
      frames: new CrewFrames(),
      target,
      execution,
      key: randomUUID(),
      last: Date.now(),
      log: new FeedbackLog(false),
      activity: old?.execution === execution ? old.activity : [],
      url: '',
    });
  }
  record(target: Target, action: string, point?: CrewActivity['point']) {
    const w = this.watches.get(target.workspaceId);
    if (
      !w ||
      w.target !== target ||
      target.userTookOver ||
      target.awaitingSignIn
    )
      return;
    const at = Date.now();
    const previous = w.activity[0];
    // Store action names and normalized coordinates only. Never record input text.
    if (previous?.action === action && at - previous.at < 200)
      w.activity.shift();
    w.activity.unshift({ at, action, point });
    w.activity.length = Math.min(40, w.activity.length);
    w.last = at;
  }
  stop(workspace: string) {
    const watch = this.watches.get(workspace);
    watch?.frames.stop();
    watch?.target.surface?.park();
    if (this.watches.delete(workspace)) this.notify(workspace);
  }
  private safe(w: Watch, wc: WebContents) {
    return (
      !wc.isDestroyed() &&
      wc.id === w.target.webContentsId &&
      !w.target.userTookOver &&
      !w.target.awaitingSignIn
    );
  }
  event(
    target: Target,
    wc: WebContents,
    method: string,
    params: unknown,
    url: string
  ) {
    const w = this.watches.get(target.workspaceId);
    if (!w || w.target !== target || !this.safe(w, wc)) return;
    w.log.event(wc, method, params, () => {
      if (!this.safe(w, wc) || this.watches.get(target.workspaceId) !== w)
        return;
      this.notify(target.workspaceId);
      this.load();
      const old = this.reports.get(w.execution);
      const rows = w.log.list();
      // Retain the other tabs visited in this turn. Reports omit frames and response bodies.
      const issues = [
        ...rows.map((r) => ({ ...r, id: w.key + '/' + r.id })),
        ...(old?.issues ?? []).filter((r) => !r.id.startsWith(w.key + '/')),
      ].slice(0, 40);
      this.reports.delete(w.execution);
      this.reports.set(w.execution, {
        workspace: target.workspaceId,
        execution: w.execution,
        url: scrub(url),
        at: Date.now(),
        issues,
      });
      if (this.reports.size > limit)
        this.reports.delete(this.reports.keys().next().value!);
      this.timer ??= setTimeout(() => this.flush(), 400);
    });
  }
  async read(
    workspace: string,
    execution: string,
    key: string | undefined,
    resolve: (
      target: Target
    ) => { wc: WebContents; url: string; show?: () => boolean } | undefined,
    release = false,
    viewerWidth?: number,
    stream = false
  ) {
    const w = this.watches.get(workspace);
    if (!w || w.execution !== execution || (key && w.key !== key)) return null;
    if (release && key) {
      w.frames.stop();
      w.target.surface?.park();
      return null;
    }
    // Inactivity changes PiP capture cadence, not the lifetime of the binding.
    const tab = resolve(w.target);
    if (!tab && !key && !w.url) return null;
    if (!tab || !this.safe(w, tab.wc)) {
      w.frames.stop();
      w.target.surface?.park();
      return {
        key: w.key,
        url: w.url,
        last: w.last,
        closed: true,
        activity: [],
        issues: w.log.list(),
      };
    }
    const { wc, url } = tab;
    if (!url || url === 'about:blank') return null;
    w.url = scrub(url);
    let jpeg: string | undefined;
    let streaming = false;
    // Cocoa temporarily grows the native render widget beyond its parent
    // during CDP screenshots (including resize priming). Never mount it in
    // the main window, even for a single frame or a viewer mode transition.
    const mirror = process.platform === 'darwin' && !!w.target.surface;
    const native = !!key && !mirror && !!tab.show?.();
    if (key && !native) {
      w.target.surface?.park();
      let data: string;
      if (mirror) {
        // Copy the parked compositor without issuing a second CDP screenshot
        // while the agent is capturing evidence or priming a resized viewport.
        if (!stream) w.frames.stop();
        const subscribed = stream ? await w.frames.next(wc) : undefined;
        if (
          subscribed === null ||
          this.watches.get(workspace) !== w ||
          !this.safe(w, wc)
        )
          return null;
        streaming = !!subscribed;
        const image =
          subscribed ??
          (await wc.capturePage(undefined, {
            stayHidden: true,
            stayAwake: true,
          }));
        if (image.isEmpty()) throw Error('Crew frame unavailable');
        const width = viewerWidth ? viewerWidth * 2 : image.getSize().width;
        const frame =
          image.getSize().width > width
            ? image.resize({ width, quality: 'good' })
            : image;
        data = frame.toJPEG(75).toString('base64');
      } else {
        ({ data } = await wc.debugger.sendCommand('Page.captureScreenshot', {
          format: 'jpeg',
          quality: 72,
          fromSurface: true,
        }));
      }
      if (
        this.watches.get(workspace) !== w ||
        !this.safe(w, wc) ||
        resolve(w.target)?.wc !== wc
      )
        return null;
      if (!data || data.length > 6000000) throw Error('Frame too large');
      jpeg = data;
    }
    return {
      key: w.key,
      url: w.url,
      last: w.last,
      closed: false,
      activity: w.activity,
      issues: w.log.list(),
      jpeg,
      streaming,
      native,
    };
  }
}
