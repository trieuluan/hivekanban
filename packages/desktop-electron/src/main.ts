import { closeFocusedPlanMockup, openPlanMockup } from './plan-mockup';
import { PermissionGuide } from './permission-guide';
import { ComputerPip } from './computer-pip';
import { ComputerHost } from './computer-use';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  shell,
  safeStorage,
} from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { ExtensionManager } from './extensions';
import { companionRoute, companionSession } from './companion';
import { autoUpdater } from 'electron-updater';
import { DesktopNotifications } from './notifications';
import { CdpDebuggerHost } from './cdp-host';
import type {
  RegisterWebviewPayload,
  SetTakeOverPayload,
  UnregisterWebviewPayload,
} from './types';

const standalone = process.env.HIVEWORLD_STANDALONE === '1';
let worldWindow: BrowserWindow | null = null;
function releaseDir() {
  return (
    process.env.HIVEWORLD_DIR ||
    (standalone
      ? __dirname
      : path.join(app.getPath('home'), 'Development', 'hiveworld', 'release'))
  );
}
let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcessWithoutNullStreams | null = null;
let isQuitting = false;
let windowUrl = '';
function ensureWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow(windowUrl);
  }
  return mainWindow;
}
const notifications = new DesktopNotifications(() => mainWindow, ensureWindow);
const isDev = process.env.ELECTRON_DEV === '1';

app.setName(standalone ? 'HiveWorld' : 'HiveKanban');

function resolveAppIconPngPath(): string {
  const retinaIcon = path.resolve(__dirname, '../assets/icon@2x.png');
  if (fs.existsSync(retinaIcon)) {
    return retinaIcon;
  }
  return path.resolve(__dirname, '../assets/icon.png');
}

function sendCloseActiveTab(): void {
  if (closeFocusedPlanMockup()) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('browser:ui-event', {
      type: 'close_active_tab',
      workspaceId: '',
    });
  }
}

function applyAppBranding(): void {
  app.setName(standalone ? 'HiveWorld' : 'HiveKanban');
  const iconPath = resolveAppIconPngPath();
  if (fs.existsSync(iconPath) && process.platform === 'darwin' && app.dock) {
    const iconImg = nativeImage.createFromPath(iconPath);
    if (!iconImg.isEmpty()) {
      app.dock.setIcon(iconImg);
    }
  }

  if (process.platform === 'darwin') {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: 'HiveKanban',
        submenu: [
          { role: 'about', label: 'About HiveKanban' },
          { type: 'separator' },
          {
            label: 'Show HiveDeck Companion Folder…',
            visible: !!computerHost,
            click: () => {
              const folder = app.isPackaged
                ? path.join(process.resourcesPath, 'chrome-extension')
                : path.resolve(__dirname, '../../../chrome-extension');
              void shell.openPath(folder).then((error) => {
                if (error) dialog.showErrorBox('HiveDeck Companion', error);
              });
            },
          },
          {
            label: 'Pair HiveDeck Companion…',
            visible: !!computerHost,
            click: async () => {
              if (!computerHost) return;
              const answer = await dialog.showMessageBox({
                message: 'Ghép nối Chrome với HiveDeck',
                detail:
                  'Mã mới thay thế kết nối cũ. Chỉ dán vào HiveDeck Companion. Sau khi ghép nối, Captain và Crew có thể dùng phiên đăng nhập của bạn trong tab riêng mà không hỏi lại từng website.',
                buttons: ['Hủy', 'Tạo và sao chép mã'],
                cancelId: 0,
                defaultId: 0,
              });
              if (answer.response !== 1) return;
              try {
                const code = await computerHost.chrome.pair();
                clipboard.writeText(code);
                setTimeout(() => {
                  if (clipboard.readText() === code) clipboard.clear();
                }, 120000);
              } catch (error) {
                dialog.showErrorBox('HiveDeck Companion', String(error));
              }
            },
          },
          {
            label: 'Disconnect HiveDeck Companion',
            visible: !!computerHost,
            click: () => computerHost?.chrome.unpair(),
          },
          { label: 'Show Computer Use PiP', visible: !!computerHost, click: () => computerPip?.show() },
          { label: 'Stop Computer Use', visible: !!computerHost, click: () => computerHost?.stopAll() },
          { role: 'hide', label: 'Hide HiveKanban' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit', label: 'Quit HiveKanban' },
        ],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      {
        label: 'Window',
        submenu: [
          {
            label: 'Close Tab',
            accelerator: 'CommandOrControl+W',
            click: () => sendCloseActiveTab(),
          },
          {
            label: 'Close Window',
            accelerator: 'CommandOrControl+Shift+W',
            role: 'close',
          },
          { type: 'separator' },
          { role: 'minimize' },
          { role: 'zoom' },
          { type: 'separator' },
          { role: 'front' },
        ],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }
}

const electronSecret =
  process.env.HIVEKANBAN_ELECTRON_SECRET ||
  process.env.HIVEDECK_ELECTRON_SECRET ||
  crypto.randomBytes(24).toString('hex');

declare const HIVE_COMPUTER_DIR: string;
const computerHost = process.platform === 'darwin' && !standalone && Number(process.getSystemVersion().split('.')[0]) >= 14
  ? new ComputerHost(app.isPackaged
      ? path.join(process.resourcesPath,'bin','hive-computer-use')
      : HIVE_COMPUTER_DIR === 'computer-dev'
        ? path.join(app.getPath('home'),'Applications','HiveKanban Dev','hive-computer-use')
        : path.join(__dirname,HIVE_COMPUTER_DIR,'hive-computer-use'), process.pid, path.join(app.getPath('userData'), 'computer-trust.json'))
  : undefined;
const permissionGuide = computerHost ? new PermissionGuide(computerHost) : undefined;
let computerPip: ComputerPip | undefined;
const cdpHost = new CdpDebuggerHost(() => mainWindow, electronSecret);

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr !== 'string') {
        const { port } = addr;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Could not bind free port')));
      }
    });
  });
}

