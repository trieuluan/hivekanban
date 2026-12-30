import { CrewBrowser } from './crew-browser';
import { FeedbackLog, inspectPoint } from './browser-feedback';
import { setNativeZoom, zoomStatus } from './native-zoom';
import { QaSurface, scaleQaInput } from './qa-surface';
import type { QaLive, QaDock, CrewBounds } from './types';
import { randomUUID } from 'node:crypto';
import { PreviewNetwork, type NetworkRequest } from './preview-network';
import {
  BaseWindow,
  type BrowserWindow,
  webContents,
  type WebContents,
} from 'electron';
import WebSocket from 'ws';
import type {
  ElectronBrowserUiEvent,
  QaFrame,
  RegisterWebviewPayload,
  SetTakeOverPayload,
  UnregisterWebviewPayload,
} from './types';

interface ConsoleLogEntry {
  level: string;
  text: string;
  timestamp_ms: number;
}

interface NetworkErrorEntry {
  url: string;
  method: string | null;
  status: number | null;
  error_text: string | null;
  timestamp_ms: number;
}

interface ElementBox {
  ref_id: string;
  tag: string;
  role: string;
  label: string;
  placeholder: string | null;
  value: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SnapshotResult {
  url: string;
  title: string;
  viewport_width: number;
  viewport_height: number;
  elements: ElementBox[];
}

interface PreviewIdentity {
  tab_id: string | null;
  web_contents_id: number | null;
  connection: 'workbench' | 'background' | 'detached' | 'unbound';
}

interface BrowserStateSnapshot extends PreviewIdentity {
  workspace_id: string;
  project_key: string;
  engine_status: {
    status: 'ready';
    executable: string;
    source: string;
  };
  url: string;
  title: string;
  viewport_width: number;
  viewport_height: number;
  mobile: boolean;
  can_go_back: boolean;
  can_go_forward: boolean;
  console_error_count: number;
  network_error_count: number;
  agent_active: boolean;
  user_took_over: boolean;
}

interface TabSession {
  feedback?: FeedbackLog;
  workspaceId: string;
  tabId: string;
  projectKey: string;
  webContentsId: number;
  isHiddenFallback: boolean;
  hiddenWindow?: BaseWindow;
  expiry?: NodeJS.Timeout;
  surface?: QaSurface;
  consoleLogs: ConsoleLogEntry[];
  networkErrors: NetworkErrorEntry[];
  pendingRequestMeta: Map<string, { url: string; method?: string }>;
  network: PreviewNetwork;
  mobile: boolean;
  viewportWidth: number;
  viewportHeight: number;
  previewStarted?: number;
  acknowledgedUrl?: string;
  agentActive: boolean;
  userTookOver: boolean;
  awaitingSignIn: boolean;
  dialog?: boolean;
  debuggerAttached: boolean;
  agentHoldTimer?: NodeJS.Timeout;
  continuation?: NodeJS.Timeout;
  layoutZoom?: boolean;
  nativeZoom?: { host: string; original: number; applied: number };
  qa?: {
    mode: 'visible' | 'auto' | 'headless';
    name: string;
    ready: boolean;
    started: number;
    original?: { width: number; height: number; mobile: boolean };
    plan: string[];
    timeline: QaLive['timeline'];
    phase?: QaFrame['phase'];
    step?: number;
    assisted?: boolean;
    pending?: 'pause' | 'take';
  };
  cursor?: { x: number; y: number; label: string; time: number };
}

type RpcEnvelope = {
  execution_id?: string;
  req_id: number;
  workspace_id: string;
  project_key: string;
  request: NetworkRequest & {
    steps?: Array<{
      method: string;
      params: Record<string, unknown>;
      delay_ms: number;
    }>;
    probe?: string;
    operation?: {
      kind: string;
      accept?: boolean;
      prompt?: string;
      url?: string;
      tab_id?: string;
    };
    qa_id?: string;
    continuing?: boolean;
    result?: string;
    plan?: string[];
    timeline?: QaLive['timeline'];
    step?: number;
    done?: boolean;
    name?: string;
    qa_mode?: 'visible' | 'auto' | 'headless';
    action: string;
    url?: string;
    mobile?: boolean | null;
    percent?: number;
    zoom_percent?: number | null;
    width?: number | null;
    height?: number | null;
    reset?: boolean;
    target?: string;
    text?: string;
    submit?: boolean;
    key?: string;
    delta_x?: number;
    delta_y?: number;
    clear?: boolean;
    expression?: string;
    filename?: string | null;
    full_page?: boolean;
  };
};

const MAX_LOGS = 200;

function sanitizeKey(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
  return cleaned || 'default';
}

function isAuthWallUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    return (
      host === 'accounts.google.com' ||
      host === 'login.microsoftonline.com' ||
      host === 'appleid.apple.com' ||
      host.endsWith('.okta.com') ||
      host.endsWith('.auth0.com') ||
      path.includes('/oauth/') ||
      path.includes('/signin') ||
      path.includes('/login')
    );
  } catch {
    return false;
  }
}

export class CdpDebuggerHost {
  private qaTabs = new Map<string, TabSession>();
  readonly crew = new CrewBrowser((workspaceId) =>
    this.emitUiEvent({ type: 'crew_preview', workspaceId })
  );
  crewBrowser(
    workspace: string,
    execution: string,
    key?: string,
    bounds?: CrewBounds | null,
    stream = false
  ) {
    return this.crew.read(
      workspace,
      execution,
      key,
      (target) => {
        const tab = this.tabs.get(this.tabKey(workspace, target.tabId));
        if (
          !this.live(tab) ||
          tab !== target ||
          this.bindings.get(workspace)?.wc !== tab.webContentsId
        )
          return;
        const wc = webContents.fromId(tab.webContentsId);
        const url = this.tabLocation(tab);
        if (!wc || !url || isAuthWallUrl(wc.getURL())) return;
        return {
          wc,
          url,
          show: () => {
            const win = this.getMainWindow();
            const surface = tab.surface;
            if (
              !bounds ||
              !key ||
              !surface ||
              !win ||
              win.isDestroyed() ||
              win.isMinimized() ||
              !win.isVisible() ||
              !wc.debugger.isAttached() ||
              wc.isLoadingMainFrame() ||
              surface.failed
            )
              return false;
            const rect = this.viewerRect(win, bounds);
            if (!rect) return false;
            if (!surface.mounted) {
              for (const other of this.tabs.values())
                if (other !== tab) other.surface?.park();
            }
            surface.cursor = bounds.cursor;
            surface.expand = bounds.pip
              ? () =>
                  this.emitUiEvent({
                    type: 'crew_expand',
                    workspaceId: workspace,
                    key,
                  })
              : undefined;
            surface.mount(win, rect);
            return true;
          },
        };
      },
      bounds === null,
      bounds?.width && bounds.width > 0 && Number.isFinite(bounds.width)
        ? Math.ceil(bounds.width)
        : undefined,
      stream
    );
  }
  private tabs = new Map<string, TabSession>();
  // Registration order is unrelated to ownership. Keep a logical binding
  // even if React temporarily destroys the underlying WebContents.
  private bindings = new Map<
    string,
    {
      key: string;
      project: string;
      tabId: string;
      wc: number;
      url: string;
      owner: boolean;
      signingIn: boolean;
      opened?: string;
      detached?: {
        consoleLogs: ConsoleLogEntry[];
        networkErrors: NetworkErrorEntry[];
        until: number;
      };
      viewport?: { width: number; height: number; mobile: boolean };
    }
  >();
  private snapshotSequence = 0;
  private activeTabs = new Map<string, string>();
  private pending = new Map<string, Promise<void>>();

  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private backendPort = 3002;
  private secret: string;
  private getMainWindow: () => BrowserWindow | null;

  constructor(getMainWindow: () => BrowserWindow | null, secret: string) {
    this.getMainWindow = getMainWindow;
    this.secret = secret;
  }

  start(backendPort: number): void {
    this.backendPort = backendPort;
    this.stopped = false;
    this.connectWs();
  }

  stop(): void {
    this.stopped = true;
    this.lastQa.clear();
    this.closeQaTabs();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    for (const session of this.tabs.values()) {
      clearTimeout(session.continuation);
      this.crew.stop(session.workspaceId);
      if (session.hiddenWindow && !session.hiddenWindow.isDestroyed()) {
        session.hiddenWindow.close();
      }
    }
    this.crew.flush();
    this.tabs.clear();
    this.bindings.clear();
    this.activeTabs.clear();
  }

  private tabKey(workspaceId: string, tabId: string): string {
    return `${workspaceId}:${tabId}`;
  }

