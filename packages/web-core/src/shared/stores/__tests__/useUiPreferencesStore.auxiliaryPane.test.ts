import { describe, expect, it, beforeEach } from 'vitest';
import {
  RIGHT_MAIN_PANEL_MODES,
  useUiPreferencesStore,
} from '../useUiPreferencesStore';
import {
  preparePreviewTab,
  keepsPreviewAlive,
  useBrowserTabsStore,
} from '../useBrowserTabsStore';
import {
  openInWorkbench,
  useWorkbenchInspectorStore,
} from '../useWorkbenchInspectorStore';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('useUiPreferencesStore & useBrowserTabsStore', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'window', {
      value: {
        matchMedia: () => ({ matches: false }),
      },
      configurable: true,
      writable: true,
    });
    useBrowserTabsStore.setState({
      tabsByWorkspace: {},
      activeTabIdByWorkspace: {},
    });
  });

  it('keeps versioned mockups separate and returns to the Plan on close', () => {
    const ws = 'mockup-workspace';
    const store = useWorkbenchInspectorStore.getState;
    const plan = store().openInspectorTab(ws, {
      kind: 'artifact',
      path: 'plan.md',
      title: 'Plan',
      issueId: 'issue',
      isPlanDoc: true,
    });
    const open = (version: number) =>
      store().openInspectorTab(ws, {
        kind: 'plan_mockup',
        id: 'mock-' + version,
        issueId: 'issue',
        path: 'mockup.html',
        title: 'Mockup ' + version,
        mockup: {
          html: 'version ' + version,
          revision: 'r' + version,
          version,
          label: 'TEST',
          vi: true,
        },
      });
    open(1);
    const second = open(2);
    open(2);
    expect(
      store().tabsByWorkspace[ws].map((tab) => tab.mockup?.version)
    ).toEqual([undefined, 1, 2]);
    store().closeInspectorTab(ws, second);
    expect(store().activeTabIdByWorkspace[ws]).toBe(plan);
    expect(store().tabsByWorkspace[ws][1].mockup?.html).toBe('version 1');
    store().closeInspectorTab(ws, 'mock-1');
    store().closeInspectorTab(ws, plan);
  });

  it('defines all unified auxiliary pane modes including inspector', () => {
    expect(RIGHT_MAIN_PANEL_MODES).toEqual({
      CHANGES: 'changes',
      QA: 'qa',
      CREW: 'crew-live',
      LOGS: 'logs',
      PREVIEW: 'preview',
      ARTIFACTS: 'artifacts',
      INSPECTOR: 'inspector',
    });
  });

  it('defaults workspace to changes open tab', () => {
    const state = useUiPreferencesStore.getState();
    const wsState = state.getWorkspacePanelState('ws-default-test');
    expect(wsState.openTabs).toEqual(['changes']);
    expect(wsState.rightMainPanelMode).toBe('changes');
    expect(wsState.isLeftMainPanelVisible).toBe(true);
  });

  it('opens and closes dynamic tabs cleanly and collapses pane when last tab closes', () => {
    const wsId = 'ws-dynamic-tabs';
    const store = useUiPreferencesStore.getState();

    store.openAuxiliaryTab('preview', wsId);
    let ws = useUiPreferencesStore.getState().getWorkspacePanelState(wsId);
    expect(ws.openTabs).toEqual(['changes', 'preview']);
    expect(ws.rightMainPanelMode).toBe('preview');

    store.closeAuxiliaryTab('preview', wsId);
    ws = useUiPreferencesStore.getState().getWorkspacePanelState(wsId);
    expect(ws.openTabs).toEqual(['changes']);
    expect(ws.rightMainPanelMode).toBe('changes');

    store.closeAuxiliaryTab('changes', wsId);
    ws = useUiPreferencesStore.getState().getWorkspacePanelState(wsId);
    expect(ws.openTabs).toEqual([]);
    expect(ws.rightMainPanelMode).toBeNull();
    expect(ws.isLeftMainPanelVisible).toBe(true);
  });

  it('protects foreground manual browser tab when agent opens another URL', () => {
    const wsId = 'ws-browser-tabs';
    const store = useBrowserTabsStore.getState();

    const manualId = store.createTab(wsId, 'https://www.google.com', {
      activate: true,
      agentControlled: false,
    });

    const result = store.openFromAgent(wsId, 'http://localhost:3000/checkout');
    expect(result.openedInBackground).toBe(true);
    expect(result.tabId).not.toBe(manualId);

    const tabs = useBrowserTabsStore.getState().tabsByWorkspace[wsId];
    expect(tabs).toHaveLength(2);
    expect(useBrowserTabsStore.getState().activeTabIdByWorkspace[wsId]).toBe(
      manualId
    );
  });

  it('mounts one blank native target per workspace without navigating a manual tab', () => {
    const store = useBrowserTabsStore.getState();
    const manual = store.createTab('a', 'https://manual.test');
    preparePreviewTab('a', 'preview-p', 'p', true);
    preparePreviewTab('a', 'preview-p', 'p', true);
    preparePreviewTab('b', 'preview-p', 'p', false);
    const state = useBrowserTabsStore.getState();
    expect(state.tabsByWorkspace.a).toHaveLength(2);
    expect(state.activeTabIdByWorkspace.a).toBe(manual);
    expect(state.tabsByWorkspace.a[0].url).toBe('https://manual.test');
    expect(state.tabsByWorkspace.a[1]).toMatchObject({
      initialUrl: 'about:blank',
      projectKey: 'p',
    });
    expect(state.tabsByWorkspace.b).toHaveLength(1);
    expect(keepsPreviewAlive(state.tabsByWorkspace.a[1])).toBe(true);
    const idle = { ...state.tabsByWorkspace.a[1], previewStarted: undefined };
    expect(keepsPreviewAlive(idle)).toBe(false);
    expect(keepsPreviewAlive({ ...idle, awaitingSignIn: true })).toBe(true);
  });

  it('opens diff-first inspector tabs for modified files and code-only tabs cleanly', () => {
    const wsId = 'ws-inspector-test';
    useWorkbenchInspectorStore.setState({
      tabsByWorkspace: {},
      activeTabIdByWorkspace: {},
    });

    openInWorkbench(wsId, {
      type: 'file',
      path: 'packages/ui/src/components/PreviewBrowser.tsx',
      lineStart: 120,
      lineEnd: 128,
      hasDiff: true,
    });

    let tabs =
      useWorkbenchInspectorStore.getState().tabsByWorkspace[wsId] ?? [];
    expect(tabs.length).toBe(1);
    expect(tabs[0].codeSubMode).toBe('diff');
    expect(tabs[0].title).toBe('PreviewBrowser.tsx:120');
    expect(
      useUiPreferencesStore.getState().getWorkspacePanelState(wsId)
        .rightMainPanelMode
    ).toBe('inspector');

    openInWorkbench(wsId, {
      type: 'file',
      path: 'crates/server/src/routes/workspaces/files.rs',
      hasDiff: false,
    });
    tabs = useWorkbenchInspectorStore.getState().tabsByWorkspace[wsId] ?? [];
    expect(tabs.length).toBe(2);
    expect(tabs[1].codeSubMode).toBeUndefined();

    useWorkbenchInspectorStore.getState().closeInspectorTab(wsId, tabs[1].id);
    useWorkbenchInspectorStore.getState().closeInspectorTab(wsId, tabs[0].id);
    expect(
      useUiPreferencesStore.getState().getWorkspacePanelState(wsId)
        .rightMainPanelMode
    ).toBe('changes');
  });

  it('keeps inspector mode with Folder Explorer active when Direct Folder returns after closing last tab', () => {
    const wsId = 'ws-inspector-direct-close';
    useWorkbenchInspectorStore.setState({
      tabsByWorkspace: {},
      activeTabIdByWorkspace: {},
    });

    openInWorkbench(wsId, {
      type: 'file',
      path: 'README.md',
      hasDiff: false,
    });
    openInWorkbench(wsId, {
      type: 'file',
      path: 'shot.png',
      hasDiff: false,
    });

    let state = useWorkbenchInspectorStore.getState();
    const tabs = state.tabsByWorkspace[wsId] ?? [];
    expect(tabs.length).toBe(2);
    expect(state.activeTabIdByWorkspace[wsId]).toBe(tabs[1].id);

    state.closeInspectorTab(wsId, tabs[1].id);
    state = useWorkbenchInspectorStore.getState();
    expect(state.activeTabIdByWorkspace[wsId]).toBe(tabs[0].id);

    const remainingBeforeLast = state.tabsByWorkspace[wsId] ?? [];
    const closingLast =
      remainingBeforeLast.length === 1 &&
      remainingBeforeLast[0]?.id === tabs[0].id;
    expect(closingLast).toBe(true);

    state.closeInspectorTab(wsId, tabs[0].id);
    state.setActiveInspectorTab(wsId, '');

    expect(
      useWorkbenchInspectorStore.getState().activeTabIdByWorkspace[wsId]
    ).toBe('');
    expect(
      useUiPreferencesStore.getState().getWorkspacePanelState(wsId)
        .rightMainPanelMode
    ).toBe('inspector');
  });

  it('unifies inline plan and disk plan.md artifact into a single canonical plan tab', () => {
    const wsId = 'ws-unified-plan';
    useWorkbenchInspectorStore.setState({
      tabsByWorkspace: {},
      activeTabIdByWorkspace: {},
    });

    // 1. Inline plan opens first (ExitPlanMode)
    openInWorkbench(wsId, {
      type: 'plan',
      id: `plan-flow:sess-1`,
      title: 'FX4 plan',
      path: 'inline-plan-flow.md',
      sessionId: 'sess-1',
      inlineContent: '# Inline snapshot',
      planApprovalId: 'appr-1',
      planStatus: 'pending_approval',
    });

    let tabs =
      useWorkbenchInspectorStore.getState().tabsByWorkspace[wsId] ?? [];
    expect(tabs.length).toBe(1);
    expect(tabs[0].id).toBe(`plan:${wsId}`);
    expect(tabs[0].title).toBe('Kế hoạch');
    expect(tabs[0].planApprovalId).toBe('appr-1');

    // 2. Disk plan.md artifact opens afterwards -> merges into the same single tab
    openInWorkbench(wsId, {
      type: 'artifact',
      issueId: 'issue-1',
      path: `${wsId}/plan.md`,
      name: 'plan.md',
    });

    tabs = useWorkbenchInspectorStore.getState().tabsByWorkspace[wsId] ?? [];
    expect(tabs.length).toBe(1);
    expect(tabs[0].id).toBe(`plan:${wsId}`);
    expect(tabs[0].title).toBe('Kế hoạch');
    expect(tabs[0].path).toBe(`${wsId}/plan.md`);
    expect(tabs[0].planApprovalId).toBeUndefined();
    expect(tabs[0].inlineContent).toBe('# Inline snapshot');

    // 3. Subsequent inline plan click preserves real disk path & title 'Kế hoạch'
    openInWorkbench(wsId, {
      type: 'plan',
      id: `plan-flow:sess-1`,
      title: 'Kế hoạch',
      path: 'inline-plan-flow.md',
      sessionId: 'sess-1',
      inlineContent: '# Inline snapshot 2',
      planStatus: 'pending_approval',
    });

    tabs = useWorkbenchInspectorStore.getState().tabsByWorkspace[wsId] ?? [];
    expect(tabs.length).toBe(1);
    expect(tabs[0].id).toBe(`plan:${wsId}`);
    expect(tabs[0].title).toBe('Kế hoạch');
    expect(tabs[0].path).toBe(`${wsId}/plan.md`);
  });
});
