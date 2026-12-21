import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { sessionsApi } from '@/shared/lib/api';
import { useHostId } from '@/shared/providers/HostIdProvider';
import { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
import type { Session } from 'shared/types';

// Board and Spaces can observe the same workspace, or mount after navigation.
// Each view consumes a request once, even if session data arrives later.
type SessionRequest = { session: string; expires: number };
const requests = new Map<string, SessionRequest>();
const listeners = new Set<() => void>();
function requestWorkspaceSession(workspace: string, session: string) {
  const now = Date.now();
  for (const [id, request] of requests) {
    if (request.expires <= now) requests.delete(id);
  }
  requests.set(workspace, { session, expires: now + 15000 });
  listeners.forEach((fn) => fn());
}

export const requestNotificationSession = requestWorkspaceSession;

export async function syncCaptainSession(
  client: QueryClient,
  hostId: string | null,
  workspace: string,
  session: string | null
) {
  if (session) requestWorkspaceSession(workspace, session);
  const queryKey = workspaceSessionKeys.byWorkspace(workspace, hostId);
  // An initial fetch started before spawn can otherwise mask the new session.
  await client.cancelQueries({ queryKey });
  await client.invalidateQueries({ queryKey, refetchType: 'all' });
}

interface UseWorkspaceSessionsOptions {
  enabled?: boolean;
  selectCachedOnMount?: boolean;
}

/** Discriminated union for session selection state */
export type SessionSelection =
  | { mode: 'existing'; sessionId: string }
  | { mode: 'new' };

interface UseWorkspaceSessionsResult {
  sessions: Session[];
  selectedSession: Session | undefined;
  selectedSessionId: string | undefined;
  selectSession: (sessionId: string) => void;
  selectLatestSession: () => void;
  isLoading: boolean;
  /** Whether user is creating a new session */
  isNewSessionMode: boolean;
  /** Enter new session mode */
  startNewSession: () => void;
}

/**
 * Hook for managing sessions within a workspace.
 * Fetches all sessions for a workspace and provides session switching capability.
 * Sessions are ordered by most recently used (latest non-dev server execution first).
 */
export function useWorkspaceSessions(
  workspaceId: string | undefined,
  options: UseWorkspaceSessionsOptions = {}
): UseWorkspaceSessionsResult {
  const hostId = useHostId();
  const { enabled = true } = options;
  const client = useQueryClient();
  const [selection, setSelection] = useState<SessionSelection | undefined>(
    () => {
      if (!enabled || !workspaceId || !options.selectCachedOnMount) return;
      const latest = client.getQueryData<Session[]>(
        workspaceSessionKeys.byWorkspace(workspaceId, hostId)
      )?.[0];
      return latest ? { mode: 'existing', sessionId: latest.id } : undefined;
    }
  );
  const prevWorkspaceIdRef = useRef(workspaceId);
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    const onImplementation = (event: Event) => {
      const detail = (
        event as CustomEvent<{ workspace: string; session: string }>
      ).detail;
      if (detail.workspace !== workspaceId || !detail.session) return;
      requestWorkspaceSession(workspaceId, detail.session);
      void client.invalidateQueries({
        queryKey: workspaceSessionKeys.byWorkspace(workspaceId, hostId),
      });
    };
    window.addEventListener(
      'hivekanban:implementation-session',
      onImplementation
    );
    return () =>
      window.removeEventListener(
        'hivekanban:implementation-session',
        onImplementation
      );
  }, [client, workspaceId, hostId, enabled]);

  const { data: sessions = [], isLoading } = useQuery<Session[]>({
    queryKey: workspaceSessionKeys.byWorkspace(workspaceId, hostId),
    queryFn: () => sessionsApi.getByWorkspace(workspaceId!),
    enabled: enabled && !!workspaceId,
  });

  // Combined effect: handle workspace changes and auto-select sessions
  // This replaces two separate effects that had a race condition where the reset
  // effect would fire after auto-select when sessions were cached, undoing the selection.
  useEffect(() => {
    const workspaceChanged = prevWorkspaceIdRef.current !== workspaceId;
    prevWorkspaceIdRef.current = workspaceId;

    if (sessions.length > 0) {
      // Sessions are ordered by most recently used, so first is the most recently used
      // Preserve explicit choices across refreshes within this workspace.
      setSelection((prev) => {
        if (
          !workspaceChanged &&
          (prev?.mode === 'new' ||
            (prev?.mode === 'existing' &&
              sessions.some((s) => s.id === prev.sessionId)))
        )
          return prev;
        return { mode: 'existing', sessionId: sessions[0].id };
      });
    } else {
      setSelection(undefined);
    }
  }, [workspaceId, sessions]);

  const handled = useRef<SessionRequest | undefined>(undefined);
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    const selectRequested = () => {
      const request = requests.get(workspaceId);
      if (
        !request ||
        request === handled.current ||
        request.expires <= Date.now()
      )
        return;
      if (!sessions.some((s) => s.id === request.session)) return;
      handled.current = request;
      setSelection({ mode: 'existing', sessionId: request.session });
    };
    selectRequested();
    listeners.add(selectRequested);
    return () => {
      listeners.delete(selectRequested);
    };
  }, [sessions, workspaceId, enabled]);

  const isNewSessionMode = selection?.mode === 'new' || sessions.length === 0;
  const selectedSessionId =
    selection?.mode === 'existing' ? selection.sessionId : undefined;

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId),
    [sessions, selectedSessionId]
  );

  const selectSession = useCallback(
    (sessionId: string) => {
      if (workspaceId) requests.delete(workspaceId);
      setSelection({ mode: 'existing', sessionId });
    },
    [workspaceId]
  );

  const selectLatestSession = useCallback(() => {
    if (sessions.length > 0) {
      if (workspaceId) requests.delete(workspaceId);
      setSelection({ mode: 'existing', sessionId: sessions[0].id });
    }
  }, [sessions, workspaceId]);

  const startNewSession = useCallback(() => {
    if (workspaceId) requests.delete(workspaceId);
    setSelection({ mode: 'new' });
  }, [workspaceId]);

  return {
    sessions,
    selectedSession,
    selectedSessionId,
    selectSession,
    selectLatestSession,
    isLoading,
    isNewSessionMode,
    startNewSession,
  };
}
