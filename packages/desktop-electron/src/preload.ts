import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopBridge,
  ElectronBrowserUiEvent,
  RegisterWebviewPayload,
  SetTakeOverPayload,
  UnregisterWebviewPayload,
} from './types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => {
    cb(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const bridge: DesktopBridge = {
  isElectron: true,
  platform: process.platform,
  readClipboardText: () => ipcRenderer.invoke('desktop:read-clipboard-text'),
  isWindowFullscreen: () => ipcRenderer.invoke('desktop:is-fullscreen'),
  showNotification: (payload) =>
    ipcRenderer.invoke('desktop:show-notification', payload),
  onFullscreenChanged: (cb) =>
    subscribe<boolean>('desktop:fullscreen-changed', cb),
  onNotificationClicked: (cb) =>
    subscribe<{ deeplinkPath: string }>('desktop:notification-clicked', cb),
  onUpdateReady: (cb) =>
    subscribe<{ newVersion: string }>('desktop:update-installed', cb),
  restartAndInstallUpdate: () =>
    ipcRenderer.invoke('desktop:install-update-and-restart'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  inspectPoint: (...args) => ipcRenderer.invoke('browser:inspect-point', ...args),
  browserIssues: (...args) => ipcRenderer.invoke('browser:issues', ...args),
  qaLive: (workspaceId, domId) =>
    ipcRenderer.invoke('browser:qa-live', workspaceId, domId),
  qaViewport: (...args) => ipcRenderer.invoke('browser:qa-viewport', ...args),
  dockQa: (bounds) => ipcRenderer.invoke('browser:qa-dock', bounds),
  qaFrame: (workspaceId, index) =>
    ipcRenderer.invoke('browser:qa-frame', workspaceId, index),
  takeOverQa: (id, action) =>
    ipcRenderer.invoke('browser:qa-takeover', id, action),
  registerWebview: (payload: RegisterWebviewPayload) =>
    ipcRenderer.invoke('browser:register-webview', payload),
  unregisterWebview: (payload: UnregisterWebviewPayload) =>
    ipcRenderer.invoke('browser:unregister-webview', payload),
  openWebviewDevTools: (webContentsId: number) =>
    ipcRenderer.invoke('browser:open-devtools', { webContentsId }),
  captureWebviewScreenshot: (webContentsId: number, fullPage = false) =>
    ipcRenderer.invoke('browser:capture-screenshot', {
      webContentsId,
      fullPage,
    }),
  setBrowserTakeOver: (payload: SetTakeOverPayload) =>
    ipcRenderer.invoke('browser:set-take-over', payload),
  onBrowserCommand: (cb: (event: ElectronBrowserUiEvent) => void) =>
    subscribe<ElectronBrowserUiEvent>('browser:ui-event', cb),
};

contextBridge.exposeInMainWorld('hivekanbanDesktop', bridge);
contextBridge.exposeInMainWorld('hivedeckDesktop', bridge);