function resolveSidecarBinary(): string {
  if (app.isPackaged) {
    const exeName = process.platform === 'win32' ? 'server.exe' : 'server';
    return path.join(process.resourcesPath, 'bin', exeName);
  }
  const exeName = process.platform === 'win32' ? 'server.exe' : 'server';
  const releaseBin = path.resolve(
    __dirname,
    '../../../target/release',
    exeName
  );
  if (fs.existsSync(releaseBin)) return releaseBin;
  return path.resolve(__dirname, '../../../target/debug', exeName);
}

async function waitForHealth(port: number, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`HiveKanban server did not respond on port ${port}`);
}

async function startEmbeddedServer(): Promise<{ port: number; url: string }> {
  const port = await findFreePort();
  const binPath = resolveSidecarBinary();
  if (!fs.existsSync(binPath)) {
    throw new Error(`Backend sidecar binary not found at ${binPath}`);
  }

  const child = spawn(binPath, [], {
    env: {
      ...process.env,
      BACKEND_PORT: String(port),
      HOST: '127.0.0.1',
      DISABLE_WORKTREE_CLEANUP: process.env.DISABLE_WORKTREE_CLEANUP ?? '1',
      HIVEKANBAN_ELECTRON_SECRET: electronSecret,
    },
    stdio: 'pipe',
  });
  backendProcess = child;

  child.stdout.on('data', (chunk) => {
    process.stdout.write(`[server] ${chunk}`);
  });
  child.stderr.on('data', (chunk) => {
    process.stderr.write(`[server] ${chunk}`);
  });
  child.on('exit', (code) => {
    if (!isQuitting && code !== 0) {
      console.error(`Backend server exited unexpectedly with code ${code}`);
    }
    backendProcess = null;
  });

  await waitForHealth(port);
  return { port, url: `http://localhost:${port}` };
}

