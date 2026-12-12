import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type BrowserAgentCursor } from '@vibe/ui/components/ElectronBrowserView';
import { getDesktopBridge } from '@vibe/ui/lib/platform';
import {
  makeLocalApiRequest,
  openLocalApiWebSocket,
} from '@/shared/lib/localApiTransport';
import {
  RIGHT_MAIN_PANEL_MODES,
  useUiPreferencesStore,
} from '@/shared/stores/useUiPreferencesStore';
import { useBrowserTabsStore } from '@/shared/stores/useBrowserTabsStore';

export interface ConsoleLogEntry {
  level: string;
  text: string;
  url?: string | null;
  line_number?: number | null;
  timestamp_ms: number;
}

export interface NetworkErrorEntry {
  url: string;
  method?: string | null;
  status?: number | null;
  error_text?: string | null;
  resource_type?: string | null;
  timestamp_ms: number;
}

interface UseCdpBrowserOptions {
  workspaceId: string | undefined;
  iframeRef: RefObject<HTMLIFrameElement | null>;
}

export function useCdpBrowser({
  workspaceId,
  iframeRef,
}: UseCdpBrowserOptions) {
  const queryClient = useQueryClient();
  const wsRef = useRef<WebSocket | null>(null);
  const desktopBridge = getDesktopBridge();

  const [connected, setConnected] = useState(Boolean(desktopBridge));
  const [agentCursor, setAgentCursor] = useState<BrowserAgentCursor | null>(
    null
  );
  const [agentActive, setAgentActive] = useState(false);
  const [userTookOver, setUserTookOver] = useState(false);
  const [awaitingSignIn, setAwaitingSignIn] = useState(false);
  const [consoleErrorCount, setConsoleErrorCount] = useState(0);
  const [networkErrorCount, setNetworkErrorCount] = useState(0);
  const [lastSavedScreenshot, setLastSavedScreenshot] = useState<{
    name: string;
    path: string;
  } | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleLogEntry[]>([]);
  const [networkErrors, setNetworkErrors] = useState<NetworkErrorEntry[]>([]);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  // Listen to Electron Main Process in-process CDP debugger UI events
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge || !workspaceId) return;

    return bridge.onBrowserCommand((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) return;

      switch (event.type) {
        case 'qa_changed':
        case 'close_active_tab':
          // Handled by QaMonitor and AuxiliaryPaneContainer, respectively.
          break;
        case 'manage_tab': {
          const store = useBrowserTabsStore.getState();
          if (event.action === 'open')
            store.createTab(workspaceId, event.url, {
              tabId: event.tabId,
              agentControlled: true,
            });
          else if (event.action === 'switch')
            store.setActiveTab(workspaceId, event.tabId);
          else store.closeTab(workspaceId, event.tabId);
          break;
        }
        case 'open_tab': {
          // Agent requests are owned by WorkspacesLayout, including cold opens.
          if (event.agentControlled) break;
          useBrowserTabsStore.getState().createTab(workspaceId, event.url, {
            activate: event.activate ?? true,
          });
          useUiPreferencesStore
            .getState()
            .openAuxiliaryTab('preview', workspaceId);
          break;
        }
        case 'agent_cursor':
          setAgentCursor({
            x: event.x,
            y: event.y,
            label: event.label,
            timestamp: Date.now(),
            tabId: event.tabId,
          });
          setAgentActive(true);
          break;
        case 'agent_state':
          setAgentActive(Boolean(event.agentActive));
          setUserTookOver(Boolean(event.userTookOver));
          setAwaitingSignIn(Boolean(event.awaitingSignIn));
          if (typeof event.consoleErrorCount === 'number') {
            setConsoleErrorCount(event.consoleErrorCount);
          }
          if (typeof event.networkErrorCount === 'number') {
            setNetworkErrorCount(event.networkErrorCount);
          }
          if (event.tabId) {
            const store = useBrowserTabsStore.getState();
            if (
              !event.previewStarted &&
              !event.userTookOver &&
              !event.agentActive &&
              store.tabsByWorkspace[workspaceId]?.some(
                (t) => t.id === event.tabId && t.backgrounded
              )
            ) {
              store.closeTab(workspaceId, event.tabId);
              break;
            }
            store.updateTab(workspaceId, event.tabId, {
              previewStarted: event.previewStarted,
              agentControlled: Boolean(
                event.previewStarted || event.agentActive
              ),
              userTookOver: Boolean(event.userTookOver),
              awaitingSignIn: Boolean(event.awaitingSignIn),
            });
          }
          break;
        case 'screenshot_saved':
          setLastSavedScreenshot({ name: event.name, path: event.path });
          void queryClient.invalidateQueries({ queryKey: ['artifacts'] });
          break;
      }
    });
  }, [queryClient, workspaceId]);

  // Connect to workspace browser WebSocket (notifications + iframe fallback bridge)
  useEffect(() => {
    if (!workspaceId) {
      setConnected(false);
      return;
    }

    let disposed = false;
    let reconnectTimer: number | undefined;
    let activeSocket: WebSocket | null = null;

    const connect = async () => {
      if (disposed) return;
      try {
        const ws = await openLocalApiWebSocket(
          `/api/workspaces/${workspaceId}/browser/ws`
        );
        if (disposed) {
          ws.close();
          return;
        }
        activeSocket = ws;
        wsRef.current = ws;

        ws.onopen = () => {
          if (disposed) return;
          setConnected(true);
          if (!getDesktopBridge()) {
            ws.send(
              JSON.stringify({ type: 'set_engine_mode', mode: 'iframe' })
            );
          }
        };

        ws.onclose = () => {
          if (wsRef.current === ws) wsRef.current = null;
          if (!disposed) {
            setConnected(Boolean(getDesktopBridge()));
            reconnectTimer = window.setTimeout(() => {
              void connect();
            }, 2000);
          }
        };

        ws.onmessage = (event) => {
          if (typeof event.data !== 'string') return;
          try {
            const msg = JSON.parse(event.data);
            switch (msg.type) {
              case 'reveal_browser_tab': {
                const uiStore = useUiPreferencesStore.getState();
                uiStore.openAuxiliaryTab(
                  RIGHT_MAIN_PANEL_MODES.PREVIEW,
                  workspaceId
                );
                if (typeof msg.url === 'string' && msg.url.trim()) {
                  useBrowserTabsStore
                    .getState()
                    .openFromAgent(workspaceId, msg.url.trim());
                }
                break;
              }
              case 'screenshot_saved':
                setLastSavedScreenshot({
                  name: msg.name ?? 'screenshot.png',
                  path: msg.path ?? '',
                });
                void queryClient.invalidateQueries({ queryKey: ['artifacts'] });
                break;
              case 'bridge_rpc_call': {
                const iframeWin = iframeRef.current?.contentWindow;
                if (!getDesktopBridge() && iframeWin) {
                  iframeWin.postMessage(
                    {
                      source: 'hivekanban-mcp-bridge-host',
                      type: 'rpc_request',
                      req_id: msg.req_id,
                      payload: msg.request,
                    },
                    '*'
                  );
                } else {
                  ws.send(
                    JSON.stringify({
                      type: 'bridge_rpc_response',
                      req_id: msg.req_id,
                      ok: false,
                      error: 'Preview iframe window is not active',
                    })
                  );
                }
                break;
              }
            }
          } catch {
            // ignore non-JSON frames
          }
        };
      } catch {
        if (!disposed) {
          reconnectTimer = window.setTimeout(() => {
            void connect();
          }, 2500);
        }
      }
    };

    void connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (activeSocket) {
        activeSocket.onclose = null;
        activeSocket.close();
      }
      if (wsRef.current === activeSocket) wsRef.current = null;
    };
  }, [workspaceId, queryClient, iframeRef]);

  // Fallback web-mode postMessage relay (inactive inside Electron desktop)
  useEffect(() => {
    if (getDesktopBridge()) return;
    const handleMessage = (event: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (!iframeWin || event.source !== iframeWin) return;
      const data = event.data;
      if (!data || data.source !== 'hivekanban-mcp-bridge') return;

      if (data.type === 'bridge_status') {
        const isLive = Boolean(data.active);
        setConsoleErrorCount(Number(data.console_error_count ?? 0));
        setNetworkErrorCount(Number(data.network_error_count ?? 0));
        setAgentActive(Boolean(data.agent_active));
        setUserTookOver(Boolean(data.user_took_over));
        sendWs({
          type: 'bridge_status',
          active: isLive,
          url: typeof data.url === 'string' ? data.url : null,
        });
      } else if (data.type === 'rpc_response') {
        sendWs({
          type: 'bridge_rpc_response',
          req_id: data.req_id,
          ok: Boolean(data.ok),
          result: data.result ?? null,
          error: data.error ?? null,
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [iframeRef, sendWs]);

  useEffect(() => {
    if (!lastSavedScreenshot) return;
    const timer = window.setTimeout(() => {
      setLastSavedScreenshot(null);
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [lastSavedScreenshot]);

  const setTakeOver = useCallback(
    (active: boolean, tabId?: string) => {
      setUserTookOver(active);
      if (active) setAgentActive(false);
      else setAwaitingSignIn(false);

      const bridge = getDesktopBridge();
      if (bridge && workspaceId) {
        void bridge.setBrowserTakeOver({ workspaceId, tabId, active });
      }
      sendWs({ type: 'take_over', active });
      iframeRef.current?.contentWindow?.postMessage(
        {
          source: 'hivekanban-mcp-bridge-host',
          type: 'set_take_over',
          active,
        },
        '*'
      );
    },
    [iframeRef, sendWs, workspaceId]
  );

  const callRpc = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!workspaceId) return null;
      const res = await makeLocalApiRequest(
        `/api/workspaces/${workspaceId}/browser/rpc`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      if (!res.ok) return null;
      const json = await res.json();
      return json?.data ?? null;
    },
    [workspaceId]
  );

  const fetchConsoleLogs = useCallback(
    async (clear = false) => {
      const data = await callRpc({ action: 'console', clear });
      if (data && Array.isArray(data.entries)) {
        setConsoleLogs(data.entries);
        setConsoleErrorCount(
          data.entries.filter((e: ConsoleLogEntry) => e.level === 'error')
            .length
        );
      }
    },
    [callRpc]
  );

  const fetchNetworkErrors = useCallback(
    async (clear = false) => {
      const data = await callRpc({ action: 'network', clear });
      if (data && Array.isArray(data.errors)) {
        setNetworkErrors(data.errors);
        setNetworkErrorCount(data.errors.length);
      }
    },
    [callRpc]
  );

  const saveScreenshotBase64 = useCallback(
    async (pngBase64: string, filename?: string) => {
      if (!workspaceId) return null;
      const res = await makeLocalApiRequest(
        `/api/workspaces/${workspaceId}/browser/screenshot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename,
            png_base64: pngBase64,
          }),
        }
      );
      if (!res.ok) return null;
      const body = await res.json();
      const saved = body?.data as { name: string; path: string } | undefined;
      if (saved) {
        setLastSavedScreenshot(saved);
        void queryClient.invalidateQueries({ queryKey: ['artifacts'] });
      }
      return saved ?? null;
    },
    [queryClient, workspaceId]
  );

  return useMemo(
    () => ({
      connected,
      agentCursor,
      agentActive,
      userTookOver,
      awaitingSignIn,
      consoleErrorCount,
      networkErrorCount,
      lastSavedScreenshot,
      consoleLogs,
      networkErrors,
      setTakeOver,
      fetchConsoleLogs,
      fetchNetworkErrors,
      saveScreenshotBase64,
      triggerLegacyScreenshot: (filename?: string, full_page = false) =>
        sendWs({ type: 'screenshot', filename, full_page }),
    }),
    [
      connected,
      agentCursor,
      agentActive,
      userTookOver,
      awaitingSignIn,
      consoleErrorCount,
      networkErrorCount,
      lastSavedScreenshot,
      consoleLogs,
      networkErrors,
      setTakeOver,
      fetchConsoleLogs,
      fetchNetworkErrors,
      saveScreenshotBase64,
      sendWs,
    ]
  );
}
