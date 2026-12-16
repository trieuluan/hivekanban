import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  CursorClickIcon,
  GlobeIcon,
  HandIcon,
  LockKeyIcon,
  PlayIcon,
  StopIcon,
} from '@phosphor-icons/react';
import { cn } from '../lib/cn';
import { getDesktopBridge } from '../lib/platform';
import type { ElectronWebviewElement } from '../types/electron-webview';

export interface BrowserTabDescriptor {
  id: string;
  initialUrl: string;
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  agentControlled?: boolean;
  projectKey?: string;
  navTarget?: { url: string; seq: number };
}

export interface BrowserAgentCursor {
  x: number;
  y: number;
  label: string;
  timestamp: number;
  tabId?: string;
}

export interface BrowserDesktopViewport {
  width: number;
  height: number;
  scale: number;
}

export interface ElectronBrowserViewHandle {
  navigate: (url: string) => void;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  openDevTools: () => void;
  captureScreenshotBase64: (fullPage?: boolean) => Promise<string | null>;
}

interface ElectronBrowserViewProps {
  workspaceId: string;
  projectKey: string;
  tabs: BrowserTabDescriptor[];
  activeTabId: string;
  onTabUpdate: (tabId: string, patch: Partial<BrowserTabDescriptor>) => void;
  fallbackIframeRef?: RefObject<HTMLIFrameElement>;
  fallbackIframeUrl?: string;
  fallbackSandbox?: string;
  onFallbackIframeLoad?: () => void;
  agentCursor?: BrowserAgentCursor | null;
  agentActive?: boolean;
  userTookOver?: boolean;
  awaitingSignIn?: boolean;
  onToggleTakeOver?: (active: boolean) => void;
  onQuickOpenUrl?: (url: string) => void;
  autoDetectedUrl?: string | null;
  desktopViewport?: BrowserDesktopViewport | null;
  className?: string;
}

const ARTIFACT_SAFE_SCROLL_SCRIPT = `(() => {
  const apply = () => {
    const nodes = [document.documentElement, document.body, ...document.querySelectorAll('body div, body main, body section')];
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      const cs = window.getComputedStyle(el);
      const disp = cs.display;
      if (disp !== 'flex' && disp !== 'inline-flex' && disp !== 'grid' && disp !== 'inline-grid') continue;
      const isCol = disp.includes('flex') && cs.flexDirection.startsWith('column');
      if (isCol && cs.alignItems === 'center') {
        el.style.alignItems = 'safe center';
      } else if (!isCol && cs.justifyContent === 'center' && el.scrollWidth > document.documentElement.clientWidth) {
        el.style.justifyContent = 'safe center';
      }
    }
  };
  apply();
  if (!window.__hivekanbanSafeScrollInstalled && document.body) {
    window.__hivekanbanSafeScrollInstalled = true;
    new MutationObserver(apply).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    window.addEventListener('resize', apply);
  }
})();`;

