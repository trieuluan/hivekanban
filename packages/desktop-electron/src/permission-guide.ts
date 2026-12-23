import { app, BrowserWindow, nativeImage, screen, shell } from 'electron';
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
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
  error?: boolean;
  checked?: boolean;
  signatureChanged?: boolean;
};

// Use the same trusted, main-process path as the LaunchServices launcher.
export function helperBundle(binary: string) {
  const dir = path.dirname(binary);
  const suffix =
    path.basename(dir) === 'HiveKanban Dev'
      ? ' Dev'
      : path.basename(dir) === 'computer-test'
        ? ' Test'
        : '';
  return path.join(dir, 'HiveKanban Computer Use' + suffix + '.app');
}

// Compare the designated requirement, never the build hash of signed code.
// This is a diagnostic only. OS preflight is the sole authority for grants.
async function signatureHistory(bundle: string) {
  const file = path.join(
    app.getPath('userData'),
    path.basename(bundle) + '.permissions.json'
  );
  const { stderr, stdout } = await promisify(execFile)('/usr/bin/codesign', [
    '-dr',
    '-',
    bundle,
  ]);
  const requirement = (stderr + stdout).match(/^#? ?designated => .+$/m)?.[0];
  if (!requirement) return;
  const current = createHash('sha256').update(requirement).digest('hex');
  const previous: Partial<Record<PermissionKind, string>> = await readFile(
    file,
    'utf8'
  )
    .then(JSON.parse)
    .catch(() => ({}));
  return async (
    status: Record<PermissionKind, boolean>,
    kind: PermissionKind
  ) => {
    let dirty = false;
    for (const key of ['capture', 'accessibility'] as const) {
      if (status[key] && previous[key] !== current) {
        previous[key] = current;
        dirty = true;
      }
    }
    if (dirty)
      await writeFile(file, JSON.stringify(previous), { mode: 0o600 }).catch(
        () => {}
      );
    return !!previous[kind] && previous[kind] !== current && !status[kind];
  };
}

export class PermissionGuide {
  private win?: BrowserWindow;
  private kind: PermissionKind = 'capture';
  private vi = false;
  private refresh?: (manual: boolean) => void;

  constructor(private host: Pick<ComputerHost, 'permissions' | 'binary'>) {}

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
    const bundle = realpathSync(helperBundle(this.host.binary));
    const history = signatureHistory(bundle).catch(() => undefined);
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
    const width = 406,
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
    let pending: PermissionKind | undefined;
    let ready = false;
    let timer: NodeJS.Timeout | undefined;
    let state: GuideState = {
      kind: this.kind,
      vi: this.vi,
      name: path.basename(bundle),
      accessPane,
      accessibility: false,
      capture: false,
    };
    const update = async (manual: boolean, request?: PermissionKind) => {
      if (!ready || win.isDestroyed()) return;
      if (busy) {
        if (request) pending = request;
        return;
      }
      busy = true;
      try {
        const status = await this.host.permissions(request);
        state = {
          ...state,
          ...status,
          signatureChanged: await (await history)?.(status, this.kind),
          error: false,
        };
      } catch {
        state = { ...state, error: true };
      } finally {
        busy = false;
      }
      if (win.isDestroyed()) return;
      state = { ...state, kind: this.kind, vi: this.vi, checked: manual };
      wc.send('guide:state', state);
      const next = pending;
      pending = undefined;
      if (next === this.kind && !state[next]) void update(true, next);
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
        case 'request':
          if (!state[this.kind]) void update(true, this.kind);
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
      }
    });
    try {
      await win.loadFile(path.join(__dirname, 'guide.html'));
      if (win.isDestroyed()) return;
      ready = true;
      wc.send('guide:init', icon.toDataURL(), state);
      timer = setInterval(() => void update(false), 1800);
    } catch (e) {
      win.destroy();
      throw e;
    }
  }
}