function createMainWindow(
  startUrl: string,
  directory = standalone ? releaseDir() : undefined
): BrowserWindow {
  const origin = new URL(startUrl).origin;
  const world = !!directory;
  const worldSession = directory
    ? companionSession(directory, origin)
    : undefined;
  const iconPath = resolveAppIconPngPath();
  const win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 800,
    minHeight: 600,
    title: world ? 'HiveWorld' : 'HiveKanban',
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    show: false,
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {}),
    webPreferences: {
      additionalArguments: world ? [] : ['--hivedeck-manager'],
      session: worldSession,
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
    },
  });

  win.once('closed', () => {
    if (mainWindow === win) mainWindow = null;
    if (worldWindow === win) worldWindow = null;
    if (standalone && !isQuitting) app.quit();
  });
  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('enter-full-screen', () => {
    win.webContents.send('desktop:fullscreen-changed', true);
  });
  win.on('leave-full-screen', () => {
    win.webContents.send('desktop:fullscreen-changed', false);
  });

  // On macOS, hide window instead of quitting when clicking traffic light close
  win.on('close', (event) => {
    if (!world && !isQuitting && process.platform === 'darwin') {
      event.preventDefault();
      win.hide();
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (world) {
    win.webContents.on('will-navigate', (event, raw) => {
      if (new URL(raw).origin !== origin) event.preventDefault();
    });
    if (!standalone) {
      win.webContents.on('did-navigate-in-page', (_event, raw, top) => {
        if (!top || !mainWindow || mainWindow.isDestroyed()) return;
        const target = new URL(raw);
        if (
          target.origin === origin &&
          target.pathname !== '/operations/orbit'
        ) {
          mainWindow.webContents.send(
            'desktop:classic-route',
            target.pathname + target.search + target.hash
          );
          mainWindow.show();
          mainWindow.focus();
          win.close();
        }
      });
    }
    void win.loadURL(startUrl);
    return win;
  }
  notifications.loading();
  win.webContents.on(
    'did-start-navigation',
    (_e, _url, sameDocument, mainFrame) => {
      if (mainFrame && !sameDocument) notifications.loading();
    }
  );
  void win.loadURL(startUrl);
  return win;
}

function isOAuthPopupUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const pathname = u.pathname.toLowerCase();
    return (
      host === 'accounts.google.com' ||
      host === 'github.com' ||
      host === 'appleid.apple.com' ||
      host === 'login.microsoftonline.com' ||
      pathname.includes('/oauth') ||
      pathname.includes('/authorize') ||
      pathname.includes('/signin')
    );
  } catch {
    return false;
  }
}

function registerWebviewGuards(): void {
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;

    if (process.platform !== 'darwin') {
      contents.on('before-input-event', (event, input) => {
        if (
          input.type === 'keyDown' &&
          (input.control || input.meta) &&
          !input.shift &&
          !input.alt &&
          input.key.toLowerCase() === 'w'
        ) {
          event.preventDefault();
          sendCloseActiveTab();
        }
      });
    }

    contents.on('will-navigate', (navEvent, navUrl) => {
      if (navUrl.startsWith('file://')) {
        navEvent.preventDefault();
      }
    });

    contents.setWindowOpenHandler(({ url, disposition }) => {
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        return { action: 'deny' };
      }

      // Allow OAuth/SSO popups sharing the same session partition so window.opener works natively
      if (disposition === 'new-window' || isOAuthPopupUrl(url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 680,
            autoHideMenuBar: true,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
            },
          },
        };
      }

      // Open regular target="_blank" links as new Workbench tabs in HiveKanban
      const workspaceId = cdpHost.workspaceForWebview(contents.id);
      if (workspaceId && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('browser:ui-event', {
          type: 'open_tab',
          workspaceId,
          url,
          activate: true,
        });
      }
      return { action: 'deny' };
    });
  });
}