function normalizeNavUrl(raw: string, workspaceId?: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'about:blank';
  if (/^artifact:\/\//i.test(trimmed) && workspaceId) {
    const rel = trimmed.replace(/^artifact:\/\//i, '').replace(/^\/+/, '');
    if (rel) {
      const origin =
        typeof window !== 'undefined' && window.location?.origin
          ? window.location.origin
          : 'http://127.0.0.1:3002';
      return `${origin}/api/artifact-preview/${workspaceId}/${rel}`;
    }
  }
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[^\s]+\.[^\s]+$/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export const ElectronBrowserView = forwardRef<
  ElectronBrowserViewHandle,
  ElectronBrowserViewProps
>(function ElectronBrowserView(
  {
    workspaceId,
    projectKey,
    tabs,
    activeTabId,
    onTabUpdate,
    fallbackIframeRef,
    fallbackIframeUrl,
    fallbackSandbox,
    onFallbackIframeLoad,
    agentCursor,
    agentActive = false,
    userTookOver = false,
    awaitingSignIn = false,
    onToggleTakeOver,
    onQuickOpenUrl,
    autoDetectedUrl,
    desktopViewport = null,
    className,
  },
  ref
) {
  const desktopBridge = getDesktopBridge();
  const webviewRefs = useRef<Map<string, ElectronWebviewElement>>(new Map());
  const registeredIdsRef = useRef<Map<string, number>>(new Map());
  const [cursorVisible, setCursorVisible] = useState(false);

  const onTabUpdateRef = useRef(onTabUpdate);
  onTabUpdateRef.current = onTabUpdate;

  useEffect(() => {
    if (!agentCursor) {
      setCursorVisible(false);
      return;
    }
    setCursorVisible(true);
    const t = window.setTimeout(() => setCursorVisible(false), 2600);
    return () => window.clearTimeout(t);
  }, [agentCursor]);

  useImperativeHandle(
    ref,
    () => ({
      navigate: (rawUrl: string) => {
        const targetUrl = normalizeNavUrl(rawUrl, workspaceId);
        const wv = webviewRefs.current.get(activeTabId);
        if (wv) {
          void wv.loadURL(targetUrl).catch(() => {
            wv.src = targetUrl;
          });
          onTabUpdateRef.current(activeTabId, {
            url: targetUrl,
            isLoading: true,
          });
        } else {
          onQuickOpenUrl?.(targetUrl);
        }
      },
      goBack: () => {
        const wv = webviewRefs.current.get(activeTabId);
        if (wv?.canGoBack()) wv.goBack();
      },
      goForward: () => {
        const wv = webviewRefs.current.get(activeTabId);
        if (wv?.canGoForward()) wv.goForward();
      },
      reload: () => {
        const wv = webviewRefs.current.get(activeTabId);
        if (wv) wv.reload();
      },
      openDevTools: () => {
        const wcId = registeredIdsRef.current.get(activeTabId);
        if (desktopBridge && wcId != null) {
          void desktopBridge.openWebviewDevTools(wcId);
        }
      },
      captureScreenshotBase64: async (fullPage = false) => {
        const wcId = registeredIdsRef.current.get(activeTabId);
        if (!desktopBridge || wcId == null) return null;
        return desktopBridge.captureWebviewScreenshot(wcId, fullPage);
      },
    }),
    [activeTabId, desktopBridge, onQuickOpenUrl, workspaceId]
  );

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  const isBlankActive =
    !activeTab || !activeTab.url || activeTab.url === 'about:blank';

  const showCursorForActiveTab =
    cursorVisible &&
    agentCursor &&
    (!agentCursor.tabId || agentCursor.tabId === activeTabId);

  const showFloatingPill =
    Boolean(onToggleTakeOver) &&
    (agentActive || userTookOver || awaitingSignIn);
  const cursorScale = desktopViewport?.scale ?? 1;

  return (
    <div
      className={cn(
        'relative w-full h-full overflow-hidden bg-primary',
        className
      )}
    >
      <div
        data-testid="browser-surface-scaler"
        className={cn(
          desktopViewport
            ? 'absolute top-0 left-0 origin-top-left'
            : 'w-full h-full'
        )}
        style={
          desktopViewport
            ? {
                width: `${desktopViewport.width}px`,
                height: `${desktopViewport.height}px`,
                transform: `scale(${desktopViewport.scale})`,
              }
            : undefined
        }
      >
        {desktopBridge ? (
          tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const key = tab.projectKey || projectKey || 'default';
            const partition = `persist:project-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
            return (
              <WebviewTabSurface
                key={partition + ':' + tab.id}
                workspaceId={workspaceId}
                projectKey={key}
                partition={partition}
                tab={tab}
                isActive={isActive}
                onMountElement={(el) => {
                  if (el) webviewRefs.current.set(tab.id, el);
                  else webviewRefs.current.delete(tab.id);
                }}
                onRegisteredWebContents={(wcId) => {
                  if (wcId != null) registeredIdsRef.current.set(tab.id, wcId);
                  else registeredIdsRef.current.delete(tab.id);
                }}
                onTabUpdate={onTabUpdate}
              />
            );
          })
        ) : fallbackIframeUrl ? (
          <iframe
            ref={fallbackIframeRef}
            src={fallbackIframeUrl}
            title="Workspace Browser Preview"
            className="w-full h-full border-0"
            sandbox={fallbackSandbox}
            onLoad={onFallbackIframeLoad}
          />
        ) : null}
      </div>

      {/* Start Screen when active Browser tab is blank */}
      {isBlankActive && !fallbackIframeUrl && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-6 bg-primary text-center z-10">
          <div className="w-11 h-11 rounded-full bg-brand/15 text-brand flex items-center justify-center mb-3">
            <GlobeIcon className="size-6" />
          </div>
          <h3 className="text-sm font-semibold text-high">
            Chromium Browser (120fps)
          </h3>
          <p className="text-xs text-low max-w-sm mt-1">
            Mở bất kỳ website nào hoặc dev server cục bộ. Agent dùng chung đúng
            phiên Chromium này qua CDP để kiểm thử trực tiếp.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
            {autoDetectedUrl && onQuickOpenUrl && (
              <button
                type="button"
                onClick={() => onQuickOpenUrl(autoDetectedUrl)}
                className="px-3 py-1.5 rounded-sm bg-brand text-white text-xs font-medium hover:opacity-90 transition-opacity"
              >
                Mở {autoDetectedUrl}
              </button>
            )}
            {onQuickOpenUrl && (
              <button
                type="button"
                onClick={() => onQuickOpenUrl('https://www.google.com')}
                className="px-3 py-1.5 rounded-sm border border-border bg-secondary text-normal text-xs hover:text-high transition-colors"
              >
                Google
              </button>
            )}
          </div>
        </div>
      )}

      {/* Animated Live Agent Cursor Overlay */}
      {showCursorForActiveTab && agentCursor && (
        <div
          className="pointer-events-none absolute z-20 transition-all duration-300 ease-out"
          style={{
            left: `${Math.max(12, Math.round(agentCursor.x * cursorScale))}px`,
            top: `${Math.max(12, Math.round(agentCursor.y * cursorScale))}px`,
          }}
        >
          <div className="flex items-start gap-1">
            <CursorClickIcon
              className="size-4 text-brand drop-shadow"
              weight="fill"
            />
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-brand px-2.5 py-0.5 text-[11px] font-medium text-white shadow-lg whitespace-nowrap">
              <span className="size-1.5 rounded-full bg-white animate-ping" />
              <span>{agentCursor.label}</span>
            </div>
          </div>
        </div>
      )}

      {/* Antigravity-style Bottom Floating Control Pill (Hidden when browsing manually) */}
      {showFloatingPill && onToggleTakeOver && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 max-w-[92%]">
          <div className="inline-flex items-center gap-2.5 rounded-full border border-border bg-primary/95 backdrop-blur-md px-3 py-1.5 shadow-xl text-xs">
            {awaitingSignIn ? (
              <>
                <LockKeyIcon
                  className="size-3.5 text-amber-400 shrink-0"
                  weight="fill"
                />
                <span className="text-high font-medium truncate">
                  Cần đăng nhập · Crew đã tạm dừng
                </span>
                <button
                  type="button"
                  onClick={() => onToggleTakeOver(false)}
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1 text-[11px] font-medium shrink-0 transition-colors"
                >
                  <PlayIcon className="size-3" weight="fill" />
                  <span>Trả quyền cho Crew</span>
                </button>
              </>
            ) : userTookOver ? (
              <>
                <HandIcon
                  className="size-3.5 text-amber-400 shrink-0"
                  weight="fill"
                />
                <span className="text-high font-medium truncate">
                  Browser: bạn đang điều khiển
                </span>
                <button
                  type="button"
                  onClick={() => onToggleTakeOver(false)}
                  className="inline-flex items-center gap-1 rounded-full bg-brand hover:opacity-90 text-white px-2.5 py-1 text-[11px] font-medium shrink-0 transition-opacity"
                >
                  <PlayIcon className="size-3" weight="fill" />
                  <span>Tiếp tục</span>
                </button>
              </>
            ) : (
              <>
                <span className="size-2 rounded-full bg-brand animate-pulse shrink-0" />
                <span className="text-high font-medium truncate">
                  Agent đang thao tác qua CDP...
                </span>
                <button
                  type="button"
                  onClick={() => onToggleTakeOver(true)}
                  className="inline-flex items-center gap-1 rounded-full bg-red-600 hover:bg-red-500 text-white px-2.5 py-1 text-[11px] font-medium shrink-0 transition-colors"
                >
                  <StopIcon className="size-3" weight="fill" />
                  <span>Tiếp quản</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

interface WebviewTabSurfaceProps {
  workspaceId: string;
  projectKey: string;
  partition: string;
  tab: BrowserTabDescriptor;
  isActive: boolean;
  onMountElement: (el: ElectronWebviewElement | null) => void;
  onRegisteredWebContents: (wcId: number | null) => void;
  onTabUpdate: (tabId: string, patch: Partial<BrowserTabDescriptor>) => void;
}

function WebviewTabSurface({
  workspaceId,
  projectKey,
  partition,
  tab,
  isActive,
  onMountElement,
  onRegisteredWebContents,
  onTabUpdate,
}: WebviewTabSurfaceProps) {
  const elRef = useRef<ElectronWebviewElement | null>(null);
  const initialTab = useRef(tab);
  // A remount should restore the tab's last document, not the original seed page.
  const initialSrcRef = useRef(
    /^https?:\/\//i.test(tab.url) ? tab.url : tab.initialUrl || 'about:blank'
  );
  const readyRef = useRef(false);
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  useEffect(() => {
    const bridge = getDesktopBridge();
    const view = elRef.current;
    if (!bridge || !view || !readyRef.current) return;
    try {
      void bridge.registerWebview({
        workspaceId,
        projectKey,
        tabId: tab.id,
        webContentsId: view.getWebContentsId(),
        active: isActive,
      });
    } catch {
      // The first dom-ready will register it once Electron assigns an ID.
    }
  }, [isActive, workspaceId, projectKey, tab.id]);
  const lastHandledSeqRef = useRef<number>(tab.navTarget?.seq ?? 0);
  const onTabUpdateRef = useRef(onTabUpdate);
  onTabUpdateRef.current = onTabUpdate;
  const onRegisteredRef = useRef(onRegisteredWebContents);
  onRegisteredRef.current = onRegisteredWebContents;

  useEffect(() => {
    const target = tab.navTarget;
    if (!target || target.seq === lastHandledSeqRef.current) return;
    lastHandledSeqRef.current = target.seq;
    const wv = elRef.current;
    if (!wv) return;
    const nextUrl = normalizeNavUrl(target.url, workspaceId);
    void wv.loadURL(nextUrl).catch(() => {
      wv.src = nextUrl;
    });
  }, [tab.navTarget, workspaceId]);

  useEffect(() => {
    const wv = elRef.current;
    if (!wv) return;
    const bridge = getDesktopBridge();
    let registeredWcId: number | null = null;

    const syncNavMeta = () => {
      try {
        onTabUpdateRef.current(tab.id, {
          url: wv.getURL() || initialTab.current.url,
          title: wv.getTitle() || initialTab.current.title,
          canGoBack: wv.canGoBack(),
          canGoForward: wv.canGoForward(),
        });
      } catch {
        // webview not ready yet
      }
    };

    const applyArtifactSafeScroll = () => {
      try {
        const currentUrl = wv.getURL() || initialTab.current.url || '';
        if (
          currentUrl.includes('/api/artifact-preview/') &&
          typeof wv.executeJavaScript === 'function'
        ) {
          void wv
            .executeJavaScript(ARTIFACT_SAFE_SCROLL_SCRIPT)
            .catch(() => {});
        }
      } catch {
        // ignore if webview not ready
      }
    };

    const handleDomReady = () => {
      syncNavMeta();
      onTabUpdateRef.current(tab.id, { isLoading: false });
      applyArtifactSafeScroll();
      try {
        const wcId = wv.getWebContentsId();
        registeredWcId = wcId;
        readyRef.current = true;
        onRegisteredRef.current(wcId);
        if (bridge) {
          void bridge.registerWebview({
            workspaceId,
            tabId: tab.id,
            projectKey,
            webContentsId: wcId,
            active: activeRef.current,
          });
        }
      } catch {
        // ignore if unmounted early
      }
    };

    const handleStartLoading = () => {
      onTabUpdateRef.current(tab.id, { isLoading: true });
    };

    const handleStopLoading = () => {
      onTabUpdateRef.current(tab.id, { isLoading: false });
      syncNavMeta();
      applyArtifactSafeScroll();
    };

    const handleNavigate = (event: Event & { url?: string }) => {
      syncNavMeta();
      if (event.url) {
        onTabUpdateRef.current(tab.id, { url: event.url });
      }
    };

    const handleTitleUpdate = (event: Event & { title?: string }) => {
      if (event.title) {
        onTabUpdateRef.current(tab.id, { title: event.title });
      }
    };

    wv.addEventListener('dom-ready', handleDomReady);
    wv.addEventListener('did-start-loading', handleStartLoading);
    wv.addEventListener('did-stop-loading', handleStopLoading);
    wv.addEventListener('did-navigate', handleNavigate as EventListener);
    wv.addEventListener(
      'did-navigate-in-page',
      handleNavigate as EventListener
    );
    wv.addEventListener(
      'page-title-updated',
      handleTitleUpdate as EventListener
    );

    return () => {
      wv.removeEventListener('dom-ready', handleDomReady);
      wv.removeEventListener('did-start-loading', handleStartLoading);
      wv.removeEventListener('did-stop-loading', handleStopLoading);
      wv.removeEventListener('did-navigate', handleNavigate as EventListener);
      wv.removeEventListener(
        'did-navigate-in-page',
        handleNavigate as EventListener
      );
      wv.removeEventListener(
        'page-title-updated',
        handleTitleUpdate as EventListener
      );
      if (bridge && registeredWcId != null) {
        void bridge.unregisterWebview({
          workspaceId,
          tabId: tab.id,
          webContentsId: registeredWcId,
        });
      }
      readyRef.current = false;
      onRegisteredRef.current(null);
    };
  }, [workspaceId, projectKey, tab.id]);

  return (
    <webview
      ref={(node) => {
        elRef.current = node as ElectronWebviewElement | null;
        onMountElement(node as ElectronWebviewElement | null);
      }}
      src={initialSrcRef.current}
      partition={partition}
      allowpopups="true"
      className={cn('w-full h-full border-0', !isActive && 'hidden')}
    />
  );
}
