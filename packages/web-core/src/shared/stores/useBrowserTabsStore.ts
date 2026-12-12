import { create } from 'zustand';
import type { BrowserTabDescriptor } from '@vibe/ui/components/ElectronBrowserView';

export type BrowserTabPreferredScreenSize =
  | 'desktop'
  | 'fluid'
  | 'mobile'
  | 'responsive';

export interface BrowserTabItem extends BrowserTabDescriptor {
  previewStarted?: number;
  backgrounded?: boolean;
  awaitingSignIn?: boolean;
  userTookOver?: boolean;
  preferredScreenSize?: BrowserTabPreferredScreenSize;
}

interface BrowserTabsState {
  tabsByWorkspace: Record<string, BrowserTabItem[]>;
  activeTabIdByWorkspace: Record<string, string>;
  ensureInitialTab: (workspaceId: string, initialUrl?: string) => string;
  createTab: (
    workspaceId: string,
    url?: string,
    opts?: {
      tabId?: string;
      activate?: boolean;
      agentControlled?: boolean;
      title?: string;
      preferredScreenSize?: BrowserTabPreferredScreenSize;
    }
  ) => string;
  openFromAgent: (
    workspaceId: string,
    url: string
  ) => { tabId: string; openedInBackground: boolean };
  closeTab: (workspaceId: string, tabId: string) => number;
  setActiveTab: (workspaceId: string, tabId: string) => void;
  updateTab: (
    workspaceId: string,
    tabId: string,
    patch: Partial<BrowserTabItem>
  ) => void;
}

function shortTitleForUrl(url: string): string {
  if (!url || url === 'about:blank') return 'Browser';
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('google.')) return 'Google';
    if (parsed.port) return `${parsed.hostname}:${parsed.port}`;
    return parsed.hostname || 'Browser';
  } catch {
    return url.slice(0, 24) || 'Browser';
  }
}

