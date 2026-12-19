import { useEffect } from 'react';
import { getDesktopBridge } from '@/shared/lib/platform';
import { openInWorkbench } from '@/shared/stores/useWorkbenchInspectorStore';
import { requestNotificationSession } from '@/shared/hooks/useWorkspaceSessions';
import { kanbanApi } from '@/shared/lib/api';
import {
  getPlanWorkflowMeta,
  isPlanArtifactPath,
} from '@/shared/lib/planWorkflow';
import { router } from '@web/app/router';

// Construct only typed, internal routes. Never navigate to a payload URL.
export function useDesktopNotificationNavigation() {
  useEffect(
    () =>
      getDesktopBridge()?.onClassicRoute?.((route) => {
        const url = new URL(route, window.location.origin);
        if (
          url.origin === window.location.origin &&
          !url.pathname.startsWith('//')
        ) {
          router.history.push(url.pathname + url.search + url.hash);
        }
      }),
    []
  );
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    let current: string | null = null;
    const off = bridge.onNotificationClicked(
      async ({ id, kind, project, issue, workspace, session }) => {
        if (current === id) return;
        current = id;
        try {
          if (
            workspace &&
            (kind === 'git' || kind === 'plan' || session || !project || !issue)
          ) {
            await router.navigate({
              to: '/workspaces/$workspaceId',
              params: { workspaceId: workspace },
            });
            if (current === id && session)
              requestNotificationSession(workspace, session);
            if (current === id && kind === 'plan' && issue) {
              const card = await kanbanApi.getIssue(issue);
              const plan = getPlanWorkflowMeta(card.extension_metadata);
              if (
                current !== id ||
                card.project_id !== project ||
                plan?.status !== 'awaiting_approval'
              )
                return;
              const path = plan.plan_path ?? 'plan.md';
              openInWorkbench(workspace, {
                type: 'plan',
                issueId: issue,
                path: isPlanArtifactPath(path) ? path : 'plan.md',
              });
            }
          } else if (project && issue) {
            await router.navigate({
              to: '/projects/$projectId/issues/$issueId',
              params: { projectId: project, issueId: issue },
            });
          }
        } catch (error) {
          console.warn('Could not open notification target', error);
        } finally {
          if (current === id) {
            bridge.notificationHandled(id);
            current = null;
          }
        }
      }
    );
    return () => {
      current = null;
      off();
    };
  }, []);
}
