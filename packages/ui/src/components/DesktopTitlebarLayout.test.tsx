import type { ProjectTasksData } from './outliner/types';
import { createRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuxiliaryPaneHeader } from './AuxiliaryPaneHeader';
import { DesktopSidebarHeader } from './DesktopSidebarHeader';
import { DesktopTitlebar } from './DesktopTitlebar';
import { ElectronBrowserView } from './ElectronBrowserView';
import { PreviewBrowser } from './PreviewBrowser';
import { SidebarProjectCards } from './SidebarProjectCards';

afterEach(cleanup);

describe('DesktopSidebarHeader', () => {
  it('renders macOS clearance, Hide Sidebar, right-aligned Back/Forward, and drag region', () => {
    const onToggleSidebar = vi.fn();
    const onGoBack = vi.fn();
    const onGoForward = vi.fn();

    const { container } = render(
      <DesktopSidebarHeader
        isMacWindowed
        isSidebarOpen
        onToggleSidebar={onToggleSidebar}
        sidebarShortcut="⌘B"
        canGoBack
        canGoForward={false}
        onGoBack={onGoBack}
        onGoForward={onGoForward}
      />
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.hasAttribute('data-desktop-drag-region')).toBe(true);
    expect(root.className).toContain('h-[40px]');
    expect(root.className).toContain('pl-[80px]');

    const toggleBtn = screen.getByRole('button', { name: 'Hide Sidebar' });
    fireEvent.click(toggleBtn);
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);

    const backBtn = screen.getByRole('button', { name: 'Back' });
    const forwardBtn = screen.getByRole('button', { name: 'Forward' });
    expect((backBtn.parentElement as HTMLElement).className).toContain(
      'ml-auto'
    );
    expect((forwardBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(backBtn);
    expect(onGoBack).toHaveBeenCalledTimes(1);
  });
});

describe('DesktopTitlebar', () => {
  const baseProps = {
    brand: <span>HIVE KANBAN</span>,
    isMacWindowed: true,
    isSidebarOpen: true,
    onToggleSidebar: vi.fn(),
    canGoBack: true,
    canGoForward: false,
    onGoBack: vi.fn(),
    onGoForward: vi.fn(),
    onReload: vi.fn(),
    onOpenCommandBar: vi.fn(),
  };

  it('omits sidebar toggle, Back/Forward, and short divider when hideNavigationCluster is true', () => {
    render(<DesktopTitlebar {...baseProps} hideNavigationCluster />);

    expect(screen.getByText('HIVE KANBAN')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide Sidebar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Forward' })).toBeNull();
  });

  it('renders Show Sidebar and history navigation when hideNavigationCluster is false', () => {
    render(
      <DesktopTitlebar
        {...baseProps}
        isSidebarOpen={false}
        hideNavigationCluster={false}
      />
    );

    expect(screen.getByRole('button', { name: 'Show Sidebar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Forward' })).toBeTruthy();
  });
});

describe('AuxiliaryPaneHeader', () => {
  it('renders a 40px draggable header, unclipped add-tab launcher menu, and traffic-light clearance when maximized with sidebar collapsed', () => {
    const onToggleLeftSidebar = vi.fn();

    const { container } = render(
      <AuxiliaryPaneHeader
        openTabs={['preview', 'changes']}
        activeMode="preview"
        onSelectMode={vi.fn()}
        onOpenTab={vi.fn()}
        onCloseTab={vi.fn()}
        isMaximized
        onToggleMaximize={vi.fn()}
        onClose={vi.fn()}
        isDesktopDragEnabled
        showTrafficLightClearance
        onToggleLeftSidebar={onToggleLeftSidebar}
        leftSidebarShortcut="⌘B"
      />
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.hasAttribute('data-desktop-drag-region')).toBe(true);
    expect(root.className).toContain('h-[40px]');
    expect(root.className).toContain('pl-[80px]');

    const showSidebarBtn = screen.getByRole('button', { name: 'Show Sidebar' });
    fireEvent.click(showSidebarBtn);
    expect(onToggleLeftSidebar).toHaveBeenCalledTimes(1);

    const addTabBtn = screen.getByTestId('aux-add-tab');
    fireEvent.click(addTabBtn);
    expect(
      screen.getByRole('menu', { name: 'Open workbench tab' })
    ).toBeTruthy();
  });

  it('renders dynamic inspectorTabs cleanly and invokes select/close handlers', () => {
    const onSelectMode = vi.fn();
    const onSelectInspectorTab = vi.fn();
    const onCloseInspectorTab = vi.fn();

    render(
      <AuxiliaryPaneHeader
        openTabs={['changes', 'inspector']}
        activeMode="inspector"
        onSelectMode={onSelectMode}
        onOpenTab={vi.fn()}
        onCloseTab={vi.fn()}
        inspectorTabs={[
          { id: 'tab-doc', title: 'audit.md', iconKind: 'doc' },
          { id: 'tab-code', title: 'PreviewBrowser.tsx:120', iconKind: 'code' },
        ]}
        activeInspectorTabId="tab-code"
        onSelectInspectorTab={onSelectInspectorTab}
        onCloseInspectorTab={onCloseInspectorTab}
        isMaximized={false}
        onToggleMaximize={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const docTab = screen.getByTestId('aux-inspector-tab-tab-doc');
    const codeTab = screen.getByTestId('aux-inspector-tab-tab-code');
    expect(docTab.getAttribute('aria-selected')).toBe('false');
    expect(codeTab.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(docTab);
    expect(onSelectMode).toHaveBeenCalledWith('inspector');
    expect(onSelectInspectorTab).toHaveBeenCalledWith('tab-doc');

    fireEvent.click(screen.getByTestId('aux-close-inspector-tab-code'));
    expect(onCloseInspectorTab).toHaveBeenCalledWith('tab-code');
  });

  it('keeps gitPill compact and reveals full branch and approve actions on hover', () => {
    const onApproveNoCode = vi.fn();
    const { rerender } = render(
      <AuxiliaryPaneHeader
        openTabs={['changes']}
        activeMode="changes"
        onSelectMode={vi.fn()}
        onOpenTab={vi.fn()}
        onCloseTab={vi.fn()}
        gitPill={{
          branchName: 'vk/mobi-9',
          status: 'needs_approval',
          isTaskCompletionMode: true,
          approveLabel: 'Hoàn thành thẻ',
          approveTitle: 'Duyệt nghiệm thu không cần diff',
          onApprove: onApproveNoCode,
          onOpenGit: vi.fn(),
        }}
        isMaximized={false}
        onToggleMaximize={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByText('vk/mobi-9')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hoàn thành thẻ' })).toBeNull();

    fireEvent.mouseEnter(screen.getByTestId('aux-git-pill-container'));

    expect(screen.getByText('vk/mobi-9')).toBeTruthy();
    const noCodeBtn = screen.getByRole('button', {
      name: 'Hoàn thành thẻ',
    });
    expect(noCodeBtn.getAttribute('title')).toBe(
      'Duyệt nghiệm thu không cần diff'
    );
    fireEvent.click(noCodeBtn);
    expect(onApproveNoCode).toHaveBeenCalledTimes(1);

    rerender(
      <AuxiliaryPaneHeader
        openTabs={['changes']}
        activeMode="changes"
        onSelectMode={vi.fn()}
        onOpenTab={vi.fn()}
        onCloseTab={vi.fn()}
        gitPill={{
          branchName: 'vk/code-fix',
          status: 'needs_approval',
          onApprove: vi.fn(),
          onOpenGit: vi.fn(),
        }}
        isMaximized={false}
        onToggleMaximize={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('vk/code-fix')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('scrolls the overflowing tablist to reveal newly activated inspector tab and respects folder explorer state', async () => {
    const initialTabs = [
      { id: 't1', title: 'README.md', iconKind: 'doc' as const },
      { id: 't2', title: 'app.ts', iconKind: 'code' as const },
    ];
    const nextTabs = [
      ...initialTabs,
      { id: 't3', title: 'shot.png', iconKind: 'image' as const },
    ];

    const { rerender } = render(
      <AuxiliaryPaneHeader
        openTabs={['inspector']}
        activeMode="inspector"
        inspectorTabs={initialTabs}
        activeInspectorTabId="t1"
        showFolderExplorerTab
        isFolderExplorerActive={false}
        onSelectFolderExplorer={vi.fn()}
        onSelectMode={vi.fn()}
        onOpenTab={vi.fn()}
        onCloseTab={vi.fn()}
        isMaximized={false}
        onToggleMaximize={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const tabList = screen.getByRole('tablist', {
      name: 'Workspace auxiliary tabs',
    });
    const scrollToSpy = vi.fn();
    tabList.scrollTo = scrollToSpy;
    vi.spyOn(tabList, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 400,
      width: 300,
      top: 0,
      bottom: 40,
      height: 40,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });

    rerender(
      <AuxiliaryPaneHeader
        openTabs={['inspector']}
        activeMode="inspector"
        inspectorTabs={nextTabs}
        activeInspectorTabId="t3"
        showFolderExplorerTab
        isFolderExplorerActive={false}
        onSelectFolderExplorer={vi.fn()}
        onSelectMode={vi.fn()}
        onOpenTab={vi.fn()}
        onCloseTab={vi.fn()}
        isMaximized={false}
        onToggleMaximize={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const activeWrapper = screen
      .getByTestId('aux-inspector-tab-t3')
      .closest('[data-active-tab="true"]') as HTMLElement;
    expect(activeWrapper).toBeTruthy();

    vi.spyOn(activeWrapper, 'getBoundingClientRect').mockReturnValue({
      left: 380,
      right: 510,
      width: 130,
      top: 0,
      bottom: 40,
      height: 40,
      x: 380,
      y: 0,
      toJSON: () => ({}),
    });

    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => resolve());
    });

    expect(scrollToSpy).toHaveBeenCalledWith({
      left: 118,
      behavior: 'smooth',
    });

    rerender(
      <AuxiliaryPaneHeader
        openTabs={['inspector']}
        activeMode="inspector"
        inspectorTabs={nextTabs}
        activeInspectorTabId=""
        showFolderExplorerTab
        isFolderExplorerActive
        onSelectFolderExplorer={vi.fn()}
        onSelectMode={vi.fn()}
        onOpenTab={vi.fn()}
        onCloseTab={vi.fn()}
        isMaximized={false}
        onToggleMaximize={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(
      screen
        .getByTestId('aux-tab-folder-explorer')
        .getAttribute('data-active-tab')
    ).toBe('true');
    expect(
      screen
        .getByTestId('aux-inspector-tab-t1')
        .closest('[data-active-tab="true"]')
    ).toBeNull();
  });
});

describe('SidebarProjectCards accordion transitions', () => {
  it('toggles rotate-90 chevron and aria-hidden grid accordion smoothly on expand/collapse', () => {
    const createdAt = '2026-01-01T00:00:00Z';
    const tasksByProject = new Map<string, ProjectTasksData>([
      [
        'proj-1',
        {
          statuses: [
            {
              id: 'st-1',
              project_id: 'proj-1',
              name: 'Todo',
              is_terminal: false,
              color: '#888888',
              sort_order: 0,
              hidden: false,
              created_at: createdAt,
            },
          ],
          issues: [
            {
              id: 'iss-1',
              simple_id: 'HD-1',
              title: 'Smooth UI animations',
              project_id: 'proj-1',
              issue_number: 1,
              description: null,
              priority: null,
              start_date: null,
              target_date: null,
              completed_at: null,
              sort_order: 0,
              parent_issue_sort_order: null,
              extension_metadata: {},
              created_at: createdAt,
              updated_at: createdAt,
              status_id: 'st-1',
              parent_issue_id: null,
            },
          ],
        },
      ],
    ]);

    render(
      <SidebarProjectCards
        projects={[
          {
            id: 'proj-1',
            name: 'HiveKanban',
            sortOrder: 0,
            color: '#ff884a',
            parentId: null,
          },
        ]}
        activeProjectId={null}
        workspaces={[]}
        membership={new Map()}
        activeWorkspaceId={null}
        tasksByProject={tasksByProject}
        onSelectWorkspace={vi.fn()}
      />
    );

    const toggleBtn = screen.getByRole('button', {
      name: 'Thu gọn / mở rộng',
    });
    const chevron = toggleBtn.querySelector('svg');
    const issueRow = screen.getByText('HD-1 · Smooth UI animations');
    const accordionWrapper = issueRow.closest('[aria-hidden]') as HTMLElement;

    expect(chevron?.getAttribute('class')).not.toContain('rotate-90');
    expect(accordionWrapper.getAttribute('aria-hidden')).toBe('true');

    fireEvent.click(toggleBtn);
    expect(chevron?.getAttribute('class')).toContain('rotate-90');
    expect(accordionWrapper.getAttribute('aria-hidden')).toBe('false');
  });
});

describe('PreviewBrowser and ElectronBrowserView virtual desktop 1280px mode', () => {
  it('scales webview surface to 1280px while scaling agentCursor and keeping Floating Pill outside scaler', () => {
    render(
      <ElectronBrowserView
        workspaceId="ws-1"
        projectKey="proj-1"
        tabs={[
          {
            id: 'tab-1',
            initialUrl: 'https://example.com',
            url: 'https://example.com',
            title: 'Example',
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ]}
        activeTabId="tab-1"
        onTabUpdate={vi.fn()}
        desktopViewport={{ width: 1280, height: 1200, scale: 0.5 }}
        agentCursor={{
          x: 600,
          y: 400,
          label: 'Click @e1',
          timestamp: Date.now(),
          tabId: 'tab-1',
        }}
        agentActive
        onToggleTakeOver={vi.fn()}
      />
    );

    const scaler = screen.getByTestId('browser-surface-scaler');
    expect(scaler.style.width).toBe('1280px');
    expect(scaler.style.height).toBe('1200px');
    expect(scaler.style.transform).toBe('scale(0.5)');

    const cursorLabel = screen.getByText('Click @e1');
    const cursorContainer = cursorLabel.closest(
      '.pointer-events-none'
    ) as HTMLElement;
    expect(cursorContainer.style.left).toBe('300px');
    expect(cursorContainer.style.top).toBe('200px');
    expect(scaler.contains(cursorContainer)).toBe(false);

    const pillText = screen.getByText('Agent đang thao tác qua CDP...');
    expect(scaler.contains(pillText)).toBe(false);
  });

  it('shows auto-fit percentage in Desktop mode and lets user switch to Fluid (100%)', () => {
    const onScreenSizeChange = vi.fn();

    render(
      <PreviewBrowser
        url="https://example.com"
        urlInputValue="https://example.com"
        urlInputRef={createRef<HTMLInputElement>()}
        onUrlInputChange={vi.fn()}
        onUrlSubmit={vi.fn()}
        onOpenInNewTab={vi.fn()}
        onRefresh={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
        isStarting={false}
        isStopping={false}
        isServerRunning={false}
        screenSize="desktop"
        localDimensions={{ width: 800, height: 600 }}
        onScreenSizeChange={onScreenSizeChange}
        onResizeStart={() => vi.fn()}
        containerRef={createRef<HTMLDivElement>()}
        repos={[]}
        handleEditDevScript={vi.fn()}
        mobileScale={1}
        desktopScale={0.5}
        navigation={null}
        onNavigateBack={vi.fn()}
        onNavigateForward={vi.fn()}
        browserSlot={<div>Slot</div>}
      />
    );

    const viewportBtn = screen.getByRole('button', {
      name: 'Viewport & Dev Server',
    });
    expect(viewportBtn.textContent).toContain('50%');

    fireEvent.click(viewportBtn);
    expect(screen.getByText('Auto-fit: 1280px (50%)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Fluid (100%)' }));
    expect(onScreenSizeChange).toHaveBeenCalledWith('fluid');
  });

  it('shows real container dimensions when Fluid (100%) is active', () => {
    render(
      <PreviewBrowser
        url="https://example.com"
        urlInputValue="https://example.com"
        urlInputRef={createRef<HTMLInputElement>()}
        onUrlInputChange={vi.fn()}
        onUrlSubmit={vi.fn()}
        onOpenInNewTab={vi.fn()}
        onRefresh={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
        isStarting={false}
        isStopping={false}
        isServerRunning={false}
        screenSize="fluid"
        localDimensions={{ width: 800, height: 600 }}
        onScreenSizeChange={vi.fn()}
        onResizeStart={() => vi.fn()}
        containerRef={createRef<HTMLDivElement>()}
        repos={[]}
        handleEditDevScript={vi.fn()}
        mobileScale={1}
        containerSize={{ width: 680, height: 740 }}
        navigation={null}
        onNavigateBack={vi.fn()}
        onNavigateForward={vi.fn()}
        browserSlot={<div>Slot</div>}
      />
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Viewport & Dev Server' })
    );
    expect(
      screen.getByText('Khung thật: 680×740px (100% · cuộn ngang nếu tràn)')
    ).toBeTruthy();
  });

  it('keeps popover open when selecting Custom and supports Width/Height inputs, presets, swap, and scaled frame', () => {
    const onScreenSizeChange = vi.fn();
    const onResponsiveDimensionsChange = vi.fn();

    const baseProps = {
      url: 'https://example.com',
      urlInputValue: 'https://example.com',
      urlInputRef: createRef<HTMLInputElement>(),
      onUrlInputChange: vi.fn(),
      onUrlSubmit: vi.fn(),
      onOpenInNewTab: vi.fn(),
      onRefresh: vi.fn(),
      onStart: vi.fn(),
      onStop: vi.fn(),
      isStarting: false,
      isStopping: false,
      isServerRunning: false,
      localDimensions: { width: 1000, height: 800 },
      onScreenSizeChange,
      onResponsiveDimensionsChange,
      onResizeStart: () => vi.fn(),
      containerRef: createRef<HTMLDivElement>(),
      repos: [],
      handleEditDevScript: vi.fn(),
      mobileScale: 1,
      navigation: null,
      onNavigateBack: vi.fn(),
      onNavigateForward: vi.fn(),
      browserSlot: <div>Slot</div>,
    };

    const { rerender } = render(
      <PreviewBrowser {...baseProps} screenSize="desktop" desktopScale={0.5} />
    );

    const viewportBtn = screen.getByRole('button', {
      name: 'Viewport & Dev Server',
    });
    fireEvent.click(viewportBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));

    expect(onScreenSizeChange).toHaveBeenCalledWith('responsive');
    // Popover should stay open after clicking Custom
    expect(screen.getByText('Kích thước hiển thị')).toBeTruthy();

    rerender(
      <PreviewBrowser
        {...baseProps}
        screenSize="responsive"
        responsiveScale={0.5}
      />
    );

    expect(viewportBtn.textContent).toContain('1000×800 (50%)');
    const frame = screen.getByTestId('custom-viewport-frame');
    expect(frame.style.width).toBe('500px');
    expect(frame.style.height).toBe('400px');
    expect(frame.className).toContain('shrink-0');

    const widthInput = screen.getByLabelText(
      'Chiều rộng Custom'
    ) as HTMLInputElement;
    const heightInput = screen.getByLabelText(
      'Chiều cao Custom'
    ) as HTMLInputElement;
    expect(widthInput.value).toBe('1000');
    expect(heightInput.value).toBe('800');

    fireEvent.change(widthInput, { target: { value: '1280' } });
    fireEvent.keyDown(widthInput, { key: 'Enter' });
    expect(onResponsiveDimensionsChange).toHaveBeenCalledWith({
      width: 1280,
      height: 800,
    });

    fireEvent.click(screen.getByRole('button', { name: '768×1024' }));
    expect(onResponsiveDimensionsChange).toHaveBeenCalledWith({
      width: 768,
      height: 1024,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Xoay ngang dọc' }));
    expect(onResponsiveDimensionsChange).toHaveBeenCalledWith({
      width: 800,
      height: 1000,
    });
  });
});
