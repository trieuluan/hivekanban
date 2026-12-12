import { useEffect } from 'react';
import { getDesktopBridge } from '@vibe/ui/lib/platform';
import { useUiPreferencesStore } from '@/shared/stores/useUiPreferencesStore';
import {
  useBrowserTabsStore,
  preparePreviewTab,
  keepsPreviewAlive,
} from '@/shared/stores/useBrowserTabsStore';

export function useManagedPreview(
  previewWorkspace: string | undefined,
  isMobile: boolean,
  setMobileTab: (tab: 'preview') => void
) {
  const keepPreview = useBrowserTabsStore(
    (s) =>
      !!previewWorkspace &&
      !!s.tabsByWorkspace[previewWorkspace]?.some(keepsPreviewAlive)
  );
  // The Preview subtree may not exist when the MCP open request arrives.
  useEffect(() => {
    if (!previewWorkspace) return;
    const id = previewWorkspace;
    const off = getDesktopBridge()?.onBrowserCommand((event) => {
      if (
        event.workspaceId !== id ||
        event.type !== 'open_tab' ||
        !event.agentControlled
      )
        return;
      const ui = useUiPreferencesStore.getState();
      const visible =
        ui.getWorkspacePanelState(id).rightMainPanelMode === 'preview';
      if (event.tabId && event.projectKey) {
        const existing = useBrowserTabsStore
          .getState()
          .tabsByWorkspace[id]?.find((t) => t.id === event.tabId);
        if (
          existing &&
          keepsPreviewAlive(existing) &&
          (existing.backgrounded || !visible)
        )
          return;
        preparePreviewTab(id, event.tabId, event.projectKey, visible);
      } else useBrowserTabsStore.getState().openFromAgent(id, event.url);
      if (isMobile) setMobileTab('preview');
      else ui.openAuxiliaryTab('preview', id);
    });
    return () => {
      off?.();
    };
  }, [previewWorkspace, isMobile, setMobileTab]);

  useEffect(() => {
    if (!previewWorkspace) return;
    const id = previewWorkspace;
    return () => {
      // Leaving the workspace destroys its webviews. A new workspace must not
      // inherit the previous target's running or owner-control indicators.
      const store = useBrowserTabsStore.getState();
      for (const tab of store.tabsByWorkspace[id] ?? []) {
        if (tab.projectKey || tab.backgrounded) store.closeTab(id, tab.id);
        else if (keepsPreviewAlive(tab))
          store.updateTab(id, tab.id, {
            previewStarted: undefined,
            userTookOver: false,
            agentControlled: false,
            awaitingSignIn: false,
          });
      }
    };
  }, [previewWorkspace]);
  return keepPreview;
}
