import { useEffect, useRef } from 'react';
import { openLocalApiWebSocket } from '@/shared/lib/localApiTransport';

export function useInvalidationSocket(
  url: string,
  refresh: () => void,
  enabled = true
) {
  const callback = useRef(refresh);
  useEffect(() => {
    callback.current = refresh;
  }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const retry = () => {
      if (!disposed) timer = setTimeout(connect, 3000);
    };
    async function connect() {
      try {
        const ws = await openLocalApiWebSocket(url);
        if (disposed) {
          ws.close();
          return;
        }
        socket = ws;
        ws.onclose = retry;
        ws.onmessage = () => {
          if (!disposed) callback.current();
        };
      } catch {
        retry();
      }
    }
    void connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, [url, enabled]);
}
