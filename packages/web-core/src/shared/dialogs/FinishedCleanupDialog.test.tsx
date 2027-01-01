// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { FinishedCleanupDialog } from './FinishedCleanupDialog';

const { cleanup, confirm, request, inspect, stop } = vi.hoisted(() => ({
  cleanup: vi.fn(),
  inspect: vi.fn(),
  stop: vi.fn(),
  confirm: vi.fn(),
  request: vi.fn(),
}));
vi.mock('@/shared/hooks/useOperations', () => ({
  useOperationsNavigation: () => vi.fn(),
  request,
}));
vi.mock('@/shared/lib/api', () => ({
  workspacesApi: {
    cleanupFinished: cleanup,
    cleanupProcesses: inspect,
    stopCleanupProcess: stop,
  },
}));
vi.mock('@vibe/ui/components/ConfirmDialog', () => ({
  ConfirmDialog: { show: confirm },
}));
vi.mock('@ebay/nice-modal-react', () => ({
  create: (component: unknown) => component,
  useModal: () => ({ visible: true }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@vibe/ui/components/KeyboardDialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: 'h2',
  DialogDescription: 'p',
}));

it('requires confirmation, preserves review on cancel and counts only verified deletions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient();
  const el = document.createElement('div');
  const root = createRoot(el);
  const rows = ['ready', 'ready', 'external', 'timeout', 'scanBusy'].map(
    (reason, i) => ({
      issue_key: 'TEST-' + i,
      workspace_id: String(i),
      status: 'Done',
      branch: 'branch-' + i,
      size_kib: 1024,
      managed_servers: 0,
      reason,
      holders: i === 2 ? [[123, 'editor']] : [],
    })
  );
  const scan = Promise.withResolvers<unknown>();
  const deletion = Promise.withResolvers<unknown>();
  cleanup
    .mockReturnValueOnce(scan.promise)
    .mockReturnValueOnce(deletion.promise);
  const indicator = () => el.querySelector('.animate-compact-indeterminate');
  confirm.mockResolvedValueOnce('canceled').mockResolvedValueOnce('confirmed');
  const click = async (name: string) => {
    const btn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(name)
    );
    expect(btn).toBeDefined();
    await act(async () => {
      btn!.click();
    });
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <FinishedCleanupDialog projectId="test" projectName="Example" />
        </QueryClientProvider>
      )
    );
    expect(el.textContent).toContain('cleanup.loading');
    expect(indicator()).toBeTruthy();
    await act(async () => {
      scan.resolve({ details: rows });
      await scan.promise;
    });
    // React Query may schedule its notification after the scan promise resolves.
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(indicator()).toBeNull();
    });
    expect(cleanup).toHaveBeenCalledWith(
      expect.objectContaining({ dry_run: true })
    );
    await click('TEST-2');
    await click('cleanup.next');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'destructive' })
    );
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('editor');
    expect(el.textContent).toContain('cleanup.groups.timeout');
    expect(el.textContent).toContain('cleanup.groups.scanBusy');
    expect(el.textContent).toContain('2 MiB');
    await click('cleanup.next');
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(cleanup).toHaveBeenLastCalledWith({
      project_id: 'test',
      workspace_ids: ['0', '1'],
      dry_run: false,
      details: true,
    });
    expect(el.textContent).toContain('cleanup.cleaning');
    expect(indicator()).toBeTruthy();
    await act(async () => {
      deletion.resolve({
        details: [{ ...rows[0], reason: 'deleted', size_kib: null }],
      });
    });
    expect(indicator()).toBeNull();
    expect(el.textContent).toContain('cleanup.groups.changed');
    expect(el.textContent).toContain('1 MiB');
    expect(el.textContent).not.toContain('cleanup.next');
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('only submits reviewed MCP tickets and refreshes the preview without deleting workspaces', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient();
  const el = document.createElement('div');
  const root = createRoot(el);
  const row = {
    workspace_id: 'ws',
    issue_key: 'TEST-1',
    reason: 'codemap',
    status: 'Done',
    branch: 'test',
    holders: [
      [12, 'CodeMap MCP'],
      [13, 'CodeMap MCP'],
      [14, 'CodeMap MCP'],
      [15, 'CodeMap MCP'],
    ],
    managed_servers: 0,
    size_kib: null,
  };
  cleanup
    .mockReset()
    .mockResolvedValueOnce({ details: [row] })
    .mockResolvedValue({ details: [{ ...row, reason: 'ready', holders: [] }] });
  confirm
    .mockReset()
    .mockResolvedValueOnce('canceled')
    .mockResolvedValueOnce('confirmed');
  const group = {
    workspace: 'ws',
    state: 'idle',
    launcher: 12,
    child: 13,
    ticket: 'allowed',
    issue: 'TEST-1',
  };
  request
    .mockResolvedValueOnce({
      supported: true,
      groups: [
        group,
        {
          ...group,
          launcher: 14,
          child: 15,
          state: 'active',
          ticket: 'protected',
        },
        { ...group, workspace: 'elsewhere', ticket: 'outside' },
      ],
    })
    .mockResolvedValueOnce({ stopped: 1, skipped: 0 })
    .mockResolvedValue({ supported: true, groups: [] });
  const settle = async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  };
  const click = async () => {
    const b = [...el.querySelectorAll('button')].find(
      (x) => x.textContent === 'mcp.bulk'
    );
    expect(b).toBeDefined();
    await act(async () => {
      b!.click();
    });
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <FinishedCleanupDialog projectId="test" />
        </QueryClientProvider>
      )
    );
    await settle();
    await settle();
    await click();
    expect(request).toHaveBeenCalledTimes(1);
    await click();
    await settle();
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'destructive', title: 'mcp.confirm' })
    );
    expect(request).toHaveBeenCalledWith(
      'resources/mcp/stop',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ tickets: ['allowed'] }),
      })
    );
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(cleanup.mock.calls.every(([args]) => args.dry_run)).toBe(true);
    expect(el.textContent).toContain('cleanup.next');
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('only offers a verified group, confirms a single ticket and rescans without deleting', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient();
  const el = document.createElement('div');
  const root = createRoot(el);
  const row = {
    issue_key: 'HIVE-110',
    workspace_id: 'ws',
    branch: 'qa',
    status: 'Done',
    managed_servers: 0,
    reason: 'external',
    holders: [
      [54, 'zsh'],
      [55, 'sleep'],
      [56, 'editor'],
    ],
  };
  cleanup
    .mockReset()
    .mockResolvedValueOnce({ details: [row] })
    .mockResolvedValue({ details: [{ ...row, reason: 'ready', holders: [] }] });
  inspect.mockResolvedValue({
    supported: true,
    items: [
      {
        name: 'zsh',
        pid: 54,
        group: 54,
        started: 0,
        ticket: 'one',
        command: 'zsh -c …',
      },
      { name: 'sleep', pid: 55, group: 54, started: 0 },
      { name: 'editor', pid: 56, group: 56, started: 0 },
    ],
  });
  confirm
    .mockReset()
    .mockResolvedValueOnce('canceled')
    .mockResolvedValueOnce('confirmed');
  stop.mockResolvedValue({ stopped: true });
  const click = async (label: string) => {
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      expect(el.textContent).toContain(label);
    });
    await act(async () => {
      [...el.querySelectorAll('button')]
        .find((b) => b.textContent?.includes(label))!
        .click();
    });
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <FinishedCleanupDialog projectId="test" />
        </QueryClientProvider>
      )
    );
    await click('HIVE-110');
    await click('cleanup.inspect');
    await click('cleanup.stopProcess');
    expect(stop).not.toHaveBeenCalled();
    if (el.textContent?.includes('cleanup.inspect'))
      await click('cleanup.inspect');
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      expect(el.textContent).toContain('cleanup.protected');
    });
    expect(
      [...el.querySelectorAll('button')].filter(
        (b) => b.textContent === 'cleanup.stopProcess'
      )
    ).toHaveLength(1);
    await click('cleanup.stopProcess');
    expect(stop).toHaveBeenCalledExactlyOnceWith('ws', 'one');
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(cleanup.mock.calls.every(([arg]) => arg.dry_run)).toBe(true);
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
