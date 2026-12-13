import {
  useCallback,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
} from 'react';
import {
  PreviewBrowser,
  DESKTOP_MIN_WIDTH,
  MOBILE_WIDTH,
  MOBILE_HEIGHT,
  PHONE_FRAME_PADDING,
  MIN_CUSTOM_WIDTH,
  MAX_CUSTOM_WIDTH,
  MIN_CUSTOM_HEIGHT,
  MAX_CUSTOM_HEIGHT,
} from '@vibe/ui/components/PreviewBrowser';
import {
  ElectronBrowserView,
  type BrowserDesktopViewport,
  type BrowserTabDescriptor,
  type ElectronBrowserViewHandle,
} from '@vibe/ui/components/ElectronBrowserView';
import { getDesktopBridge } from '@vibe/ui/lib/platform';
import {
  InspectButton,
  Picker,
} from '@/features/workspace-chat/ui/BrowserFeedback';
import { useCdpBrowser } from './useCdpBrowser';
import { usePreviewDevServer } from '@/features/workspace/model/hooks/usePreviewDevServer';
import { usePreviewUrl } from '@/shared/hooks/usePreviewUrl';
import {
  usePreviewSettings,
  type ScreenSize,
} from '@/shared/hooks/usePreviewSettings';
import { useLogStream } from '@/shared/hooks/useLogStream';
import { useUiPreferencesStore } from '@/shared/stores/useUiPreferencesStore';
import { useBrowserTabsStore } from '@/shared/stores/useBrowserTabsStore';
import { useWorkbenchInspectorStore } from '@/shared/stores/useWorkbenchInspectorStore';
import { useUniversalPlanStore } from '@/shared/stores/useUniversalPlanStore';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { useHostId } from '@/shared/providers/HostIdProvider';
import { ScriptFixerDialog } from '@/shared/dialogs/scripts/ScriptFixerDialog';
import { usePreviewNavigation } from '@/shared/hooks/usePreviewNavigation';
import { PreviewDevToolsBridge } from '@/shared/lib/previewDevToolsBridge';
import { cn } from '@/shared/lib/utils';
import type { PreviewDevToolsMessage } from '@/shared/types/previewDevTools';

const PREVIEW_IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals';

const LOOPBACK_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '[::1]',
  '::1',
  '[::]',
  '::',
]);

function normalizeOmniboxUrl(
  rawInput: string,
  baseUrl?: string,
  workspaceId?: string
): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return 'about:blank';

  if (/^artifact:\/\//i.test(trimmed) && workspaceId) {
    const rel = trimmed.replace(/^artifact:\/\//i, '').replace(/^\/+/, '');
    if (rel) {
      return `${window.location.origin}/api/artifact-preview/${workspaceId}/${rel}`;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname
    ) {
      return parsed.toString();
    }
  } catch {
    // fallback below
  }

  if (
    (trimmed.startsWith('/') ||
      trimmed.startsWith('?') ||
      trimmed.startsWith('#')) &&
    baseUrl
  ) {
    try {
      return new URL(trimmed, baseUrl).toString();
    } catch {
      // fallback below
    }
  }

  if (
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|:\d+|[a-z0-9-]+:\d+)/i.test(
      trimmed
    )
  ) {
    const withHost = trimmed.startsWith(':') ? `localhost${trimmed}` : trimmed;
    return `http://${withHost}`;
  }

  if (/^[^\s]+\.[^\s]+$/.test(trimmed)) {
    return `https://${trimmed}`;
  }

  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

function base64ToPngFile(pngBase64: string, filename: string): File {
  const binary = window.atob(pngBase64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], filename, { type: 'image/png' });
}

interface PreviewBrowserContainerProps {
  workspaceId: string;
  projectKey?: string;
  className: string;
}