function registerIpcHandlers(): void {
  const manager = new ExtensionManager(
    path.join(app.getPath('userData'), 'extensions', 'hiveworld'),
    releaseDir(),
    process.env.HIVEWORLD_PUBLIC_KEY
  );
  function requireClassic(event: Electron.IpcMainInvokeEvent) {
    if (
      standalone ||
      event.sender !== mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      new URL(event.sender.getURL()).origin !== windowUrl
    )
      throw new Error('Invalid launcher');
  }
  if (computerHost) {
    computerHost.onSessionChange = (execution) => {
      const wc = mainWindow?.webContents;
      if (wc && !wc.isDestroyed() && wc.getURL().startsWith(windowUrl + '/'))
        wc.send('computer-use:changed', execution);
    };
  }
  ipcMain.handle('computer-use:session', (event, execution: string) => {
    requireClassic(event);
    return computerHost?.sessionFor(execution) ?? null;
  });
  ipcMain.handle(
    'computer-use:show',
    (event, execution: string, session: string) => {
      requireClassic(event);
      return computerPip?.showFor(execution, session) ?? false;
    }
  );
  ipcMain.handle('computer-use:pending', (event) => {
    requireClassic(event);
    return computerHost?.prompts() ?? [];
  });
  ipcMain.handle('computer-use:owner', async (event, command) => {
    requireClassic(event);
    if (!computerHost) throw Error('Requires macOS 14 or later');
    if (command.action === 'open-permission') {
      await permissionGuide!.open(command.permission, command.vi === true);
      return computerHost.owner({ action: 'status' });
    }
    return computerHost.owner(command);
  });
  ipcMain.handle('extensions:status', (event, catalog) => {
    requireClassic(event);
    return manager.status(catalog === true);
  });
  ipcMain.handle('extensions:change', async (event, action) => {
    requireClassic(event);
    if (worldWindow && !worldWindow.isDestroyed())
      throw Error('Close HiveWorld first');
    if (action === 'choose') {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: 'HiveWorld · release',
        properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return manager.status(true);
      requireClassic(event);
      if (worldWindow && !worldWindow.isDestroyed())
        throw Error('Close HiveWorld first');
      return manager.change('install', result.filePaths[0]);
    }
    return manager.change(action);
  });
  ipcMain.handle('desktop:plan-mockup', (event, preview) => {
    requireClassic(event);
    return openPlanMockup(mainWindow!, preview);
  });
  ipcMain.handle('desktop:hiveworld', async (event, raw: unknown) => {
    requireClassic(event);
    const route = companionRoute(raw);
    const allowed = process.env.HIVEWORLD_PROJECTS?.split(',');
    if (
      allowed &&
      !allowed.includes(
        new URL(route, windowUrl).searchParams.get('id') || 'galaxy'
      )
    )
      throw new Error('Project disabled');
    if (!worldWindow || worldWindow.isDestroyed())
      worldWindow = createMainWindow(
        windowUrl + route,
        await manager.launchPath()
      );
    else {
      if (worldWindow.isMinimized()) worldWindow.restore();
      worldWindow.show();
      worldWindow.focus();
      if (
        route !== '/operations/orbit' &&
        worldWindow.webContents.getURL() !== windowUrl + route
      )
        await worldWindow.loadURL(windowUrl + route);
    }
  });
  ipcMain.handle('desktop:read-clipboard-text', () => clipboard.readText());
  ipcMain.handle(
    'desktop:is-fullscreen',
    (event) =>
      BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false
  );

  ipcMain.handle('desktop:open-external', (_e, rawUrl: string) => {
    if (
      rawUrl.startsWith('http://') ||
      rawUrl.startsWith('https://') ||
      rawUrl.startsWith('mailto:')
    ) {
      return shell.openExternal(rawUrl);
    }
    return undefined;
  });

  ipcMain.handle('desktop:install-update-and-restart', () => {
    isQuitting = true;
    autoUpdater.quitAndInstall();
  });

  ipcMain.handle(
    'browser:qa-viewport',
    (event, id: string, width: number, height: number, mobile: boolean) => {
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      )
        return false;
      return cdpHost.qaViewport(id, width, height, mobile);
    }
  );
  ipcMain.handle(
    'browser:inspect-point',
    (
      event,
      workspace: string,
      tab: string,
      x: number,
      y: number,
      full: boolean
    ) => {
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      )
        return null;
      return cdpHost.inspectPoint(workspace, tab, x, y, full);
    }
  );
  ipcMain.handle(
    'browser:crew',
    (
      event,
      workspace: string,
      execution: string,
      key?: string,
      bounds?: import('./types').CrewBounds | null,
      stream?: boolean
    ) => {
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      )
        return null;
      return cdpHost.crewBrowser(workspace, execution, key, bounds, stream === true);
    }
  );
  ipcMain.handle('browser:reports', (event, workspace: string) => {
    if (
      event.sender !== mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      return [];
    return cdpHost.crew.history(workspace);
  });
  ipcMain.handle('browser:issues', (event, workspace: string, tab: string) => {
    if (
      event.sender !== mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      return [];
    return cdpHost.browserIssues(workspace, tab);
  });
  ipcMain.handle(
    'browser:clear-issues',
    (event, workspace: string, tab: string, kind?: 'network' | 'console') => {
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      )
        return;
      cdpHost.clearBrowserIssues(workspace, tab, kind);
    }
  );
  ipcMain.handle(
    'browser:qa-live',
    (event, workspaceId: string, domId?: string) => {
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      )
        return [];
      return cdpHost.qaLive(workspaceId, domId);
    }
  );
  ipcMain.handle('browser:qa-dock', (event, bounds) => {
    if (
      event.sender !== mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      return false;
    return cdpHost.dockQa(bounds);
  });
  ipcMain.handle(
    'browser:qa-frame',
    (event, workspaceId: string | null, index: number) => {
      if (
        !mainWindow ||
        mainWindow.isDestroyed() ||
        event.sender !== mainWindow.webContents
      )
        return null;
      return cdpHost.qaFrame(workspaceId, index, true);
    }
  );
  ipcMain.handle(
    'browser:qa-takeover',
    (event, id: string, action?: 'take' | 'pause' | 'resume') => {
      if (event.sender !== mainWindow?.webContents) return false;
      return cdpHost.takeOverQa(id, action);
    }
  );

  ipcMain.handle(
    'browser:register-webview',
    async (_e, payload: RegisterWebviewPayload) => {
      await cdpHost.registerWebview(payload);
    }
  );

  ipcMain.handle(
    'browser:unregister-webview',
    (_e, payload: UnregisterWebviewPayload) => {
      cdpHost.unregisterWebview(payload);
    }
  );

  ipcMain.handle(
    'browser:open-devtools',
    (_e, payload: { webContentsId: number }) => {
      cdpHost.openDevTools(payload.webContentsId);
    }
  );

  ipcMain.handle(
    'browser:capture-screenshot',
    (_e, payload: { webContentsId: number; fullPage?: boolean }) =>
      cdpHost.captureScreenshotPngBase64(
        payload.webContentsId,
        payload.fullPage
      )
  );

  ipcMain.handle('browser:set-take-over', (_e, payload: SetTakeOverPayload) => {
    cdpHost.setUserTakeOver(payload);
  });
}

