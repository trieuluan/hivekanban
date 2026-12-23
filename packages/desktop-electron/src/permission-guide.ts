import {
  app,
  BrowserWindow,
  nativeImage,
  screen,
  shell,
  systemPreferences,
} from 'electron';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { ComputerHost } from './computer-use';

const panes = {
  capture: 'Privacy_ScreenCapture',
  accessibility: 'Privacy_Accessibility',
};
export type PermissionKind = keyof typeof panes;
export type GuideState = {
  kind: PermissionKind;
  vi: boolean;
  name: string;
  accessPane: string;
  capture: boolean;
  accessibility: boolean;
  restart: boolean;
  error?: boolean;
  checked?: boolean;
};

// The actual executable may be in the stock, branded dev, or installed bundle.
// Never accept a drag payload or a path from the renderer.
export function runningBundle(executable: string) {
  const bin = path.dirname(executable);
  const contents = path.dirname(bin);
  const bundle = path.dirname(contents);
  if (
    path.basename(bin) !== 'MacOS' ||
    path.basename(contents) !== 'Contents' ||
    path.extname(bundle) !== '.app'
  )
    throw Error('Unknown macOS app bundle');
  return bundle;
}

export class PermissionGuide {
  private win?: BrowserWindow;
  private kind: PermissionKind = 'capture';
  private vi = false;
  private refresh?: (manual: boolean) => void;

  constructor(private host: Pick<ComputerHost, 'permissions'>) {}

  dispose() {
    this.win?.destroy();
    this.win = undefined;
    this.refresh = undefined;
  }

  async open(kind: PermissionKind, vi: boolean) {
    if (kind !== 'accessibility' && kind !== 'capture')
      throw Error('Invalid permission');
    this.kind = kind;
    this.vi = vi;
    if (!this.win) await this.create();
    this.win?.showInactive();
    this.refresh?.(false);
    await shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?' + panes[kind]
    );
  }

  private async create() {
    const bundle = runningBundle(realpathSync(process.execPath));
    const icon = nativeImage
      .createFromPath(path.join(__dirname, '../assets/icon.png'))
      .resize({ width: 48 });
    const [major, minor] = process.getSystemVersion().split('.').map(Number);
    const accessPane =
      major > 27 || (major === 27 && minor >= 3)
        ? 'System & App Protection Override'
        : major === 27
          ? 'Device Control and Data Access'
          : 'Accessibility';
    const { workArea } = screen.getDisplayNearestPoint(
      screen.getCursorScreenPoint()
    );
    const width = 356,
      height = 394;
    const win = new BrowserWindow({
      title: 'HiveKanban · Computer Use',
      width,
      height,
      x:
        workArea.x +
        Math.max(10, Math.floor((workArea.width - 820) / 2) - width - 16),
      y: workArea.y + Math.max(0, Math.floor((workArea.height - height) / 2)),
      show: false,
      frame: false,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      skipTaskbar: true,
      resizable: false,
      fullscreenable: false,
      minimizable: false,
      backgroundColor: '#202020',
      webPreferences: {
        preload: path.join(__dirname, 'guide-preload.cjs'),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        partition: 'computer-guide',
      },
    });
    this.win = win;
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    let busy = false;
    let ready = false;
    let timer: NodeJS.Timeout | undefined;
    let state: GuideState = {
      kind: this.kind,
      vi: this.vi,
      name: path.basename(bundle),
      accessPane,
      accessibility: false,
      capture: false,
      restart: false,
    };
    const update = async (manual: boolean) => {
      if (!ready || busy || win.isDestroyed()) return;
      busy = true;
      try {
        const status = await this.host.permissions();
        state = {
          ...state,
          ...status,
          error: false,
          restart:
            status.capture &&
            systemPreferences.getMediaAccessStatus('screen') === 'denied',
        };
      } catch {
        state = { ...state, error: true };
      } finally {
        busy = false;
      }
      if (win.isDestroyed()) return;
      state = { ...state, kind: this.kind, vi: this.vi, checked: manual };
      wc.send('guide:state', state);
    };
    this.refresh = (manual) => void update(manual);
    win.on('closed', () => {
      clearInterval(timer);
      if (this.win === win) {
        this.win = undefined;
        this.refresh = undefined;
      }
    });
    wc.once('render-process-gone', () => win.destroy());
    wc.ipc.on('guide:action', (event, action) => {
      if (event.senderFrame !== wc.mainFrame || win.isDestroyed()) return;
      switch (action) {
        case 'close':
          win.close();
          break;
        case 'drag':
          try {
            wc.startDrag({ file: bundle, icon });
          } catch {
            shell.showItemInFolder(bundle);
          }
          break;
        case 'finder':
          shell.showItemInFolder(bundle);
          break;
        case 'refresh':
          void update(true);
          break;
        case 'capture':
        case 'accessibility':
          void this.open(action, this.vi).catch(() => {
            if (!win.isDestroyed())
              wc.send('guide:state', { ...state, error: true });
          });
          break;
        case 'restart':
          if (
            state.restart &&
            this.kind === 'capture' &&
            app.isPackaged &&
            !state.error
          ) {
            state.restart = false;
            app.relaunch();
            app.quit();
          }
          break;
      }
    });
    try {
      await win.loadFile(path.join(__dirname, 'guide.html'));
      if (win.isDestroyed()) return;
      ready = true;
      wc.send('guide:init', icon.toDataURL(), app.isPackaged, state);
      timer = setInterval(() => void update(false), 1800);
    } catch (e) {
      win.destroy();
      throw e;
    }
  }
}