function makeTabId(): string {
  return `btab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export const useBrowserTabsStore = create<BrowserTabsState>((set, get) => ({
  tabsByWorkspace: {},
  activeTabIdByWorkspace: {},

  ensureInitialTab: (workspaceId, initialUrl = 'about:blank') => {
    const existing = get().tabsByWorkspace[workspaceId] ?? [];
    if (existing.length > 0) {
      const currentActive = get().activeTabIdByWorkspace[workspaceId];
      if (currentActive && existing.some((t) => t.id === currentActive)) {
        return currentActive;
      }
      const fallbackId = existing[0].id;
      set((s) => ({
        activeTabIdByWorkspace: {
          ...s.activeTabIdByWorkspace,
          [workspaceId]: fallbackId,
        },
      }));
      return fallbackId;
    }

    const id = makeTabId();
    const tab: BrowserTabItem = {
      id,
      initialUrl,
      url: initialUrl,
      title: shortTitleForUrl(initialUrl),
      isLoading: initialUrl !== 'about:blank',
      canGoBack: false,
      canGoForward: false,
      agentControlled: false,
    };
    set((s) => ({
      tabsByWorkspace: {
        ...s.tabsByWorkspace,
        [workspaceId]: [tab],
      },
      activeTabIdByWorkspace: {
        ...s.activeTabIdByWorkspace,
        [workspaceId]: id,
      },
    }));
    return id;
  },

  createTab: (workspaceId, url = 'about:blank', opts) => {
    const activate = opts?.activate ?? true;
    const id = opts?.tabId ?? makeTabId();
    const tab: BrowserTabItem = {
      id,
      initialUrl: url,
      url,
      title: opts?.title?.trim() || shortTitleForUrl(url),
      isLoading: url !== 'about:blank',
      canGoBack: false,
      canGoForward: false,
      agentControlled: opts?.agentControlled ?? false,
      preferredScreenSize: opts?.preferredScreenSize,
    };
    set((s) => {
      const current = s.tabsByWorkspace[workspaceId] ?? [];
      const currentActive = s.activeTabIdByWorkspace[workspaceId];
      return {
        tabsByWorkspace: {
          ...s.tabsByWorkspace,
          [workspaceId]: [...current, tab],
        },
        activeTabIdByWorkspace: {
          ...s.activeTabIdByWorkspace,
          [workspaceId]: activate || !currentActive ? id : currentActive,
        },
      };
    });
    return id;
  },

  openFromAgent: (workspaceId, url) => {
    const current = get().tabsByWorkspace[workspaceId] ?? [];
    const activeId = get().activeTabIdByWorkspace[workspaceId];
    const active = current.find((t) => t.id === activeId);

    // Foreground Tab Protection: if the user is reading a manual non-blank tab on a different URL,
    // reuse or spawn a background agent-controlled tab without stealing focus.
    const userIsViewingAnotherManualPage =
      active &&
      !active.agentControlled &&
      active.url &&
      active.url !== 'about:blank' &&
      active.url !== url;

    if (userIsViewingAnotherManualPage) {
      const existingAgentTab = current.find((t) => t.agentControlled);
      if (existingAgentTab) {
        const nextSeq = (existingAgentTab.navTarget?.seq ?? 0) + 1;
        set((s) => ({
          tabsByWorkspace: {
            ...s.tabsByWorkspace,
            [workspaceId]: (s.tabsByWorkspace[workspaceId] ?? []).map((t) =>
              t.id === existingAgentTab.id
                ? {
                    ...t,
                    url,
                    title: shortTitleForUrl(url),
                    agentControlled: true,
                    navTarget: { url, seq: nextSeq },
                  }
                : t
            ),
          },
        }));
        return { tabId: existingAgentTab.id, openedInBackground: true };
      }
      const bgId = get().createTab(workspaceId, url, {
        activate: false,
        agentControlled: true,
      });
      return { tabId: bgId, openedInBackground: true };
    }

    if (active) {
      const nextSeq = (active.navTarget?.seq ?? 0) + 1;
      set((s) => ({
        tabsByWorkspace: {
          ...s.tabsByWorkspace,
          [workspaceId]: (s.tabsByWorkspace[workspaceId] ?? []).map((t) =>
            t.id === active.id
              ? {
                  ...t,
                  url,
                  title: shortTitleForUrl(url),
                  agentControlled: true,
                  navTarget: { url, seq: nextSeq },
                }
              : t
          ),
        },
      }));
      return { tabId: active.id, openedInBackground: false };
    }

    const newId = get().createTab(workspaceId, url, {
      activate: true,
      agentControlled: true,
    });
    return { tabId: newId, openedInBackground: false };
  },

  closeTab: (workspaceId, tabId) => {
    const current = get().tabsByWorkspace[workspaceId] ?? [];
    const idx = current.findIndex((t) => t.id === tabId);
    if (idx === -1) return current.length;
    const nextTabs = current.filter((t) => t.id !== tabId);
    if (nextTabs.length && nextTabs.every((t) => t.backgrounded))
      nextTabs[0] = { ...nextTabs[0], backgrounded: false };
    const activeId = get().activeTabIdByWorkspace[workspaceId];
    let nextActive = activeId;
    if (activeId === tabId) {
      const neighbor = nextTabs[Math.max(0, idx - 1)];
      nextActive =
        (neighbor?.backgrounded
          ? nextTabs.find((t) => !t.backgrounded)
          : neighbor
        )?.id ?? '';
    }
    set((s) => ({
      tabsByWorkspace: {
        ...s.tabsByWorkspace,
        [workspaceId]: nextTabs,
      },
      activeTabIdByWorkspace: {
        ...s.activeTabIdByWorkspace,
        [workspaceId]: nextActive,
      },
    }));
    return nextTabs.length;
  },

  setActiveTab: (workspaceId, tabId) => {
    if (
      get().tabsByWorkspace[workspaceId]?.some(
        (t) => t.id === tabId && t.backgrounded
      )
    )
      get().updateTab(workspaceId, tabId, { backgrounded: false });
    set((s) => ({
      activeTabIdByWorkspace: {
        ...s.activeTabIdByWorkspace,
        [workspaceId]: tabId,
      },
    }));
  },

  updateTab: (workspaceId, tabId, patch) => {
    set((s) => {
      const current = s.tabsByWorkspace[workspaceId];
      if (!current) return s;
      return {
        tabsByWorkspace: {
          ...s.tabsByWorkspace,
          [workspaceId]: current.map((t) =>
            t.id === tabId ? { ...t, ...patch } : t
          ),
        },
      };
    });
  },
}));

// Only Electron navigates the dedicated tab. Register it at about:blank so
// the CDP host can apply emulation before the first request.
export function preparePreviewTab(
  workspaceId: string,
  tabId: string,
  projectKey: string,
  protectManual: boolean
) {
  const store = useBrowserTabsStore.getState();
  const tabs = store.tabsByWorkspace[workspaceId] ?? [];
  const existing = tabs.find((tab) => tab.id === tabId);
  const active = tabs.find(
    (tab) => tab.id === store.activeTabIdByWorkspace[workspaceId]
  );
  const activate = !(
    protectManual &&
    active &&
    !active.agentControlled &&
    active.url !== 'about:blank'
  );
  if (!existing)
    store.createTab(workspaceId, 'about:blank', {
      tabId,
      agentControlled: true,
      activate,
    });
  else if (activate) store.setActiveTab(workspaceId, tabId);
  useBrowserTabsStore.getState().updateTab(workspaceId, tabId, {
    projectKey,
    backgrounded: false,
    agentControlled: true,
    previewStarted: existing?.previewStarted ?? Date.now(),
  });
}

export function keepsPreviewAlive(tab: BrowserTabItem) {
  return !!(tab.previewStarted || tab.awaitingSignIn || tab.userTookOver);
}