function setupAutoUpdater(): void {
  if (isDev || !app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.on('update-downloaded', (info) => {
    mainWindow?.webContents.send('desktop:update-installed', {
      newVersion: info.version,
    });
  });
  void autoUpdater.checkForUpdatesAndNotify().catch(() => undefined);
}

app.on('before-quit', () => {
  isQuitting = true;
  notifications.stop();
  permissionGuide?.dispose();
  computerPip?.dispose();
  computerHost?.shutdown();
  cdpHost.stop();
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill('SIGTERM');
  }
});

app.on('activate', () => {
  if (windowUrl && !isQuitting) {
    const mainWindow = ensureWindow();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

if (standalone) {
  if (!app.requestSingleInstanceLock()) app.exit(0);
  app.on('second-instance', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}
void app
  .whenReady()
  .then(async () => {
    const notifyPower = (event: 'suspend' | 'resume') => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:power', event);
      }
    };
    powerMonitor.on('suspend', () => notifyPower('suspend'));
    powerMonitor.on('resume', () => notifyPower('resume'));
    if (computerHost) computerPip = new ComputerPip(computerHost);
    if (computerHost) {
      try {
        await computerHost.chrome.restore(
          path.join(app.getPath('userData'), 'hivedeck-chrome.bin'),
          safeStorage
        );
      } catch {
        console.warn('Chrome pairing unavailable. Pair HiveDeck Companion again.');
      }
    }
    applyAppBranding();
    registerWebviewGuards();
    registerIpcHandlers();

    if (standalone) {
      const port = Number(process.env.HIVEDECK_PORT);
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error('Invalid HiveDeck port');
      await waitForHealth(port);
      windowUrl = 'http://127.0.0.1:' + port;
      mainWindow = createMainWindow(
        windowUrl +
          companionRoute(process.env.HIVEWORLD_ROUTE || '/operations/orbit')
      );
      return;
    }
    if (isDev) {
      const frontendPort = Number(process.env.FRONTEND_PORT || 3001);
      const backendPort = Number(process.env.BACKEND_PORT || 3002);
      windowUrl = `http://localhost:${frontendPort}`;
      ensureWindow();
      notifications.start(backendPort, electronSecret);
      computerHost?.start(backendPort,electronSecret);
      cdpHost.start(backendPort);
      return;
    }

    try {
      const { port, url } = await startEmbeddedServer();
      windowUrl = url;
      ensureWindow();
      notifications.start(port, electronSecret);
      computerHost?.start(port,electronSecret);
      cdpHost.start(port);
      setupAutoUpdater();
    } catch (err) {
      console.error('Failed to start HiveKanban desktop:', err);
      app.quit();
    }
  })
  .catch((error) => {
    console.error('Desktop startup failed', error);
    app.exit(1);
  });
