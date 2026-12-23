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
        if (event.crewLive && !isMobile) return;
      } else useBrowserTabsStore.getState().openFromAgent(id, event.url);
      if (isMobile) setMobileTab('preview');
      else ui.openAuxiliaryTab('preview', id);
    });
    return () => {
      off?.();
    };
  }, [previewWorkspace, isMobile, setMobileTab]);

  return keepPreview;
}
