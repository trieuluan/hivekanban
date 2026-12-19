import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { sessionsApi } from '@/shared/lib/api';
import { useHostId } from '@/shared/providers/HostIdProvider';
import { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
import type { Session } from 'shared/types';

// A notification can arrive before routing mounts the target workspace.
let requested:
  | { workspace: string; session: string; expires: number }
  | undefined;
const listeners = new Set<() => void>();
export function requestNotificationSession(workspace: string, session: string) {
  requested = { workspace, session, expires: Date.now() + 15000 };
  listeners.forEach((fn) => fn());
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
      requestNotificationSession(workspaceId, detail.session);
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

  useEffect(() => {
    const selectRequested = () => {
      if (
        !requested ||
        requested.workspace !== workspaceId ||
        requested.expires < Date.now()
      )
        return;
      const { session } = requested;
      if (!sessions.some((s) => s.id === session)) return;
      requested = undefined;
      setSelection({ mode: 'existing', sessionId: session });
    };
    selectRequested();
    listeners.add(selectRequested);
    return () => {
      listeners.delete(selectRequested);
    };
  }, [sessions, workspaceId]);

  const isNewSessionMode = selection?.mode === 'new' || sessions.length === 0;
  const selectedSessionId =
    selection?.mode === 'existing' ? selection.sessionId : undefined;

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId),
    [sessions, selectedSessionId]
  );

  const selectSession = useCallback((sessionId: string) => {
    setSelection({ mode: 'existing', sessionId });
  }, []);

  const selectLatestSession = useCallback(() => {
    if (sessions.length > 0) {
      setSelection({ mode: 'existing', sessionId: sessions[0].id });
    }
  }, [sessions]);

  const startNewSession = useCallback(() => {
    setSelection({ mode: 'new' });
  }, []);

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