export function PreviewBrowserContainer({
  workspaceId,
  projectKey = 'default',
  className,
}: PreviewBrowserContainerProps) {
  const previewRefreshKey = useUiPreferencesStore((s) => s.previewRefreshKey);
  const triggerPreviewRefresh = useUiPreferencesStore(
    (s) => s.triggerPreviewRefresh
  );
  const { repos, workspaceId: activeWorkspaceId } = useWorkspaceContext();
  const targetWorkspaceId = activeWorkspaceId ?? workspaceId;

  const desktopBridge = getDesktopBridge();
  const isElectron = desktopBridge !== null;

  const browserViewRef = useRef<ElectronBrowserViewHandle>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const [isInspectorOpen, setIsInspectorOpen] = useState(false);

  const { previewProxyPort } = useUserSystem();
  const hostId = useHostId();

  const {
    start,
    stop,
    isStarting,
    isStopping,
    runningDevServers,
    devServerProcesses,
  } = usePreviewDevServer(targetWorkspaceId);

  const primaryDevServer = useMemo(() => {
    if (runningDevServers.length === 0) return undefined;
    return runningDevServers.reduce((latest, current) =>
      new Date(current.started_at).getTime() >
      new Date(latest.started_at).getTime()
        ? current
        : latest
    );
  }, [runningDevServers]);

  const { logs } = useLogStream(primaryDevServer?.id ?? '');
  const urlInfo = usePreviewUrl(logs, previewProxyPort ?? undefined);

  const failedDevServerProcess = devServerProcesses.find(
    (p) =>
      p.status === 'failed' ||
      (p.status === 'completed' && p.exit_code !== null && p.exit_code !== 0n)
  );
  const hasFailedDevServer = Boolean(failedDevServerProcess);

  const {
    overrideUrl,
    hasOverride,
    setOverrideUrl,
    screenSize,
    responsiveDimensions,
    setScreenSize,
    setResponsiveDimensions,
  } = usePreviewSettings(targetWorkspaceId);

  const browserTabs = useBrowserTabsStore(
    (s) => s.tabsByWorkspace[targetWorkspaceId]
  );
  const activeBrowserTabId = useBrowserTabsStore(
    (s) => s.activeTabIdByWorkspace[targetWorkspaceId] ?? ''
  );
  const ensureInitialTab = useBrowserTabsStore((s) => s.ensureInitialTab);
  const updateTab = useBrowserTabsStore((s) => s.updateTab);

  // Ensure at least one browser tab exists for this workspace
  useEffect(() => {
    const seedUrl =
      (hasOverride ? overrideUrl : urlInfo?.url) ?? 'https://www.google.com';
    ensureInitialTab(targetWorkspaceId, seedUrl);
  }, [
    ensureInitialTab,
    hasOverride,
    overrideUrl,
    targetWorkspaceId,
    urlInfo?.url,
  ]);

  const tabsList = useMemo(() => browserTabs ?? [], [browserTabs]);
  const activeTab = useMemo(
    () => tabsList.find((t) => t.id === activeBrowserTabId) ?? tabsList[0],
    [activeBrowserTabId, tabsList]
  );
  const effectiveScreenSize = activeTab?.preferredScreenSize ?? screenSize;

  const cdp = useCdpBrowser({
    workspaceId: targetWorkspaceId,
    iframeRef,
  });

  // Fallback iframe URL (when viewed outside Electron desktop)
  const effectiveUrl = hasOverride
    ? overrideUrl
    : activeTab?.url && activeTab.url !== 'about:blank'
      ? activeTab.url
      : urlInfo?.url;
  const fallbackIframeUrl = useMemo(() => {
    if (isElectron || !effectiveUrl) return undefined;
    try {
      const parsed = new URL(effectiveUrl);
      if (!LOOPBACK_HOSTS.has(parsed.hostname) || !previewProxyPort) {
        parsed.searchParams.set('_refresh', String(previewRefreshKey));
        return parsed.toString();
      }
      const devPort =
        parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      const hostToken = hostId != null ? `${devPort}--${hostId}` : devPort;
      const proxyUrl = new URL(
        `http://${hostToken}.localhost:${previewProxyPort}${parsed.pathname}${parsed.search}`
      );
      proxyUrl.searchParams.set('_refresh', String(previewRefreshKey));
      return proxyUrl.toString();
    } catch {
      return undefined;
    }
  }, [effectiveUrl, hostId, isElectron, previewProxyPort, previewRefreshKey]);

  const {
    navigation: iframeNavigation,
    handleMessage: handleNavigationMessage,
    reset: resetNavigation,
  } = usePreviewNavigation();
  const bridgeRef = useRef<PreviewDevToolsBridge | null>(null);

  useEffect(() => {
    if (isElectron) return;
    bridgeRef.current = new PreviewDevToolsBridge(
      (msg: PreviewDevToolsMessage) => handleNavigationMessage(msg),
      iframeRef
    );
    bridgeRef.current.start();
    return () => {
      bridgeRef.current?.stop();
    };
  }, [handleNavigationMessage, isElectron]);

  const displayedPreviewUrl = useMemo(() => {
    if (isElectron) {
      return activeTab?.url && activeTab.url !== 'about:blank'
        ? activeTab.url
        : (effectiveUrl ?? '');
    }
    return iframeNavigation?.url ?? effectiveUrl ?? '';
  }, [activeTab?.url, effectiveUrl, iframeNavigation?.url, isElectron]);

  const [urlInputValue, setUrlInputValue] = useState(displayedPreviewUrl);

  useEffect(() => {
    if (document.activeElement === urlInputRef.current) return;
    setUrlInputValue(displayedPreviewUrl);
  }, [displayedPreviewUrl]);

  // Responsive & mobile sizing
  const [localDimensions, setLocalDimensions] = useState(responsiveDimensions);
  const [isResizing, setIsResizing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isResizingRef = useRef(false);
  const resizeDirectionRef = useRef<'right' | 'bottom' | 'corner' | null>(null);
  const localDimensionsRef = useRef(localDimensions);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const startDimensionsRef = useRef<{ width: number; height: number } | null>(
    null
  );
  const startScaleRef = useRef(1);
  const setResponsiveDimensionsRef = useRef(setResponsiveDimensions);

  useEffect(() => {
    setResponsiveDimensionsRef.current = setResponsiveDimensions;
  }, [setResponsiveDimensions]);

  useEffect(() => {
    localDimensionsRef.current = localDimensions;
  }, [localDimensions]);

  useEffect(() => {
    if (!isResizingRef.current) {
      setLocalDimensions(responsiveDimensions);
    }
  }, [responsiveDimensions]);

  const [containerSize, setContainerSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const node = containerRef.current;
      if (!node) return;
      const width = Math.floor(node.clientWidth);
      const height = Math.floor(node.clientHeight);
      setContainerSize((prev) =>
        prev.width === width && prev.height === height
          ? prev
          : { width, height }
      );
    };

    updateSize();
    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(el);
    return () => resizeObserver.disconnect();
  }, []);

  const mobileScale = useMemo(() => {
    if (
      effectiveScreenSize !== 'mobile' ||
      containerSize.width <= 0 ||
      containerSize.height <= 0
    ) {
      return 1;
    }
    const availableWidth = Math.max(1, containerSize.width - 32);
    const availableHeight = Math.max(1, containerSize.height - 32);
    const scaleX = availableWidth / (MOBILE_WIDTH + PHONE_FRAME_PADDING);
    const scaleY = availableHeight / (MOBILE_HEIGHT + PHONE_FRAME_PADDING);
    return Math.min(scaleX, scaleY, 1);
  }, [containerSize.height, containerSize.width, effectiveScreenSize]);

  const responsiveScale = useMemo(() => {
    if (
      effectiveScreenSize !== 'responsive' ||
      containerSize.width <= 0 ||
      containerSize.height <= 0
    ) {
      return 1;
    }
    const availableWidth = Math.max(1, containerSize.width - 32);
    const availableHeight = Math.max(1, containerSize.height - 32);
    const scaleX = availableWidth / Math.max(1, localDimensions.width);
    const scaleY = availableHeight / Math.max(1, localDimensions.height);
    return Math.min(scaleX, scaleY, 1);
  }, [
    containerSize.height,
    containerSize.width,
    effectiveScreenSize,
    localDimensions.height,
    localDimensions.width,
  ]);

  const responsiveScaleRef = useRef(responsiveScale);
  useEffect(() => {
    responsiveScaleRef.current = responsiveScale;
  }, [responsiveScale]);

  const desktopViewport = useMemo<BrowserDesktopViewport | null>(() => {
    if (effectiveScreenSize === 'responsive' && responsiveScale < 0.999) {
      return {
        width: Math.max(1, Math.round(localDimensions.width)),
        height: Math.max(1, Math.round(localDimensions.height)),
        scale: responsiveScale,
      };
    }
    if (
      effectiveScreenSize !== 'desktop' ||
      containerSize.width <= 0 ||
      containerSize.height <= 0 ||
      containerSize.width >= DESKTOP_MIN_WIDTH
    ) {
      return null;
    }
    const scale = containerSize.width / DESKTOP_MIN_WIDTH;
    return {
      width: DESKTOP_MIN_WIDTH,
      height: Math.max(1, Math.ceil(containerSize.height / scale)),
      scale,
    };
  }, [
    containerSize.height,
    containerSize.width,
    effectiveScreenSize,
    localDimensions.height,
    localDimensions.width,
    responsiveScale,
  ]);

  useEffect(() => {
    const handleMove = (clientX: number, clientY: number) => {
      if (
        !isResizingRef.current ||
        !startPosRef.current ||
        !startDimensionsRef.current
      ) {
        return;
      }
      const direction = resizeDirectionRef.current;
      const scaleDivisor = startScaleRef.current || 1;
      const deltaX = (clientX - startPosRef.current.x) / scaleDivisor;
      const deltaY = (clientY - startPosRef.current.y) / scaleDivisor;

      setLocalDimensions(() => {
        let newWidth = startDimensionsRef.current!.width;
        let newHeight = startDimensionsRef.current!.height;
        if (direction === 'right' || direction === 'corner') {
          newWidth = Math.min(
            MAX_CUSTOM_WIDTH,
            Math.max(
              MIN_CUSTOM_WIDTH,
              Math.round(startDimensionsRef.current!.width + deltaX * 2)
            )
          );
        }
        if (direction === 'bottom' || direction === 'corner') {
          newHeight = Math.min(
            MAX_CUSTOM_HEIGHT,
            Math.max(
              MIN_CUSTOM_HEIGHT,
              Math.round(startDimensionsRef.current!.height + deltaY * 2)
            )
          );
        }
        return { width: newWidth, height: newHeight };
      });
    };

    const onMouseMove = (e: MouseEvent) => handleMove(e.clientX, e.clientY);
    const onTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (touch) handleMove(touch.clientX, touch.clientY);
    };
    const onEnd = () => {
      if (isResizingRef.current) {
        isResizingRef.current = false;
        setIsResizing(false);
        resizeDirectionRef.current = null;
        startPosRef.current = null;
        startDimensionsRef.current = null;
        setResponsiveDimensionsRef.current(localDimensionsRef.current);
      }
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onEnd);
    document.addEventListener('touchmove', onTouchMove);
    document.addEventListener('touchend', onEnd);
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onEnd);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onEnd);
    };
  }, []);

  const handleResizeStart = useCallback(
    (direction: 'right' | 'bottom' | 'corner') =>
      (e: React.MouseEvent | React.TouchEvent) => {
        e.preventDefault();
        isResizingRef.current = true;
        setIsResizing(true);
        resizeDirectionRef.current = direction;
        startScaleRef.current = responsiveScaleRef.current || 1;
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        startPosRef.current = { x: clientX, y: clientY };
        startDimensionsRef.current = { ...localDimensionsRef.current };
      },
    []
  );

  const navigateToUrl = useCallback(
    (rawUrl: string) => {
      const nextUrl = normalizeOmniboxUrl(
        rawUrl,
        displayedPreviewUrl,
        targetWorkspaceId
      );
      if (nextUrl === 'about:blank') return;

      if (isElectron && browserViewRef.current) {
        browserViewRef.current.navigate(nextUrl);
      } else {
        setOverrideUrl(nextUrl);
        resetNavigation();
      }
      if (activeTab) {
        updateTab(targetWorkspaceId, activeTab.id, {
          url: nextUrl,
          isLoading: true,
        });
      }
      setUrlInputValue(nextUrl);
    },
    [
      activeTab,
      displayedPreviewUrl,
      isElectron,
      resetNavigation,
      setOverrideUrl,
      targetWorkspaceId,
      updateTab,
    ]
  );

  const handleUrlSubmit = useCallback(() => {
    urlInputRef.current?.blur();
    if (!urlInputValue.trim()) return;
    navigateToUrl(urlInputValue);
  }, [navigateToUrl, urlInputValue]);

  const handleUrlEscape = useCallback(() => {
    setUrlInputValue(displayedPreviewUrl);
    urlInputRef.current?.blur();
  }, [displayedPreviewUrl]);

  const handleRefresh = useCallback(() => {
    if (isElectron && browserViewRef.current) {
      browserViewRef.current.reload();
      return;
    }
    if (bridgeRef.current && fallbackIframeUrl) {
      bridgeRef.current.refresh();
      return;
    }
    triggerPreviewRefresh();
  }, [fallbackIframeUrl, isElectron, triggerPreviewRefresh]);

  const handleNavigateBack = useCallback(() => {
    if (isElectron && browserViewRef.current) {
      browserViewRef.current.goBack();
      return;
    }
    bridgeRef.current?.navigateBack();
  }, [isElectron]);

  const handleNavigateForward = useCallback(() => {
    if (isElectron && browserViewRef.current) {
      browserViewRef.current.goForward();
      return;
    }
    bridgeRef.current?.navigateForward();
  }, [isElectron]);

  const handleOpenInNewTab = useCallback(() => {
    if (!displayedPreviewUrl) return;
    const normalized = normalizeOmniboxUrl(
      displayedPreviewUrl,
      undefined,
      targetWorkspaceId
    );
    if (desktopBridge) {
      void desktopBridge.openExternal(normalized);
    } else {
      window.open(normalized, '_blank');
    }
  }, [desktopBridge, displayedPreviewUrl, targetWorkspaceId]);

  const handleScreenSizeChange = useCallback(
    (size: ScreenSize) => {
      if (activeTab?.preferredScreenSize) {
        updateTab(targetWorkspaceId, activeTab.id, {
          preferredScreenSize: undefined,
        });
      }
      setScreenSize(size);
    },
    [activeTab, setScreenSize, targetWorkspaceId, updateTab]
  );

  const handleResponsiveDimensionsChange = useCallback(
    (dims: { width: number; height: number }) => {
      setLocalDimensions(dims);
      setResponsiveDimensions(dims);
    },
    [setResponsiveDimensions]
  );

  const {
    fetchConsoleLogs: fetchCdpConsoleLogs,
    fetchNetworkErrors: fetchCdpNetworkErrors,
    saveScreenshotBase64,
  } = cdp;

  useEffect(() => {
    if (!isInspectorOpen) return;
    void fetchCdpConsoleLogs(false);
    void fetchCdpNetworkErrors(false);
    const interval = window.setInterval(() => {
      void fetchCdpConsoleLogs(false);
      void fetchCdpNetworkErrors(false);
    }, 2500);
    return () => window.clearInterval(interval);
  }, [fetchCdpConsoleLogs, fetchCdpNetworkErrors, isInspectorOpen]);

  const handleCaptureScreenshotToChat = useCallback(async () => {
    if (isElectron && browserViewRef.current) {
      const pngBase64 =
        await browserViewRef.current.captureScreenshotBase64(false);
      if (pngBase64) {
        const filename = `browser-${Date.now()}.png`;
        await saveScreenshotBase64(pngBase64, filename);
        const file = base64ToPngFile(pngBase64, filename);
        window.dispatchEvent(
          new CustomEvent('hivekanban:attach-chat-files', {
            detail: { workspaceId: targetWorkspaceId, files: [file] },
          })
        );
        return;
      }
    }
    cdp.triggerLegacyScreenshot();
  }, [cdp, isElectron, saveScreenshotBase64, targetWorkspaceId]);

  const handleTabUpdate = useCallback(
    (tabId: string, patch: Partial<BrowserTabDescriptor>) => {
      updateTab(targetWorkspaceId, tabId, patch);
    },
    [targetWorkspaceId, updateTab]
  );

  // NOTE: handleEditDevScript and handleFixDevScript have identical bodies.
  const handleEditDevScript = useCallback(() => {
    if (!targetWorkspaceId || repos.length === 0) return;
    const sessionId = devServerProcesses[0]?.session_id;
    ScriptFixerDialog.show({
      scriptType: 'dev_server',
      repos,
      workspaceId: targetWorkspaceId,
      sessionId,
      initialRepoId: repos.length === 1 ? repos[0].id : undefined,
    });
  }, [targetWorkspaceId, repos, devServerProcesses]);

  const handleFixDevScript = useCallback(() => {
    if (!targetWorkspaceId || repos.length === 0) return;
    const sessionId = devServerProcesses[0]?.session_id;
    ScriptFixerDialog.show({
      scriptType: 'dev_server',
      repos,
      workspaceId: targetWorkspaceId,
      sessionId,
      initialRepoId: repos.length === 1 ? repos[0].id : undefined,
    });
  }, [targetWorkspaceId, repos, devServerProcesses]);

  const navigationState = isElectron
    ? {
        url: activeTab?.url ?? '',
        title: activeTab?.title,
        canGoBack: Boolean(activeTab?.canGoBack),
        canGoForward: Boolean(activeTab?.canGoForward),
      }
    : iframeNavigation;

  const totalErrors = cdp.consoleErrorCount + cdp.networkErrorCount;

  const [picking, setPicking] = useState(false);
  const stopPicking = useCallback(() => setPicking(false), []);
  const canInspect =
    desktopBridge?.inspectPoint &&
    activeTab &&
    !activeTab.awaitingSignIn &&
    /^https?:/.test(activeTab.url);
  useEffect(
    () => setPicking(false),
    [
      targetWorkspaceId,
      activeTab?.id,
      activeTab?.url,
      activeTab?.awaitingSignIn,
      effectiveScreenSize,
    ]
  );
  const browserSlot = (
    <div className="relative h-full w-full">
      <ElectronBrowserView
        ref={browserViewRef}
        workspaceId={targetWorkspaceId}
        projectKey={projectKey}
        tabs={tabsList}
        activeTabId={activeTab?.id ?? ''}
        onTabUpdate={handleTabUpdate}
        fallbackIframeRef={iframeRef}
        fallbackIframeUrl={fallbackIframeUrl}
        fallbackSandbox={PREVIEW_IFRAME_SANDBOX}
        agentCursor={cdp.agentCursor}
        agentActive={isElectron ? activeTab?.agentControlled : cdp.agentActive}
        userTookOver={isElectron ? activeTab?.userTookOver : cdp.userTookOver}
        awaitingSignIn={
          isElectron ? activeTab?.awaitingSignIn : cdp.awaitingSignIn
        }
        onToggleTakeOver={(active) => cdp.setTakeOver(active, activeTab?.id)}
        onQuickOpenUrl={navigateToUrl}
        autoDetectedUrl={urlInfo?.url ?? undefined}
        desktopViewport={desktopViewport}
      />
      {canInspect && picking && (
        <Picker
          key={activeTab.id}
          workspace={targetWorkspaceId}
          tab={activeTab.id}
          close={stopPicking}
        />
      )}
    </div>
  );

  const inspectorSlot = (
    <div className="h-44 shrink-0 border-t border-border bg-secondary/90 flex flex-col overflow-hidden text-xs font-ibm-plex-mono">
      <div className="flex items-center justify-between px-2.5 py-1 border-b border-border bg-primary/60">
        <div className="flex items-center gap-3">
          <span className="font-medium text-normal">
            Console ({cdp.consoleLogs.length})
          </span>
          <span className="font-medium text-normal">
            Network Errors ({cdp.networkErrors.length})
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isElectron && (
            <button
              type="button"
              onClick={() => browserViewRef.current?.openDevTools()}
              className="px-2 py-0.5 rounded-sm border border-border bg-primary text-normal hover:text-high transition-colors"
            >
              Mở DevTools (F12)
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void fetchCdpConsoleLogs(true);
              void fetchCdpNetworkErrors(true);
            }}
            className="text-low hover:text-normal transition-colors"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => setIsInspectorOpen(false)}
            className="text-low hover:text-normal transition-colors"
          >
            Close
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {cdp.consoleLogs.length === 0 && cdp.networkErrors.length === 0 && (
          <div className="text-low">
            Chưa có console log hoặc network error nào.
          </div>
        )}
        {cdp.networkErrors.map((err, idx) => (
          <div key={`net-${idx}`} className="text-error break-all">
            [NET {err.status ?? 'ERR'}] {err.method ?? 'GET'} {err.url}{' '}
            {err.error_text ? `— ${err.error_text}` : ''}
          </div>
        ))}
        {cdp.consoleLogs.map((entry, idx) => (
          <div
            key={`con-${idx}`}
            className={
              entry.level === 'error'
                ? 'text-error break-all'
                : entry.level === 'warning' || entry.level === 'warn'
                  ? 'text-warning break-all'
                  : 'text-normal break-all'
            }
          >
            [{entry.level}] {entry.text}
          </div>
        ))}
      </div>
    </div>
  );

  const inspectorTabs = useWorkbenchInspectorStore((s) =>
    targetWorkspaceId ? s.tabsByWorkspace[targetWorkspaceId] : undefined
  );
  const planTab = useMemo(
    () =>
      inspectorTabs?.find(
        (t) => t.id === `plan:${targetWorkspaceId}` || t.isPlanDoc
      ) ?? null,
    [inspectorTabs, targetWorkspaceId]
  );
  const isViewingArtifactMockup = Boolean(
    targetWorkspaceId &&
      displayedPreviewUrl &&
      displayedPreviewUrl.includes(
        `/api/artifact-preview/${targetWorkspaceId}/`
      ) &&
      planTab
  );
  const planKey = planTab
    ? `artifact:${planTab.issueId ?? targetWorkspaceId}:${planTab.path}`
    : '';
  const isPlanApproved = useUniversalPlanStore((s) =>
    targetWorkspaceId && planKey
      ? s.isPlanApproved(targetWorkspaceId, planKey)
      : false
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {isViewingArtifactMockup && planTab && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-gradient-to-r from-sky-500/15 via-secondary/60 to-secondary/40 px-3 py-1.5 text-xs shrink-0">
          <span className="font-medium text-sky-300">
            🎨 Đang xem Mockup đính kèm của bản Plan ({planTab.title})
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                useWorkbenchInspectorStore
                  .getState()
                  .setActiveInspectorTab(targetWorkspaceId, planTab.id)
              }
              className="rounded border border-border bg-primary px-2 py-0.5 text-[11px] font-medium text-normal hover:text-high transition-colors"
            >
              ↩ Quay lại đọc Plan
            </button>
            {!isPlanApproved && (
              <button
                type="button"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('hivekanban:approve-and-execute-plan', {
                      detail: {
                        workspaceId: targetWorkspaceId,
                        planKey,
                        planPath: planTab.path,
                        hasMockup: true,
                        approvalId: planTab.planApprovalId,
                        executionProcessId: planTab.planExecutionProcessId,
                      },
                    })
                  );
                }}
                className="rounded border border-emerald-500/50 bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30 transition-colors"
              >
                ✅ Duyệt cả Plan &amp; Thực thi
              </button>
            )}
          </div>
        </div>
      )}
      <PreviewBrowser
        url={displayedPreviewUrl || undefined}
        autoDetectedUrl={urlInfo?.url}
        urlInputValue={urlInputValue}
        urlInputRef={urlInputRef}
        onUrlInputChange={setUrlInputValue}
        onUrlSubmit={handleUrlSubmit}
        onUrlEscape={handleUrlEscape}
        onOpenInNewTab={handleOpenInNewTab}
        onRefresh={handleRefresh}
        onStart={start}
        onStop={stop}
        isStarting={isStarting}
        isStopping={isStopping}
        isServerRunning={runningDevServers.length > 0}
        screenSize={effectiveScreenSize}
        localDimensions={localDimensions}
        onScreenSizeChange={handleScreenSizeChange}
        onResponsiveDimensionsChange={handleResponsiveDimensionsChange}
        onResizeStart={handleResizeStart}
        containerRef={containerRef}
        repos={repos}
        handleEditDevScript={handleEditDevScript}
        handleFixDevScript={
          targetWorkspaceId && repos.length > 0 ? handleFixDevScript : undefined
        }
        hasFailedDevServer={hasFailedDevServer}
        mobileScale={mobileScale}
        desktopScale={desktopViewport?.scale ?? 1}
        responsiveScale={responsiveScale}
        containerSize={containerSize}
        isResizing={isResizing}
        className={cn('flex-1 min-h-0', className)}
        navigation={navigationState}
        onNavigateBack={handleNavigateBack}
        onNavigateForward={handleNavigateForward}
        isPageLoading={Boolean(activeTab?.isLoading)}
        onQuickOpenUrl={navigateToUrl}
        inspectButton={
          canInspect ? (
            <InspectButton
              active={picking}
              toggle={() => setPicking((v) => !v)}
            />
          ) : undefined
        }
        browserSlot={browserSlot}
        inspectorSlot={inspectorSlot}
        isInspectorOpen={isInspectorOpen}
        onToggleInspector={() => setIsInspectorOpen((v) => !v)}
        errorCount={totalErrors}
        onCaptureScreenshot={handleCaptureScreenshotToChat}
        screenshotSavedLabel={cdp.lastSavedScreenshot?.name ?? null}
      />
    </div>
  );
}
