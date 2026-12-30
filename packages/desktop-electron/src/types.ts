export interface RegisterWebviewPayload {
  workspaceId: string;
  tabId: string;
  projectKey: string;
  active?: boolean;
  webContentsId: number;
}

export interface UnregisterWebviewPayload {
  workspaceId: string;
  tabId: string;
  webContentsId?: number;
}

export interface SetTakeOverPayload {
  workspaceId: string;
  tabId?: string;
  active: boolean;
}

export interface QaLive {
  result?: string;
  finalFrame?: string;
  id: string;
  workspaceId: string;
  name: string;
  phase: QaFrame['phase'];
  step: number;
  width: number;
  height: number;
  plan: string[];
  timeline: { elapsed_ms: number; ok: boolean }[];
  logs: string[];
  network: string[];
  dom: string[];
  zoomPercent?: number;
  started: number;
}
export interface QaDock {
  id: string;
  workspaceId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface QaFrame {
  phase: 'running' | 'paused' | 'pending' | 'owner' | 'finishing';
  step?: number;
  id: string;
  name: string;
  width: number;
  height: number;
  jpeg: string;
  cursor?: { x: number; y: number; label: string };
  count: number;
}

export type ElectronBrowserUiEvent =
  | {
      type: 'manage_tab';
      action: 'switch' | 'open' | 'close';
      tabId: string;
      workspaceId: string;
      url?: string;
    }
  | { type: 'qa_changed'; workspaceId: string }
  | { type: 'crew_preview'; workspaceId: string }
  | { type: 'crew_expand'; workspaceId: string; key: string }
  | {
      type: 'open_tab';
      crewLive?: boolean;
      workspaceId: string;
      url: string;
      tabId?: string;
      projectKey?: string;
      agentControlled?: boolean;
      activate?: boolean;
    }
  | {
      type: 'agent_cursor';
      workspaceId: string;
      tabId?: string;
      x: number;
      y: number;
      label: string;
    }
  | {
      type: 'agent_state';
      workspaceId: string;
      tabId?: string;
      previewStarted?: number;
      agentActive: boolean;
      userTookOver: boolean;
      awaitingSignIn?: boolean;
      consoleErrorCount?: number;
      networkErrorCount?: number;
    }
  | {
      type: 'screenshot_saved';
      workspaceId: string;
      name: string;
      path: string;
    }
  | {
      type: 'close_active_tab';
      workspaceId: string;
    };

export interface NotificationTarget {
  id: string;
  kind: string;
  workspace: string | null;
  session: string | null;
  project: string | null;
  issue: string | null;
}

export interface CrewReport {
  workspace: string;
  execution: string;
  url: string;
  at: number;
  issues: BrowserIssue[];
}
export interface CrewActivity {
  at: number;
  action: string;
  point?: { x: number; y: number };
}
export type CrewBounds = Omit<QaDock, 'id' | 'workspaceId'> & {
  pip: boolean;
  cursor: boolean;
};
export interface CrewLive {
  native?: boolean;
  activity: CrewActivity[];
  key: string;
  url: string;
  last: number;
  closed: boolean;
  issues: BrowserIssue[];
  jpeg?: string;
  streaming?: boolean;
}
export interface DesktopBridge {
  crewBrowser?: (
    workspace: string,
    execution: string,
    key?: string,
    bounds?: CrewBounds | null,
    stream?: boolean
  ) => Promise<CrewLive | null>;
  crewReports?: (workspace: string) => Promise<CrewReport[]>;
  onClassicRoute?: (cb: (url: string) => void) => () => void;
  computerPip?: import('../../ui/src/lib/computerUse').ComputerPipBridge;
  computerUse?: import('../../ui/src/lib/computerUse').ComputerUse;
  desktopExtensions?: import('../../ui/src/lib/desktopExtensions').DesktopExtensions;
  openPlanMockup?: (
    preview: import('../../ui/src/lib/planMockup').PlanMockupWindow
  ) => Promise<void>;
  openHiveWorld?: (route: string) => Promise<void>;
  isElectron: true;
  platform: string;
  readClipboardText: () => Promise<string>;
  isWindowFullscreen: () => Promise<boolean>;
  onFullscreenChanged: (cb: (fs: boolean) => void) => () => void;
  notificationHandled: (id: string) => void;
  onNotificationClicked: (
    cb: (payload: NotificationTarget) => void
  ) => () => void;
  onUpdateReady: (cb: (payload: { newVersion: string }) => void) => () => void;
  restartAndInstallUpdate: () => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  inspectPoint?: (
    workspaceId: string,
    tabId: string,
    x: number,
    y: number,
    full: boolean
  ) => Promise<PointTarget | null>;
  browserIssues?: (
    workspaceId: string,
    tabId: string
  ) => Promise<BrowserIssue[]>;
  clearBrowserIssues?: (
    workspaceId: string,
    tabId: string,
    kind?: BrowserIssue['kind']
  ) => Promise<void>;
  qaLive?: (workspaceId: string, domId?: string) => Promise<QaLive[]>;
  qaViewport?: (
    id: string,
    width: number,
    height: number,
    mobile: boolean
  ) => Promise<boolean>;
  dockQa?: (bounds: QaDock | { id: string }) => Promise<boolean>;
  qaFrame: (
    workspaceId: string | null,
    index: number
  ) => Promise<QaFrame | null>;
  takeOverQa: (
    id: string,
    action?: 'take' | 'pause' | 'resume'
  ) => Promise<boolean>;
  registerWebview: (payload: RegisterWebviewPayload) => Promise<void>;
  unregisterWebview: (payload: UnregisterWebviewPayload) => Promise<void>;
  openWebviewDevTools: (webContentsId: number) => Promise<void>;
  captureWebviewScreenshot: (
    webContentsId: number,
    fullPage?: boolean
  ) => Promise<string | null>;
  setBrowserTakeOver: (payload: SetTakeOverPayload) => Promise<void>;
  onBrowserCommand: (cb: (event: ElectronBrowserUiEvent) => void) => () => void;
}

export interface BrowserIssue {
  kind: 'network' | 'console';
  id: string;
  title: string;
  detail: string;
  response?: string;
  count: number;
}
export interface PointTarget {
  dom?: {
    parent?: string;
    role?: string;
    type?: string;
    disabled: boolean;
    children: string[];
  };
  tag: string;
  x: number;
  y: number;
  w: number;
  h: number;
  width: number;
  height: number;
  selector?: string;
  url: string;
  source?: string;
  component?: string;
  styles?: Record<string, string>;
  viewport?: string;
  png?: string;
}