  private emitUiEvent(event: ElectronBrowserUiEvent): void {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('browser:ui-event', event);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWs();
    }, 1000);
  }

  private connectWs(): void {
    if (this.stopped) return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    const url = `ws://127.0.0.1:${this.backendPort}/api/electron-browser/ws`;
    const headers: Record<string, string> = {};
    if (this.secret) {
      headers['x-hivekanban-electron-secret'] = this.secret;
    }

    const socket = new WebSocket(url, { headers });
    this.ws = socket;

    socket.on('open', () => {
      // Ready to receive RPC calls from Rust backend
    });

    socket.on('message', (raw) => {
      void this.handleBackendMessage(socket, raw.toString());
    });

    socket.on('close', () => {
      if (this.ws === socket) {
        // Keep isolated targets through a short transport reconnect. Never replay input.
        const disconnected = new Set(this.qaTabs.keys());
        setTimeout(() => {
          if (this.ws?.readyState !== WebSocket.OPEN)
            for (const key of disconnected) this.closeQaTabs(undefined, key);
        }, 4500).unref();
        for (const session of this.tabs.values()) {
          const wc = webContents.fromId(session.webContentsId);
          if (wc) void session.network.reset(wc).catch(() => {});
        }
        for (const session of this.tabs.values())
          this.crew.stop(session.workspaceId);
        this.ws = null;
      }
      this.scheduleReconnect();
    });

    socket.on('error', () => {
      // close handler will schedule reconnect
    });
  }

  async registerWebview(payload: RegisterWebviewPayload): Promise<void> {
    const wc = webContents.fromId(payload.webContentsId);
    if (!wc || wc.isDestroyed()) return;

    const key = this.tabKey(payload.workspaceId, payload.tabId);
    const existing = this.tabs.get(key);
    if (existing && existing.webContentsId !== payload.webContentsId)
      this.unregisterWebview(existing);
    if (payload.active) this.activeTabs.set(payload.workspaceId, key);
    else if (
      payload.active === false &&
      this.activeTabs.get(payload.workspaceId) === key
    )
      this.activeTabs.delete(payload.workspaceId);
    if (existing?.webContentsId === payload.webContentsId) return;
    const bound = this.bindings.get(payload.workspaceId);
    const resume =
      bound?.key === key && bound.project === payload.projectKey ? bound : null;
    const session: TabSession = {
      workspaceId: payload.workspaceId,
      tabId: payload.tabId,
      projectKey: payload.projectKey,
      webContentsId: payload.webContentsId,
      isHiddenFallback: false,
      feedback: new FeedbackLog(),
      consoleLogs: [],
      networkErrors: [],
      pendingRequestMeta: new Map(),
      network: new PreviewNetwork(),
      mobile: false,
      viewportWidth: 1280,
      viewportHeight: 800,
      agentActive: false,
      userTookOver: resume?.owner ?? false,
      awaitingSignIn: resume?.signingIn ?? false,
      debuggerAttached: false,
    };
    this.tabs.set(key, session);
    // A late Workbench mount must not tear down an in-flight background open.
    const remember = () => {
      const pin = this.bindings.get(session.workspaceId);
      if (pin?.wc === wc.id && this.tabs.get(key) === session)
        pin.url = wc.getURL();
    };
    wc.on('did-navigate', remember);
    wc.on('did-navigate-in-page', remember);
    wc.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) {
        session.feedback?.clear();
        session.consoleLogs = [];
        session.networkErrors = [];
        session.pendingRequestMeta.clear();
        this.emitAgentState(session);
      }
    });
    await this.attachDebugger(session, wc);
    this.emitAgentState(session);

    wc.once('destroyed', () => this.unregisterWebview(session));

    // SPA login screens can appear after the initial document has loaded.
    wc.on('did-finish-load', () => void this.checkSignIn(session, wc));
    wc.on('did-navigate-in-page', () => void this.checkSignIn(session, wc));
  }

  unregisterWebview(payload: UnregisterWebviewPayload): void {
    const key = this.tabKey(payload.workspaceId, payload.tabId);
    const cur = this.tabs.get(key);
    if (!cur) return;
    if (
      payload.webContentsId != null &&
      cur.webContentsId !== payload.webContentsId
    ) {
      return;
    }
    const wc = webContents.fromId(cur.webContentsId);
    if (wc) void cur.network.reset(wc).catch(() => {});
    this.tabs.delete(key);
    if (this.activeTabs.get(payload.workspaceId) === key)
      this.activeTabs.delete(payload.workspaceId);
    if (cur.agentHoldTimer) clearTimeout(cur.agentHoldTimer);
    if (cur.expiry) clearTimeout(cur.expiry);
    clearTimeout(cur.continuation);
    const pin = this.bindings.get(payload.workspaceId);
    if (pin?.wc === cur.webContentsId) {
      pin.owner = cur.userTookOver;
      pin.signingIn = cur.awaitingSignIn;
      pin.viewport = {
        width: cur.viewportWidth,
        height: cur.viewportHeight,
        mobile: cur.mobile,
      };
      if (!cur.isHiddenFallback && !pin.owner && !pin.signingIn) {
        const detached = {
          consoleLogs: cur.consoleLogs,
          networkErrors: cur.networkErrors,
          until: Date.now() + 120000,
        };
        pin.detached = detached;
        setTimeout(() => {
          if (pin.detached === detached) pin.detached = undefined;
        }, 120000).unref();
      }
      if (wc && !wc.isDestroyed()) pin.url = wc.getURL() || pin.url;
    }
  }

  browserIssues(workspace: string, tab: string) {
    const session = this.tabs.get(this.tabKey(workspace, tab));
    return session?.awaitingSignIn ? [] : (session?.feedback?.list() ?? []);
  }

  clearBrowserIssues(
    workspace: string,
    tab: string,
    kind?: 'network' | 'console'
  ) {
    const session = this.tabs.get(this.tabKey(workspace, tab));
    if (!session) return;
    session.feedback?.clear(kind);
    if (!kind || kind === 'console') session.consoleLogs = [];
    if (!kind || kind === 'network') session.networkErrors = [];
    this.emitAgentState(session);
  }

  async inspectPoint(
    workspace: string,
    tab: string,
    x: number,
    y: number,
    full: boolean
  ) {
    const key = this.tabKey(workspace, tab);
    const session = this.tabs.get(key);
    if (!session?.feedback || session.awaitingSignIn) return null;
    const wc = webContents.fromId(session.webContentsId);
    if (!wc || wc.getType() !== 'webview' || wc.isDestroyed()) return null;
    const point = await inspectPoint(wc, x, y, full);
    return this.tabs.get(key) === session && !session.awaitingSignIn
      ? point
      : null;
  }

  openDevTools(webContentsId: number): void {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return;
    wc.openDevTools({ mode: 'detach' });
  }

  async captureScreenshotPngBase64(
    webContentsId: number,
    fullPage = false
  ): Promise<string | null> {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return null;

    try {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach('1.3');
      }
      const res = (await wc.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: Boolean(fullPage),
      })) as { data?: string };
      return res.data ?? null;
    } catch {
      const image = await wc.capturePage();
      return image.toPNG().toString('base64');
    }
  }

  private notifyQaReady(session: TabSession) {
    if (!session.qa || session.qa.mode === 'headless') return;
    this.lastQa.delete(session.workspaceId);
    session.qa.ready = true;
    this.emitUiEvent({ type: 'qa_changed', workspaceId: session.workspaceId });
  }

  private lastQa = new Map<string, QaLive>();
  async qaViewport(id: string, width: number, height: number, mobile: boolean) {
    const tab = this.qaTabs.get(id);
    if (
      !tab?.qa ||
      tab.qa.phase !== 'owner' ||
      tab.userTookOver ||
      !tab.surface ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 200 ||
      width > 2400 ||
      height < 200 ||
      height > 1800 ||
      typeof mobile !== 'boolean'
    )
      return false;
    tab.qa.original ??= {
      width: tab.viewportWidth,
      height: tab.viewportHeight,
      mobile: tab.mobile,
    };
    await this.applyViewportEmulation(tab, tab.surface.page.webContents, {
      width,
      height,
      mobile,
    });
    this.emitUiEvent({ type: 'qa_changed', workspaceId: tab.workspaceId });
    return true;
  }
  private viewerRect(win: BrowserWindow, bounds: Electron.Rectangle) {
    const z = win.webContents.getZoomFactor();
    const [w, h] = win.getContentSize();
    const [x, y, width, height] = [
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
    ].map((n) => Math.round(n * z));
    if (
      ![x, y, width, height].every(Number.isFinite) ||
      x < 0 ||
      y < 0 ||
      width < 32 ||
      height < 32 ||
      x + width > w + 1 ||
      y + height > h + 1
    ) {
      return null;
    }
    return { x, y, width, height };
  }

  dockQa(bounds: QaDock | { id: string }) {
    const session = this.qaTabs.get(bounds.id);
    if (!session?.surface) return false;
    if (!('workspaceId' in bounds)) {
      session.surface.park();
      return true;
    }
    const win = this.getMainWindow();
    if (
      !win ||
      win.isDestroyed() ||
      session.userTookOver ||
      session.workspaceId !== bounds.workspaceId ||
      !session.qa?.ready ||
      session.qa.mode === 'headless'
    )
      return false;
    const rect = this.viewerRect(win, bounds);
    if (!rect) {
      session.surface.park();
      return false;
    }
    for (const t of this.qaTabs.values()) if (t !== session) t.surface?.park();
    session.surface.mount(win, rect);
    return true;
  }

  async qaLive(workspaceId: string, domId?: string): Promise<QaLive[]> {
    const live: QaLive[] = [];
    for (const [id, t] of this.qaTabs) {
      const q = t.qa;
      if (
        !q?.ready ||
        q.mode === 'headless' ||
        t.userTookOver ||
        t.workspaceId !== workspaceId
      )
        continue;
      const wc = webContents.fromId(t.webContentsId);
      if (!wc || wc.isDestroyed()) continue;
      let dom: string[] = [];
      if (domId === id && wc.debugger.isAttached()) {
        const res = await wc.debugger
          .sendCommand('Runtime.evaluate', {
            expression: `(()=>{
          const nodes=[document.activeElement,...document.querySelectorAll('dialog,[role=dialog],[aria-expanded=true],button,input,select,textarea,main,nav')];
          return [...new Set(nodes)].filter(Boolean).slice(0,35).map(el=>((el===document.activeElement?'▶ ':'')+'<'+el.localName+['id','role','aria-expanded','aria-label','open'].filter(k=>el.hasAttribute(k)).map(k=>' '+k+'="'+el.getAttribute(k).slice(0,48)+'"').join('')+'>'));
        })()`,
            timeout: 150,
            returnByValue: true,
          })
          .catch(() => null);
        if (Array.isArray(res?.result?.value))
          dom = res.result.value
            .filter((v: unknown) => typeof v === 'string')
            .slice(0, 35);
      }
      if (this.qaTabs.get(id) !== t) continue;
      live.push({
        id,
        workspaceId,
        name: q.name,
        phase: q.pending ? 'pending' : (q.phase ?? 'running'),
        step: q.step ?? 0,
        width: t.viewportWidth,
        height: t.viewportHeight,
        zoomPercent: Math.round(wc.getZoomFactor() * 100),
        started: q.started,
        plan: q.plan,
        timeline: q.timeline,
        logs: t.consoleLogs
          .slice(-40)
          .map((e) => e.level + ' · ' + e.text.slice(0, 320)),
        network: t.network.summary(),
        dom,
      });
    }
    const previous = this.lastQa.get(workspaceId);
    return live.length || !previous ? live : [previous];
  }

  async qaFrame(
    workspaceId: string | null,
    index: number,
    floatingOnly = false
  ): Promise<QaFrame | null> {
    const tabs = [...this.qaTabs.entries()].filter(
      ([, tab]) =>
        tab.qa?.ready &&
        !tab.userTookOver &&
        (floatingOnly
          ? tab.qa.mode === 'visible' && tab.workspaceId !== workspaceId
          : tab.qa.mode === 'visible' ||
            (tab.qa.mode === 'auto' && tab.workspaceId === workspaceId))
    );
    const selected = tabs[index % tabs.length];
    if (!selected) return null;
    const [id, tab] = selected;
    const wc = webContents.fromId(tab.webContentsId);
    if (!wc || wc.isDestroyed()) return null;
    try {
      // Capture the emulated viewport, never the owner's WebContents or the desktop.
      const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 55,
        captureBeyondViewport: false,
        optimizeForSpeed: true,
      });
      if (!data || this.qaTabs.get(id) !== tab || tab.userTookOver) return null;
      const c = tab.cursor;
      return {
        id,
        name: tab.qa!.name,
        phase: tab.qa!.pending ? 'pending' : (tab.qa!.phase ?? 'running'),
        step: tab.qa!.step,
        width: tab.viewportWidth,
        height: tab.viewportHeight,
        jpeg: data,
        count: tabs.length,
        cursor:
          c && Date.now() - c.time < 1800
            ? { x: c.x, y: c.y, label: c.label }
            : undefined,
      };
    } catch {
      return null;
    }
  }

  async takeOverQa(
    id: string,
    action: 'pause' | 'take' | 'resume' = 'take'
  ): Promise<boolean> {
    const tab = this.qaTabs.get(id);
    const win = tab?.hiddenWindow;
    const qa = tab?.qa;
    if (
      !tab ||
      !qa?.ready ||
      qa.mode === 'headless' ||
      tab.userTookOver ||
      !win ||
      win.isDestroyed() ||
      qa.phase === 'finishing'
    )
      return false;
    if (action === 'resume') {
      if (qa.phase === 'owner') {
        if (qa.original && tab.surface) {
          await this.applyViewportEmulation(
            tab,
            tab.surface.page.webContents,
            qa.original
          );
          qa.original = undefined;
        }
        win.hide();
        tab.surface?.control(false);
      }
      qa.pending = undefined;
      qa.phase = 'running';
    } else if (action === 'take' || action === 'pause') {
      qa.pending = action;
    } else return false;
    this.emitUiEvent({ type: 'qa_changed', workspaceId: tab.workspaceId });
    return true;
  }

  private clearDialog(tab: TabSession) {
    if (!tab.dialog) return;
    tab.dialog = false;
    const wc = webContents.fromId(tab.webContentsId);
    if (wc && !wc.isDestroyed())
      void wc
        .executeJavaScript('window.__hiveRestoreDialog?.()')
        .catch(() => {});
  }

  private pointer(
    tab: TabSession,
    pt: { x: number; y: number },
    label: string
  ) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
    if (!tab.qa && tab.viewportWidth && tab.viewportHeight) {
      this.crew.record(tab, label, {
        x: pt.x / tab.viewportWidth,
        y: pt.y / tab.viewportHeight,
      });
    }
    // Only the painted pointer uses physical view coordinates. CDP input
    // stays in CSS pixels even when the native page zoom changes.
    const factor = webContents.fromId(tab.webContentsId)?.getZoomFactor() ?? 1;
    pt = { x: pt.x * factor, y: pt.y * factor };
    tab.surface?.point(pt.x, pt.y, label);
    if (tab.qa) {
      tab.cursor = { x: pt.x, y: pt.y, label, time: Date.now() };
    } else if (!tab.isHiddenFallback) {
      this.emitUiEvent({
        type: 'agent_cursor',
        workspaceId: tab.workspaceId,
        tabId: tab.tabId,
        x: pt.x,
        y: pt.y,
        label,
      });
    }
  }

  private closeQaTabs(workspaceId?: string, key?: string): void {
    for (const [id, tab] of this.qaTabs) {
      if (
        (workspaceId && tab.workspaceId !== workspaceId) ||
        (key && key !== id)
      )
        continue;
      if (tab.qa?.phase === 'owner' && !this.stopped) {
        tab.surface?.park();
        tab.hiddenWindow?.show();
        tab.userTookOver = true;
        this.emitUiEvent({ type: 'qa_changed', workspaceId: tab.workspaceId });
        continue;
      }
      if (tab.userTookOver && !this.stopped) continue;
      this.qaTabs.delete(id);
      clearTimeout(tab.agentHoldTimer);
      if (tab.hiddenWindow && !tab.hiddenWindow.isDestroyed()) {
        const wc = tab.surface?.page.webContents;
        const partition = wc?.session;
        if (wc) void tab.network.reset(wc).catch(() => {});
        tab.hiddenWindow.destroy();
        void partition?.clearStorageData().catch(() => {});
      }
    }
  }

  setUserTakeOver(payload: SetTakeOverPayload): void {
    if (payload.active && !payload.tabId) this.closeQaTabs(payload.workspaceId);
    const pin = this.bindings.get(payload.workspaceId);
    if (pin && (!payload.tabId || payload.tabId === pin.tabId)) {
      pin.owner = payload.active;
      if (!payload.active) pin.signingIn = false;
      else pin.detached = undefined;
    }
    for (const session of this.tabs.values()) {
      if (session.workspaceId !== payload.workspaceId) continue;
      if (payload.tabId && session.tabId !== payload.tabId) continue;
      this.clearDialog(session);
      session.userTookOver = payload.active;
      if (payload.active) session.surface?.park();

      if (payload.active && session.agentHoldTimer)
        clearTimeout(session.agentHoldTimer);
      const wc = webContents.fromId(session.webContentsId);
      session.acknowledgedUrl =
        !payload.active && wc && !wc.isDestroyed() ? wc.getURL() : undefined;
      if (payload.active && wc) void session.network.reset(wc).catch(() => {});
      if (!payload.active) {
        session.awaitingSignIn = false;
      } else {
        session.agentActive = false;
      }
      this.emitAgentState(session);
    }
  }

  private emitAgentState(session: TabSession): void {
    if (
      session.isHiddenFallback ||
      this.tabs.get(this.tabKey(session.workspaceId, session.tabId)) !== session
    )
      return;
    this.emitUiEvent({
      type: 'agent_state',
      workspaceId: session.workspaceId,
      tabId: session.tabId,
      previewStarted: session.previewStarted,
      agentActive: session.agentActive,
      userTookOver: session.userTookOver,
      awaitingSignIn: session.awaitingSignIn,
      consoleErrorCount: session.consoleLogs.filter((l) => l.level === 'error')
        .length,
      networkErrorCount: session.networkErrors.length,
    });
  }

  private markAgentBusy(session: TabSession, busy: boolean): void {
    clearTimeout(session.continuation);
    if (busy && !session.isHiddenFallback)
      session.previewStarted ??= Date.now();
    if (session.isHiddenFallback && !session.qa && session.hiddenWindow) {
      clearTimeout(session.expiry);
      session.expiry = setTimeout(() => {
        if (session.hiddenWindow && !session.hiddenWindow.isDestroyed())
          session.hiddenWindow.destroy();
      }, 15 * 60_000);
      session.expiry.unref();
    }
    session.agentActive = busy;
    if (session.agentHoldTimer) {
      clearTimeout(session.agentHoldTimer);
      session.agentHoldTimer = undefined;
    }
    this.emitAgentState(session);
    if (busy) {
      session.agentHoldTimer = setTimeout(() => {
        session.agentActive = false;
        this.emitAgentState(session);
      }, 4500);
    }
  }

  private async attachDebugger(
    session: TabSession,
    wc: WebContents
  ): Promise<void> {
    if (session.debuggerAttached && wc.debugger.isAttached()) return;
    try {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach('1.3');
      }
      session.debuggerAttached = true;

      const listener = (
        _event: Electron.Event,
        method: string,
        params: any
      ) => {
        if (session.userTookOver) return;
        if (!session.awaitingSignIn)
          session.feedback?.event(wc, method, params, () => {
            this.emitAgentState(session);
          });
        if (
          !session.qa &&
          !session.awaitingSignIn &&
          /^(Runtime\.exceptionThrown|Runtime\.consoleAPICalled|Log\.entryAdded|Network\.(requestWillBeSent|responseReceived|loadingFailed|loadingFinished))$/.test(
            method
          ) &&
          !isAuthWallUrl(wc.getURL())
        )
          this.crew.event(
            session,
            wc,
            method,
            params,
            this.tabLocation(session) ?? ''
          );
        session.network.event(wc, method, params);
        if (method === 'Runtime.consoleAPICalled') {
          const args = Array.isArray(params?.args) ? params.args : [];
          const text = args
            .map((a: { value?: unknown; description?: string }) =>
              a.value !== undefined ? String(a.value) : (a.description ?? '')
            )
            .filter(Boolean)
            .join(' ');
          const level = String(params?.type ?? 'log').toLowerCase();
          if (text) {
            this.pushConsoleLog(session, {
              level,
              text,
              timestamp_ms: Date.now(),
            });
          }
        } else if (method === 'Log.entryAdded') {
          const entry = params?.entry;
          if (entry?.text) {
            this.pushConsoleLog(session, {
              level: String(entry.level ?? 'info').toLowerCase(),
              text: String(entry.text),
              timestamp_ms: Date.now(),
            });
          }
        } else if (method === 'Network.requestWillBeSent') {
          const reqId = String(params?.requestId ?? '');
          if (reqId && params?.request?.url) {
            session.pendingRequestMeta.set(reqId, {
              url: String(params.request.url),
              method: params.request.method
                ? String(params.request.method)
                : undefined,
            });
            if (session.pendingRequestMeta.size > 400) {
              const firstKey = session.pendingRequestMeta.keys().next().value;
              if (firstKey) session.pendingRequestMeta.delete(firstKey);
            }
          }
        } else if (method === 'Network.responseReceived') {
          const status = Number(params?.response?.status ?? 0);
          if (status >= 400) {
            const reqId = String(params?.requestId ?? '');
            const meta = session.pendingRequestMeta.get(reqId);
            this.pushNetworkError(session, {
              url: String(params?.response?.url ?? meta?.url ?? ''),
              method: meta?.method ?? null,
              status,
              error_text: params?.response?.statusText
                ? String(params.response.statusText)
                : null,
              timestamp_ms: Date.now(),
            });
          }
        } else if (method === 'Network.loadingFailed') {
          const reqId = String(params?.requestId ?? '');
          const meta = session.pendingRequestMeta.get(reqId);
          this.pushNetworkError(session, {
            url: meta?.url ?? '',
            method: meta?.method ?? null,
            status: null,
            error_text: params?.errorText ? String(params.errorText) : 'Failed',
            timestamp_ms: Date.now(),
          });
        }
      };
      wc.debugger.on('message', listener);
      wc.debugger.once('detach', () => {
        session.debuggerAttached = false;
        this.clearDialog(session);
        wc.debugger.off('message', listener);
        // Reattaching cannot restore interception before the page sends another request.
        if (
          session.qa &&
          session.network.hasFixtures &&
          !wc.isDestroyed() &&
          [...this.qaTabs.values()].includes(session)
        ) {
          session.hiddenWindow?.destroy();
        }
      });

      const withTimeout = <T>(
        p: Promise<T>,
        ms = 2500
      ): Promise<T | undefined> =>
        Promise.race([
          p,
          new Promise<undefined>((resolve) =>
            setTimeout(() => resolve(undefined), ms)
          ),
        ]);

      await withTimeout(
        Promise.allSettled([
          wc.debugger.sendCommand('Page.enable'),
          wc.debugger.sendCommand('Runtime.enable'),
          wc.debugger.sendCommand('Log.enable'),
          wc.debugger.sendCommand('Network.enable'),
          wc.debugger.sendCommand('DOM.enable'),
          wc.debugger.sendCommand('Accessibility.enable'),
        ])
      );
    } catch {
      session.debuggerAttached = wc.debugger.isAttached();
    }
  }

  private pushConsoleLog(session: TabSession, entry: ConsoleLogEntry): void {
    session.consoleLogs.push(entry);
    if (session.consoleLogs.length > MAX_LOGS) {
      session.consoleLogs.shift();
    }
    if (entry.level === 'error') {
      this.emitAgentState(session);
    }
  }

  private pushNetworkError(
    session: TabSession,
    entry: NetworkErrorEntry
  ): void {
    session.networkErrors.push(entry);
    if (session.networkErrors.length > MAX_LOGS) {
      session.networkErrors.shift();
    }
    this.emitAgentState(session);
  }

  workspaceForWebview(id: number) {
    return [...this.tabs.values()].find((t) => t.webContentsId === id)
      ?.workspaceId;
  }

  private tabLocation(tab: TabSession) {
    const url = webContents.fromId(tab.webContentsId)?.getURL();
    if (!url || url === 'about:blank') return url;
    // The tab list can include unrelated Owner pages. Omit credentials, query and fragment.
    try {
      const page = new URL(url);
      return /^https?:$/.test(page.protocol)
        ? page.origin + page.pathname
        : page.protocol;
    } catch {
      return '';
    }
  }

  private identity(session: TabSession): PreviewIdentity {
    return {
      tab_id: session.tabId,
      web_contents_id: session.webContentsId,
      connection: session.isHiddenFallback ? 'background' : 'workbench',
    };
  }

  private live(
    tab: TabSession | undefined,
    project?: string
  ): tab is TabSession {
    return (
      !!tab &&
      (!project || tab.projectKey === project) &&
      webContents.fromId(tab.webContentsId)?.isDestroyed() === false
    );
  }

  private bind(tab: TabSession) {
    const wc = webContents.fromId(tab.webContentsId);
    if (
      !wc ||
      wc.isDestroyed() ||
      this.tabs.get(this.tabKey(tab.workspaceId, tab.tabId)) !== tab
    )
      throw Error(
        'Preview tab detached. List tabs or call preview_open with the intended URL.'
      );
    const previous = this.bindings.get(tab.workspaceId);
    // Only an explicit selection (not a late registration) retires an old
    // unattended target. Leave all Owner webviews intact.
    if (previous && previous.wc !== wc.id) {
      const retired = this.tabs.get(previous.key);
      if (
        retired?.isHiddenFallback &&
        retired.webContentsId === previous.wc &&
        !retired.userTookOver &&
        !retired.awaitingSignIn &&
        !retired.hiddenWindow?.isDestroyed()
      )
        retired.hiddenWindow?.destroy();
    }
    this.bindings.set(tab.workspaceId, {
      opened:
        previous?.tabId === tab.tabId && previous.project === tab.projectKey
          ? previous.opened
          : undefined,
      key: this.tabKey(tab.workspaceId, tab.tabId),
      project: tab.projectKey,
      tabId: tab.tabId,
      wc: wc.id,
      url: wc.getURL(),
      owner: tab.userTookOver,
      signingIn: tab.awaitingSignIn,
    });
    return tab;
  }

  private visibleTabs(workspaceId: string, project?: string) {
    return [...this.tabs.values()].filter(
      (tab) =>
        tab.workspaceId === workspaceId &&
        !tab.isHiddenFallback &&
        this.live(tab, project)
    );
  }

  private findSessionForWorkspace(
    workspaceId: string,
    project?: string
  ): TabSession | null {
    const pin = this.bindings.get(workspaceId);
    if (pin) {
      const tab = this.tabs.get(pin.key);
      if (!this.live(tab, pin.project) || (project && project !== pin.project))
        return null;
      if (pin.wc !== tab.webContentsId) {
        const url = webContents.fromId(tab.webContentsId)!.getURL();
        // Same logical tab is insufficient after a remount with a stale initial URL.
        if (!pin.url || pin.url !== url) return null;
      }
      return tab;
    }
    const candidates = this.visibleTabs(workspaceId, project).filter((t) => {
      const url = webContents.fromId(t.webContentsId)!.getURL();
      return url && url !== 'about:blank';
    });
    const active = this.activeTabs.get(workspaceId);
    if (active)
      return (
        candidates.find((t) => this.tabKey(workspaceId, t.tabId) === active) ??
        null
      );
    return candidates.length === 1 ? candidates[0] : null;
  }

  // Never send input to a replacement document. Only a fresh observation can
  // reconnect after remount. A background recovery uses the explicit opening
  // URL, never a guessed SPA path, OAuth callback, query string or form target.
  private async requireTarget(
    workspaceId: string,
    projectKey: string,
    action: string
  ) {
    const original = this.bindings.get(workspaceId);
    const deadline = Date.now() + 1200;
    do {
      const target = this.findSessionForWorkspace(workspaceId, projectKey);
      if (target) {
        if (
          original &&
          original.wc !== target.webContentsId &&
          action !== 'snapshot'
        )
          throw Error(
            'STALE_REFERENCE: Preview remounted. Take a new preview_snapshot before continuing.'
          );
        if (original?.viewport && original.wc !== target.webContentsId) {
          this.ensureNotTakenOver(target);
          const wc = webContents.fromId(target.webContentsId)!;
          await this.attachDebugger(target, wc);
          await this.applyViewportEmulation(target, wc, original.viewport);
          if (wc.getURL() !== original.url)
            throw Error('TARGET_MISMATCH: verify the remounted page.');
        }
        return this.bind(target);
      }
      if (!this.bindings.has(workspaceId)) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (Date.now() < deadline);
    if (
      action === 'snapshot' &&
      original &&
      original === this.bindings.get(workspaceId) &&
      original.project === projectKey &&
      !original.owner &&
      !original.signingIn &&
      original.opened &&
      original.detached &&
      original.detached.until > Date.now() &&
      !this.tabs.has(original.key) &&
      !this.tabs.has(this.tabKey(workspaceId, '__hidden__'))
    ) {
      const page = new URL(original.opened);
      if (
        /^https?:$/.test(page.protocol) &&
        !page.username &&
        !page.password &&
        !page.search &&
        !page.hash &&
        page.pathname === '/' &&
        !isAuthWallUrl(original.url) &&
        URL.canParse(original.url) &&
        page.origin === new URL(original.url).origin
      ) {
        const fallback = await this.ensureHiddenFallbackSession(
          workspaceId,
          projectKey
        );
        const wc = webContents.fromId(fallback.webContentsId);
        if (!wc || original.owner || fallback.userTookOver)
          throw Error('TARGET_DETACHED: check Preview control');
        this.markAgentBusy(fallback, true);
        if (original.viewport)
          await this.applyViewportEmulation(fallback, wc, original.viewport);
        this.ensureNotTakenOver(fallback);
        if (original.owner || this.tabs.has(original.key)) {
          fallback.hiddenWindow?.destroy();
          throw Error(
            'TARGET_DETACHED: Preview changed during recovery. Refresh the snapshot.'
          );
        }
        await wc.loadURL(page.href);
        if (
          original.owner ||
          new URL(wc.getURL()).origin !== page.origin ||
          isAuthWallUrl(wc.getURL())
        ) {
          fallback.hiddenWindow?.destroy();
          throw Error(
            'AUTH_REQUIRED: verify the signed-in Workbench tab before proceeding'
          );
        }
        return this.bind(fallback);
      }
    }
    throw Error(
      'TARGET_DETACHED: No connected Preview target. Use preview_control tabs / switch_tab or preview_open with the requested URL.'
    );
  }

  private async ensureHiddenFallbackSession(
    workspaceId: string,
    projectKey: string,
    qaKey?: string
  ): Promise<TabSession> {
    const existing = qaKey
      ? this.qaTabs.get(qaKey)
      : this.tabs.get(this.tabKey(workspaceId, '__hidden__'));
    if (this.live(existing)) {
      if (existing.projectKey !== projectKey)
        throw new Error('Preview project changed. Reopen the workspace.');
      return existing;
    }

    const partition = qaKey
      ? 'qa-' + qaKey
      : `persist:project-${sanitizeKey(projectKey)}`;
    // A parking container needs no renderer of its own.
    const win = new BaseWindow({ show: false, width: 1280, height: 800 });
    const surface = new QaSurface(win, partition, !!qaKey);
    const target = surface.page.webContents;
    const key = this.tabKey(workspaceId, '__hidden__');
    const session: TabSession = {
      workspaceId,
      tabId: '__hidden__',
      projectKey,
      webContentsId: target.id,
      surface,
      isHiddenFallback: true,
      hiddenWindow: win,
      consoleLogs: [],
      networkErrors: [],
      pendingRequestMeta: new Map(),
      network: new PreviewNetwork(),
      mobile: false,
      viewportWidth: 1280,
      viewportHeight: 800,
      agentActive: false,
      userTookOver: false,
      awaitingSignIn: false,
      debuggerAttached: false,
    };
    if (qaKey) {
      this.qaTabs.set(qaKey, session);
      target.once('destroyed', () => {
        if (!win.isDestroyed()) win.destroy();
      });
      target.setWindowOpenHandler(() => ({ action: 'deny' }));
      target.session.setPermissionRequestHandler((_wc, _perm, respond) =>
        respond(false)
      );
      target.session.on('will-download', (event) => event.preventDefault());
      const expiry = setTimeout(
        () => this.closeQaTabs(workspaceId, qaKey),
        100000
      );
      win.once('closed', () => {
        clearTimeout(expiry);
        this.qaTabs.delete(qaKey);
        if (session.qa?.mode !== 'headless')
          this.emitUiEvent({ type: 'qa_changed', workspaceId });
      });
    } else {
      this.tabs.set(key, session);
      target.on('did-start-navigation', (_event, url, inPlace, main) => {
        if (main && (!inPlace || isAuthWallUrl(url))) surface.park();
      });
      target.once('destroyed', () => this.unregisterWebview(session));
    }

    await target.loadURL('about:blank').catch(() => undefined);
    target.focus();
    await this.attachDebugger(session, target);
    if (!qaKey)
      await this.applyViewportEmulation(session, target, { reset: true });
    return session;
  }

  // The renderer creates a blank tab. Only the host navigates it, after
  // the debugger and viewport are ready. Never navigate a manual tab on timeout.
  private async openPreviewTab(
    workspaceId: string,
    projectKey: string,
    url: string,
    crewLive: boolean
  ) {
    // Reuse the exact already-loaded page, without reloading an authenticated SPA.
    const active = this.activeTabs.get(workspaceId);
    const matches = this.visibleTabs(workspaceId, projectKey).filter(
      (t) =>
        url !== 'about:blank' &&
        webContents.fromId(t.webContentsId)!.getURL() === new URL(url).href
    );
    const selected = matches.find(
      (t) => this.tabKey(workspaceId, t.tabId) === active
    );
    const pinned = matches.find(
      (t) => this.bindings.get(workspaceId)?.wc === t.webContentsId
    );
    if (pinned) return pinned;
    if (selected) return selected;
    if (matches.length === 1) return matches[0];
    if (matches.length > 1)
      throw Error(
        'Multiple Preview tabs match this URL. Use preview_control switch_tab.'
      );
    const tabId = 'preview-' + sanitizeKey(projectKey);
    const key = this.tabKey(workspaceId, tabId);
    this.emitUiEvent({
      type: 'open_tab',
      crewLive,
      workspaceId,
      projectKey,
      tabId,
      url,
      agentControlled: true,
      activate: false,
    });
    const deadline = Date.now() + 2200;
    do {
      const tab = this.tabs.get(key);
      if (
        tab &&
        tab.projectKey === projectKey &&
        webContents.fromId(tab.webContentsId)?.isDestroyed() === false
      ) {
        return tab;
      }
      if (!this.getMainWindow() && !this.tabs.has(key)) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (Date.now() < deadline);
    return this.ensureHiddenFallbackSession(workspaceId, projectKey);
  }

  private async checkSignIn(session: TabSession, wc: WebContents) {
    if (
      !session.previewStarted ||
      session.isHiddenFallback ||
      session.userTookOver ||
      wc.isDestroyed()
    )
      return;
    const url = wc.getURL();
    if (session.acknowledgedUrl === url) return;
    const password = await wc.debugger
      .sendCommand('Runtime.evaluate', {
        expression: `Array.from(document.querySelectorAll('input[type=password]')).some(el =>
        el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' &&
        !el.disabled && el.autocomplete !== 'new-password')`,
        returnByValue: true,
        timeout: 300,
      })
      .catch(() => null);
    if (
      (!isAuthWallUrl(url) && password?.result?.value !== true) ||
      wc.isDestroyed() ||
      wc.getURL() !== url ||
      !session.previewStarted ||
      session.acknowledgedUrl === url ||
      session.userTookOver ||
      this.tabs.get(this.tabKey(session.workspaceId, session.tabId)) !== session
    )
      return;
    session.awaitingSignIn = true;
    this.setUserTakeOver({
      workspaceId: session.workspaceId,
      tabId: session.tabId,
      active: true,
    });
  }

  private async getStateSnapshot(
    session: TabSession,
    wc: WebContents
  ): Promise<BrowserStateSnapshot> {
    let vpW = session.viewportWidth;
    let vpH = session.viewportHeight;
    try {
      const evalRes = (await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: '({ w: window.innerWidth, h: window.innerHeight })',
        returnByValue: true,
      })) as { result?: { value?: { w?: number; h?: number } } };
      if (evalRes.result?.value?.w) vpW = Math.round(evalRes.result.value.w);
      if (evalRes.result?.value?.h) vpH = Math.round(evalRes.result.value.h);
    } catch {
      // keep cached
    }
    // A mobile page without a viewport meta tag may report a wider layout
    // viewport. Preserve the emulated device size for docking and handback.
    if (!session.surface) {
      session.viewportWidth = vpW;
      session.viewportHeight = vpH;
    }

    const currentUrl = wc.getURL() || 'about:blank';
    if (
      session.isHiddenFallback &&
      isAuthWallUrl(currentUrl) &&
      session.agentActive
    ) {
      session.awaitingSignIn = true;
      this.emitAgentState(session);
    }

    return {
      ...this.identity(session),
      workspace_id: session.workspaceId,
      project_key: session.projectKey,
      engine_status: {
        status: 'ready',
        executable: 'electron-webview',
        source: 'electron-in-process',
      },
      url: currentUrl,
      title: wc.getTitle() || currentUrl,
      viewport_width: vpW,
      viewport_height: vpH,
      mobile: session.mobile,
      can_go_back: wc.canGoBack(),
      can_go_forward: wc.canGoForward(),
      console_error_count: session.consoleLogs.filter(
        (l) => l.level === 'error'
      ).length,
      network_error_count: session.networkErrors.length,
      agent_active: session.agentActive,
      user_took_over: session.userTookOver,
    };
  }

  private ensureNotTakenOver(session: TabSession): void {
    if (session.userTookOver) {
      if (session.qa) throw new Error('Owner took over QA session');
      if (session.awaitingSignIn)
        throw new Error(
          'Sign-in required in Workbench Preview. Ask the owner to sign in and return control. Do not retry until handback.'
        );
      throw new Error(
        'User took over browser control; wait for user to hand control back before acting.'
      );
    }
  }

  private restoreZoom(session: TabSession, wc: WebContents) {
    const saved = session.nativeZoom;
    if (!saved || session.userTookOver || wc.isDestroyed()) return;
    if (
      /^https?:/.test(wc.getURL()) &&
      new URL(wc.getURL()).hostname === saved.host &&
      Math.abs(wc.getZoomFactor() - saved.applied) < 0.001
    )
      wc.setZoomFactor(saved.original);
    session.nativeZoom = undefined;
  }

  private async applyViewportEmulation(
    session: TabSession,
    wc: WebContents,
    opts: {
      zoom_percent?: number | null;
      width?: number | null;
      height?: number | null;
      mobile?: boolean | null;
      reset?: boolean;
    }
  ): Promise<void> {
    const sized =
      typeof opts.width === 'number' &&
      typeof opts.height === 'number' &&
      opts.width >= 100 &&
      opts.height >= 100;
    if (!opts.reset && !sized && typeof opts.mobile !== 'boolean') return;
    await session.surface?.ready();
    if (!session.qa) this.restoreZoom(session, wc);
    const reset = opts.reset || (!sized && !opts.mobile);
    const width = reset ? 1280 : sized ? Math.round(opts.width!) : 390;
    const height = reset ? 800 : sized ? Math.round(opts.height!) : 844;
    const mobile = !reset && (opts.mobile ?? width <= 480);
    const dpr = reset ? 0 : (2 * (opts.zoom_percent ?? 100)) / 100;
    session.layoutZoom =
      !reset && !!opts.zoom_percent && opts.zoom_percent !== 100;
    await wc.debugger.sendCommand('Emulation.setTouchEmulationEnabled', {
      enabled: mobile,
      maxTouchPoints: 5,
    });
    session.mobile = mobile;
    if (reset && !session.surface) {
      await wc.debugger
        .sendCommand('Emulation.clearDeviceMetricsOverride')
        .catch(() => undefined);
      return;
    }
    // Even at the default device scale, keep the logical viewport independent
    // of the backing view before its first move into the main window.
    session.surface?.viewport(width, height, mobile, dpr);
    await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      ...(session.surface
        ? { dontSetVisibleSize: true, scale: session.surface.scale }
        : {}),
      width,
      height,
      mobile,
      deviceScaleFactor: dpr,
    });
    session.viewportWidth = width;
    session.viewportHeight = height;
    if (wc.getURL() !== 'about:blank') session.surface?.prime();
  }

  private async resolveTargetPoint(
    wc: WebContents,
    target: string,
    probe?: string
  ): Promise<{ x: number; y: number }> {
    if (!probe)
      throw Error('Update the preview backend before targeting elements');
    const res = await wc.debugger.sendCommand('Runtime.evaluate', {
      expression:
        probe + '(' + JSON.stringify({ target, condition: 'point' }) + ')',
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails || !res.result?.value)
      throw Error(
        res.exceptionDetails?.exception?.description ??
          'Could not resolve preview target'
      );
    return res.result.value;
  }

  private async handleBackendMessage(
    socket: WebSocket,
    raw: string
  ): Promise<void> {
    let msg: RpcEnvelope;
    try {
      msg = JSON.parse(raw) as RpcEnvelope;
    } catch {
      return;
    }

    const reply = (ok: boolean, response?: unknown, error?: string) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify({
          req_id: msg.req_id,
          ok,
          response,
          error,
        })
      );
    };

    try {
      const result = await this.executeRpc(msg, socket);
      reply(true, result);
    } catch (err) {
      reply(false, undefined, err instanceof Error ? err.message : String(err));
    }
  }

  private async executeRpc(
    msg: RpcEnvelope,
    socket?: WebSocket
  ): Promise<unknown> {
    if (msg.request.qa_id) return this.dispatch(msg);
    // Never let snapshot race a pending open or an explicit tab switch.
    const id = msg.workspace_id;
    const result = (this.pending.get(id) ?? Promise.resolve()).then(() => {
      if (
        socket &&
        (socket !== this.ws || socket.readyState !== WebSocket.OPEN)
      )
        throw Error('Preview transport changed before dispatch');
      return this.dispatch(msg);
    });
    const done = result.then(
      () => {},
      () => {}
    );
    this.pending.set(id, done);
    try {
      return await result;
    } finally {
      if (this.pending.get(id) === done) this.pending.delete(id);
    }
  }

  private async dispatch(msg: RpcEnvelope): Promise<unknown> {
    const { workspace_id: workspaceId, project_key: projectKey, request } = msg;

    let qa: TabSession | undefined;
    if (request.qa_id !== undefined) {
      if (!/^[a-f0-9-]{36}$/.test(request.qa_id))
        throw new Error('Invalid QA id');
      const key = this.tabKey(workspaceId, request.qa_id);
      if (request.action === 'qa_close') {
        this.closeQaTabs(workspaceId, key);
        return { ok: true };
      }
      if (request.action === 'qa_start') {
        if (
          [...this.tabs.values(), ...this.qaTabs.values()].some(
            (t) => t.workspaceId === workspaceId && t.userTookOver
          )
        )
          throw new Error('User took over the preview');
        const tab = await this.ensureHiddenFallbackSession(
          workspaceId,
          projectKey,
          key
        );
        const mode = request.qa_mode ?? 'headless';
        tab.qa = {
          mode,
          name: request.name ?? 'QA',
          ready: false,
          started: Date.now(),
          plan: request.plan ?? [],
          timeline: [],
        };
        return { qa_id: request.qa_id, mode };
      }
      qa = this.qaTabs.get(key);
      if (!qa) throw new Error('QA tab closed or taken over');
      this.ensureNotTakenOver(qa);
      if (
        request.action === 'qa_result' &&
        qa.qa?.ready &&
        qa.qa.mode !== 'headless'
      ) {
        const snapshot = (await this.qaLive(workspaceId)).find(
          (t) => t.id === key
        );
        if (snapshot) {
          const wc = webContents.fromId(qa.webContentsId);
          const image = await wc?.debugger
            .sendCommand('Page.captureScreenshot', {
              format: 'jpeg',
              quality: 55,
              captureBeyondViewport: false,
            })
            .catch(() => null);
          if (this.qaTabs.get(key) !== qa) return { ok: false };
          this.lastQa.delete(workspaceId);
          if (this.lastQa.size >= 4)
            this.lastQa.delete(this.lastQa.keys().next().value!);
          this.lastQa.set(workspaceId, {
            ...snapshot,
            result: request.result ?? 'BLOCKED',
            finalFrame: image?.data?.length < 1500000 ? image.data : undefined,
          });
        }
        return { ok: true };
      }
      if (request.action === 'qa_gate' && qa.qa) {
        const state = qa.qa;
        state.step = request.step;
        if (request.timeline) state.timeline = request.timeline;
        if (state.pending) {
          state.phase = state.pending === 'take' ? 'owner' : 'paused';
          state.pending = undefined;
          this.clearDialog(qa);
          if (state.phase === 'owner') {
            state.assisted = true;
            qa.surface?.control(true);
            if (!qa.surface?.mounted) qa.hiddenWindow?.show();
          }
          this.emitUiEvent({ type: 'qa_changed', workspaceId });
        }
        const paused = state.phase === 'paused' || state.phase === 'owner';
        if (!paused && request.done) state.phase = 'finishing';
        return {
          paused,
          owner: state.phase === 'owner',
          assisted: !!state.assisted,
        };
      }
      if (qa.qa?.phase === 'owner' || qa.qa?.phase === 'paused')
        throw Error('QA paused');
    }

    if (request.action === 'finish_preview') {
      this.crew.stop(workspaceId);
      this.closeQaTabs(workspaceId);
      for (const session of this.tabs.values()) {
        if (session.workspaceId !== workspaceId) continue;
        const keep =
          request.continuing &&
          session.previewStarted &&
          this.bindings.get(workspaceId)?.wc === session.webContentsId;
        if (!keep) session.previewStarted = undefined;
        this.markAgentBusy(session, false);
        if (keep) {
          // Preserve the document while Captain reviews. Never retain mocks, QA or control.
          session.continuation = setTimeout(() => {
            session.previewStarted = undefined;
            this.emitAgentState(session);
          }, 180000);
          session.continuation.unref();
        }
        const wc = webContents.fromId(session.webContentsId);
        this.clearDialog(session);
        if (wc) {
          this.restoreZoom(session, wc);
          await session.network.reset(wc);
        }
      }
      return { ok: true };
    }
    if (!qa && request.action !== 'state') {
      for (const tab of this.tabs.values()) {
        if (tab.workspaceId === workspaceId && tab.userTookOver)
          this.ensureNotTakenOver(tab);
      }
      if (this.bindings.get(workspaceId)?.owner)
        throw Error('Owner took over Preview');
    }
    if (request.action === 'tabs') {
      const op = request.operation!;
      const tabs = this.visibleTabs(workspaceId, projectKey);
      if (op.kind === 'tabs')
        return tabs.map((tab) => ({
          ...this.identity(tab),
          url: this.tabLocation(tab),
          title: webContents.fromId(tab.webContentsId)?.getTitle(),
          selected:
            this.findSessionForWorkspace(workspaceId, projectKey) === tab,
        }));
      if (!tabs.length)
        throw Error(
          'No Workbench tabs. Use preview_open with the intended URL.'
        );
      if (op.kind === 'new_tab') {
        if (tabs.length >= 16) throw Error('Too many tabs');
        const tabId = 'agent-' + randomUUID();
        this.emitUiEvent({
          type: 'manage_tab',
          action: 'open',
          workspaceId,
          tabId,
          url: op.url,
        });
        for (let i = 0; i < 80; i++) {
          const created = this.tabs.get(this.tabKey(workspaceId, tabId));
          if (this.live(created, projectKey)) {
            this.crew.track(created, msg.execution_id);
            this.crew.record(created, 'open');
            return this.identity(this.bind(created));
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw Error('Tab did not mount. List tabs before retrying.');
      }
      const tab = tabs.find((t) => t.tabId === op.tab_id);
      if (!tab) throw Error('Unknown tab in this workspace');
      if (
        op.kind === 'close_tab' &&
        (!tab.tabId.startsWith('agent-') || tabs.length === 1)
      )
        throw Error('Can only close an extra tab opened by preview_control');
      if (op.kind === 'switch_tab') {
        this.bind(tab);
        this.crew.track(tab, msg.execution_id);
        this.crew.record(tab, 'switch_tab');
      }
      this.emitUiEvent({
        type: 'manage_tab',
        action: op.kind === 'close_tab' ? 'close' : 'switch',
        workspaceId,
        tabId: tab.tabId,
      });
      return { tab_id: tab.tabId };
    }

    if (request.action === 'state') {
      const existing = this.findSessionForWorkspace(workspaceId, projectKey);
      if (!existing) {
        return {
          workspace_id: workspaceId,
          project_key: projectKey,
          engine_status: {
            status: 'ready',
            executable: 'electron-webview',
            source: 'electron-in-process',
          },
          connection: this.bindings.has(workspaceId) ? 'detached' : 'unbound',
          tab_id: this.bindings.get(workspaceId)?.tabId ?? null,
          web_contents_id: null,
          url: '',
          title: '',
          viewport_width: 1280,
          viewport_height: 800,
          mobile: false,
          can_go_back: false,
          can_go_forward: false,
          console_error_count: 0,
          network_error_count: 0,
          agent_active: false,
          user_took_over: this.bindings.get(workspaceId)?.owner ?? false,
        };
      }
      const wc = webContents.fromId(existing.webContentsId);
      if (!wc || wc.isDestroyed()) throw new Error('WebContents destroyed');
      return this.getStateSnapshot(existing, wc);
    }

    if (request.action === 'open') {
      const targetUrl = request.url || 'about:blank';
      const session =
        qa ?? (await this.openPreviewTab(workspaceId, projectKey, targetUrl, !!msg.execution_id));
      session.acknowledgedUrl = undefined;
      const wc = webContents.fromId(session.webContentsId);
      if (!wc || wc.isDestroyed()) throw new Error('WebContents destroyed');
      await this.attachDebugger(session, wc);
      this.ensureNotTakenOver(session);
      if (!qa) this.crew.track(session, msg.execution_id);
      this.markAgentBusy(session, true);

      this.restoreZoom(session, wc);
      await session.network.reset(wc);
      await this.applyViewportEmulation(session, wc, request);
      await session.surface?.ready();

      this.ensureNotTakenOver(session);
      const currentUrl = wc.getURL();
      if (currentUrl !== new URL(targetUrl).href) {
        if (
          !session.isHiddenFallback &&
          session.tabId !== 'preview-' + sanitizeKey(projectKey)
        )
          throw Error(
            'Workbench tab navigated during open. Verify the URL before retrying.'
          );
        await wc.loadURL(targetUrl);
      }

      if (targetUrl !== 'about:blank') {
        session.surface?.prime();
        this.notifyQaReady(session);
      }
      if (!qa) {
        this.bind(session);
        this.bindings.get(workspaceId)!.opened = new URL(targetUrl).href;
        this.crew.track(session, msg.execution_id);
        this.crew.record(session, 'open');
        await this.checkSignIn(session, wc);
      }
      if (session.isHiddenFallback && isAuthWallUrl(wc.getURL() || targetUrl)) {
        session.awaitingSignIn = true;
        this.emitAgentState(session);
      }
      return this.getStateSnapshot(session, wc);
    }

    const pin = this.bindings.get(workspaceId);
    if (
      !qa &&
      pin?.project === projectKey &&
      pin.detached &&
      pin.detached.until > Date.now() &&
      !pin.owner &&
      !pin.signingIn &&
      !this.tabs.has(pin.key)
    ) {
      if (request.action === 'console') {
        const entries = pin.detached.consoleLogs;
        if (request.clear) pin.detached.consoleLogs = [];
        return { entries };
      }
      if (request.action === 'network') {
        const errors = pin.detached.networkErrors;
        if (request.clear) pin.detached.networkErrors = [];
        return { errors };
      }
    }
    const session =
      qa ?? (await this.requireTarget(workspaceId, projectKey, request.action));
    const wc = webContents.fromId(session.webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error('Active Electron webview session not found');
    }
    await this.attachDebugger(session, wc);

    if (!qa) {
      this.ensureNotTakenOver(session);
      this.crew.track(session, msg.execution_id);
      if (!['click','hover','type','scroll'].includes(request.action))
        this.crew.record(session, request.action);
      this.markAgentBusy(session, true);
      await this.checkSignIn(session, wc);
      this.ensureNotTakenOver(session);
    }
    const input = async (method: string, params: Record<string, unknown>) => {
      await session.surface?.ready();
      this.ensureNotTakenOver(session);
      return wc.debugger.sendCommand(
        method,
        scaleQaInput(method, params, session.surface?.scale ?? 1)
      );
    };
    switch (request.action) {
      case 'diagnostic': {
        this.ensureNotTakenOver(session);
        const op = request.operation!;
        if (op.kind === 'trace') {
          // A parked browser view may never deliver a CDP frame after reattachment.
          // Capture only its page, without bringing the parking window forward.
          const frame =
            session.surface && !session.surface.mounted
              ? wc
                  .capturePage(undefined, { stayHidden: true, stayAwake: true })
                  .then((image) => {
                    if (image.isEmpty())
                      throw Error('QA trace frame unavailable');
                    return { data: image.toJPEG(42).toString('base64') };
                  })
              : wc.debugger.sendCommand('Page.captureScreenshot', {
                  format: 'jpeg',
                  quality: 42,
                  captureBeyondViewport: false,
                });
          let timer: NodeJS.Timeout | undefined;
          try {
            const result = await Promise.race([
              frame,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(Error('Preview trace timed out')),
                  2500
                );
              }),
            ]);
            this.ensureNotTakenOver(session);
            return result;
          } finally {
            clearTimeout(timer);
          }
        }
        if (op.kind === 'metrics') {
          await wc.debugger.sendCommand('Performance.enable');
          return wc.debugger.sendCommand('Performance.getMetrics');
        }
        if (op.kind === 'accessibility')
          return wc.debugger.sendCommand('Accessibility.getFullAXTree', {
            depth: 8,
          });
        if (op.kind === 'dialog') {
          // Electron rejects window.prompt before issuing a CDP dialog event.
          const reply = JSON.stringify({
            accept: !!op.accept,
            prompt: op.prompt ?? '',
          });
          await wc.executeJavaScript(`(()=>{
            window.__hiveRestoreDialog?.();
            const reply=${reply}, original={}, handlers={};
            const expires=Date.now()+10000;
            const restore=()=>{
              clearTimeout(timer);
              for(const k of Object.keys(original))if(window[k]===handlers[k])window[k]=original[k];
              if(window.__hiveRestoreDialog===restore) delete window.__hiveRestoreDialog;
            };
            const timer=setTimeout(restore,10000);
            window.__hiveRestoreDialog=restore;
            for(const k of ['alert','confirm','prompt']){
              original[k]=window[k];
              window[k]=handlers[k]=(...args)=>{
                restore();
                if(Date.now()>=expires)return original[k].apply(window,args);
                return k==='alert'?undefined:k==='confirm'?reply.accept:reply.accept?reply.prompt:null;
              };
            }
          })()`);
          session.dialog = true;
          return { armed_ms: 10000, simulated: true };
        }
        throw Error('Unsupported diagnostic');
      }
      case 'zoom_status':
      case 'zoom': {
        this.ensureNotTakenOver(session);
        if (!/^https?:/.test(wc.getURL())) throw Error('Open a web page first');
        if (request.action === 'zoom_status')
          return {
            ...(await zoomStatus(wc)),
            layout_emulated: !!session.layoutZoom,
          };
        if (session.mobile || session.layoutZoom)
          throw Error(
            'Reset emulation with preview_resize(reset=true) or use desktop dimensions without zoom_percent'
          );
        this.markAgentBusy(session, true);
        const host = new URL(wc.getURL()).hostname;
        const original =
          session.nativeZoom?.host === host
            ? session.nativeZoom.original
            : wc.getZoomFactor();
        if (typeof request.percent !== 'number')
          throw Error('Missing native zoom percent');
        await session.surface?.ready();
        const measured = await setNativeZoom(wc, request.percent, () =>
          this.ensureNotTakenOver(session)
        );
        if (!session.qa)
          session.nativeZoom = { host, original, applied: wc.getZoomFactor() };
        session.surface?.prime();
        if (session.qa?.ready && session.qa.mode !== 'headless')
          this.emitUiEvent({ type: 'qa_changed', workspaceId });
        if (!session.surface) {
          session.viewportWidth = measured.after.css_width;
          session.viewportHeight = measured.after.css_height;
        }
        return measured;
      }
      case 'resize': {
        this.ensureNotTakenOver(session);
        this.markAgentBusy(session, true);
        await this.applyViewportEmulation(session, wc, request);
        return this.getStateSnapshot(session, wc);
      }
      case 'snapshot': {
        this.markAgentBusy(session, true);
        // Extract interactive viewport elements directly via DOM + AX roles
        const evalRes = (await wc.debugger.sendCommand('Runtime.evaluate', {
          expression: `(() => {
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 800;
            const selector = 'a, button, input, select, textarea, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [tabindex]';
            const nodes = Array.from(document.querySelectorAll(selector));
            window.__hivePreviewRefs = new Map();
            const out = [];
            let idx = 1;
            for (const el of nodes) {
              const style = window.getComputedStyle(el);
              if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
              const r = el.getBoundingClientRect();
              if (r.width < 2 || r.height < 2) continue;
              if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
              const refId = '@e' + (${++this.snapshotSequence} * 100000 + idx++);
              window.__hivePreviewRefs.set(refId.slice(1),el);
              const tag = el.tagName.toLowerCase();
              const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? (el.type || 'textbox') : tag);
              const aria = el.getAttribute('aria-label') || el.getAttribute('title') || '';
              const label = (aria || el.innerText || (el.type==='password'?'':el.value) || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 100);
              const placeholder = el.getAttribute('placeholder') || null;
              const val = 'value' in el && el.type !== 'password' && el.value ? String(el.value).slice(0, 80) : null;
              out.push({
                ref_id: refId,
                tag,
                role,
                label: label || tag,
                placeholder,
                value: val,
                x: Math.round(r.left + r.width / 2),
                y: Math.round(r.top + r.height / 2),
                width: Math.round(r.width),
                height: Math.round(r.height),
              });
              if (out.length >= 160) break;
            }
            return {
              url: location.href,
              title: document.title || location.href,
              viewport_width: vw,
              viewport_height: vh,
              elements: out,
            };
          })()`,
          returnByValue: true,
        })) as { result?: { value?: SnapshotResult } };

        const snap = evalRes.result?.value ?? {
          url: wc.getURL(),
          title: wc.getTitle(),
          viewport_width: session.viewportWidth,
          viewport_height: session.viewportHeight,
          elements: [],
        };
        return {
          ...snap,
          ...this.identity(session),
          workspace_id: workspaceId,
          project_key: projectKey,
        };
      }

      case 'click': {
        this.ensureNotTakenOver(session);
        this.markAgentBusy(session, true);
        const pt = await this.resolveTargetPoint(
          wc,
          request.target ?? '',
          request.probe
        );
        this.ensureNotTakenOver(session);
        this.pointer(session, pt, 'Click');
        await input('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: pt.x,
          y: pt.y,
        });
        await input('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: pt.x,
          y: pt.y,
          button: 'left',
          clickCount: 1,
        });
        await input('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: pt.x,
          y: pt.y,
          button: 'left',
          clickCount: 1,
        });
        return { x: pt.x, y: pt.y };
      }

      case 'hover': {
        this.ensureNotTakenOver(session);
        this.markAgentBusy(session, true);
        const pt = await this.resolveTargetPoint(
          wc,
          request.target ?? '',
          request.probe
        );
        this.ensureNotTakenOver(session);
        this.pointer(session, pt, 'Hover');
        await input('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: pt.x,
          y: pt.y,
        });
        return { x: pt.x, y: pt.y };
      }

      case 'type': {
        this.ensureNotTakenOver(session);
        this.markAgentBusy(session, true);
        const pt = await this.resolveTargetPoint(
          wc,
          request.target ?? '',
          request.probe
        );
        this.ensureNotTakenOver(session);
        this.pointer(session, pt, 'Type');
        await input('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: pt.x,
          y: pt.y,
          button: 'left',
          clickCount: 1,
        });
        await input('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: pt.x,
          y: pt.y,
          button: 'left',
          clickCount: 1,
        });
        this.ensureNotTakenOver(session);
        await wc.debugger.sendCommand('Input.insertText', {
          text: request.text ?? '',
        });
        if (request.submit) {
          this.ensureNotTakenOver(session);
          await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
          });
          await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
          });
        }
        return { ok: true };
      }

      case 'input': {
        this.ensureNotTakenOver(session);
        this.markAgentBusy(session, true);
        if (!request.steps?.length) throw Error('Missing input plan');
        for (const step of request.steps) {
          if (
            ![
              'Input.dispatchKeyEvent',
              'Input.dispatchMouseEvent',
              'Input.dispatchTouchEvent',
            ].includes(step.method)
          )
            throw Error('Unknown input method');
          if (step.method === 'Input.dispatchTouchEvent' && !session.mobile)
            throw Error('Enable mobile emulation before touch gestures');
          if (step.delay_ms)
            await new Promise((resolve) => setTimeout(resolve, step.delay_ms));
          this.ensureNotTakenOver(session);
          const params = step.params;
          if (step.method === 'Input.dispatchMouseEvent') {
            const label =
              params.type === 'mouseMoved'
                ? params.buttons
                  ? 'Drag'
                  : 'Move'
                : 'Click';
            this.pointer(
              session,
              { x: Number(params.x), y: Number(params.y) },
              label
            );
          } else if (
            step.method === 'Input.dispatchTouchEvent' &&
            Array.isArray(params.touchPoints) &&
            params.touchPoints.length
          ) {
            this.pointer(
              session,
              params.touchPoints[0],
              params.touchPoints.length > 1
                ? 'Pinch'
                : params.type === 'touchMove'
                  ? 'Swipe'
                  : 'Touch'
            );
          }
          await input(step.method, step.params);
        }
        return { ok: true };
      }
      case 'requests':
        this.ensureNotTakenOver(session);
        return session.network.requests(wc, request);
      case 'mock_routes': {
        this.ensureNotTakenOver(session);
        const result = await session.network.mock(wc, request);
        session.surface?.prime();
        this.notifyQaReady(session);
        return result;
      }
      case 'reset_routes':
        return session.network.reset(wc);
      case 'network_mode':
        this.ensureNotTakenOver(session);
        return session.network.mode(wc, request.mode);

      case 'scroll': {
        this.ensureNotTakenOver(session);
        this.markAgentBusy(session, true);
        const pt = request.target
          ? await this.resolveTargetPoint(wc, request.target, request.probe)
          : await zoomStatus(wc).then(({ css_width, css_height }) => ({
              x: Math.round(css_width / 2),
              y: Math.round(css_height / 2),
            }));
        this.ensureNotTakenOver(session);
        this.pointer(session, pt, 'Scroll');
        await input('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: pt.x,
          y: pt.y,
          deltaX: request.delta_x ?? 0,
          deltaY: request.delta_y ?? 0,
        });
        return { ok: true };
      }

      case 'console': {
        const entries = [...session.consoleLogs];
        if (request.clear) {
          session.feedback?.clear('console');
          session.consoleLogs = [];
          this.emitAgentState(session);
        }
        return { entries };
      }

      case 'network': {
        const errors = [...session.networkErrors];
        if (request.clear) {
          session.feedback?.clear('network');
          session.networkErrors = [];
          this.emitAgentState(session);
        }
        return { errors };
      }

      case 'eval': {
        this.ensureNotTakenOver(session);
        this.markAgentBusy(session, true);
        const res = (await wc.debugger.sendCommand('Runtime.evaluate', {
          expression: request.expression ?? 'undefined',
          returnByValue: true,
          awaitPromise: true,
        })) as {
          result?: { value?: unknown; description?: string };
          exceptionDetails?: {
            text?: string;
            exception?: { description?: string };
          };
        };
        if (res.exceptionDetails) {
          throw new Error(
            res.exceptionDetails.exception?.description ??
              res.exceptionDetails.text ??
              'Eval exception'
          );
        }
        return {
          value: res.result?.value ?? res.result?.description ?? null,
        };
      }

      case 'screenshot': {
        await session.surface?.ready();
        const png_base64 = await this.captureScreenshotPngBase64(
          session.webContentsId,
          Boolean(request.full_page)
        );
        if (!png_base64) {
          throw new Error('Failed to capture screenshot from webview');
        }
        return { png_base64 };
      }

      default:
        throw new Error(`Unsupported RPC action: ${request.action}`);
    }
  }
}
