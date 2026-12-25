import { app, BrowserWindow, screen } from 'electron';
import path from 'node:path';
import type { ComputerHost } from './computer-use';

export type Sessions = ReturnType<ComputerHost['sessions']>;
const width = 372;
const header = 52;

export class ComputerPip {
  private win?: BrowserWindow;
  private selected?: string;
  private hidden = false;
  private compact = false;
  private ready = false;
  private stream?: AbortController;
  private watching?: string;
  private anchor?: { x: number; bottom: number };

  constructor(private host: ComputerHost) {
    host.onActivity = () => {
      try {
        this.sync();
      } catch {
        this.hidden = true;
        this.dismiss();
      }
    };
  }
  dispose() {
    this.host.onActivity = undefined;
    this.dismiss();
  }
  showFor(execution: string, session: string) {
    const current = this.host.sessionFor(execution);
    if (!current || current.id !== session) return false;
    this.selected = session;
    this.show();
    return true;
  }
  show() {
    this.hidden = false;
    this.compact = false;
    this.sync();
  }
  private stopPreview() {
    this.stream?.abort();
    this.stream = undefined;
    this.watching = undefined;
  }
  private dismiss() {
    this.stopPreview();
    this.ready = false;
    const old = this.win;
    this.win = undefined;
    old?.destroy();
  }
  private create() {
    const win = new BrowserWindow({
      title: 'HiveKanban · Computer Use',
      width,
      height: header,
      type: 'panel',
      show: false,
      frame: false,
      transparent: true,
      hasShadow: true,
      focusable: false,
      alwaysOnTop: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      acceptFirstMouse: true,
      webPreferences: {
        preload: path.join(__dirname, 'pip-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        partition: 'computer-pip',
      },
    });
    this.win = win;
    win.setContentProtection(true);
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.on('moved', () => {
      if (this.win !== win) return;
      const { x, y, height } = win.getBounds();
      this.anchor = { x, bottom: y + height };
    });
    const hide = () => {
      if (this.win !== win) return;
      this.hidden = true;
      this.dismiss();
    };
    win.on('closed', () => {
      if (this.win === win) {
        this.win = undefined;
        this.hidden = true;
        this.ready = false;
        this.stopPreview();
      }
    });

    win.webContents.once('render-process-gone', hide);
    win.webContents.ipc.on(
      'pip:command',
      (event, action: string, id: string) => {
        if (this.win !== win || event.senderFrame !== win.webContents.mainFrame)
          return;
        if (action === 'hide') return hide();
        if (action === 'toggle') this.compact = !this.compact;
        else if (
          action === 'select' &&
          this.host.sessions().some((s) => s.id === id)
        )
          this.selected = id;
        else if (
          (action === 'stop' || action === 'revoke') &&
          this.selected === id
        )
          return this.host.endSession(id, action === 'revoke');
        else return;
        this.sync();
      }
    );
    void win
      .loadFile(path.join(__dirname, 'pip.html'))
      .then(() => {
        if (this.win !== win) return;
        this.ready = true;
        this.sync();
      })
      .catch(hide);
  }
  private sync() {
    const sessions = this.host.sessions();
    if (!sessions.length) {
      this.selected = undefined;
      this.hidden = false;
      this.compact = false;
      return this.dismiss();
    }
    if (this.hidden) return;
    if (!sessions.some((s) => s.id === this.selected))
      this.selected = sessions[0].id;
    const id = this.selected!;
    if (!this.win) return this.create();
    if (!this.ready) return;
    const win = this.win;
    const height = this.compact
      ? header
      : header + 316 + (sessions.length > 1 ? 38 : 0);
    if (!win.isVisible() || win.getBounds().height !== height) {
      const { workArea: r } = this.anchor
        ? screen.getDisplayNearestPoint({
            x: this.anchor.x,
            y: this.anchor.bottom - 1,
          })
        : screen.getPrimaryDisplay();
      const x = Math.max(
        r.x,
        Math.min(
          this.anchor?.x ?? r.x + r.width - width - 22,
          r.x + r.width - width
        )
      );
      const y = Math.max(
        r.y,
        Math.min(
          (this.anchor?.bottom ?? r.y + r.height - 22) - height,
          r.y + r.height - height
        )
      );
      win.setBounds({ x, y, width, height });
    }
    win.webContents.send(
      'pip:state',
      sessions,
      id,
      this.compact,
      app.getLocale()
    );
    if (!win.isVisible()) win.showInactive();
    if (this.compact) return this.stopPreview();
    if (this.watching === id) return;
    this.stopPreview();
    this.watching = id;
    const controller = new AbortController();
    this.stream = controller;
    this.host.preview(id, controller.signal, (source) => {
      if (
        !controller.signal.aborted &&
        this.win === win &&
        this.watching === id
      )
        win.webContents.send('pip:source', id, source);
    });
  }
}
