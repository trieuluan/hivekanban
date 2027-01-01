// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { repoError } from '@/shared/hooks/useProjectRepoDetails';
import { TargetBranchPicker } from './TargetBranchPicker';

const { trackBranch, fetchBranches } = vi.hoisted(() => ({
  trackBranch: vi.fn(),
  fetchBranches: vi.fn(),
}));
vi.mock('@/shared/lib/api', () => ({
  repoApi: { trackBranch, fetchBranches },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('does not allow a remote ref as a local merge target', () => {
  const row = {
    missing: false,
    isGit: true,
    branches: [],
    remoteBranches: ['origin/dev'],
  };
  expect(repoError(row, 'origin/dev')).toBe('missing_branch');
  expect(repoError(row, '__direct__')).toBeNull();
  expect(repoError({ ...row, branches: ['dev'] }, 'dev')).toBeNull();
});

it('confirms remote creation, preserves selection on conflict and saves only the local name', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onChange = vi.fn();
  const onOptions = vi.fn();
  const click = async (selector: string, text: string) => {
    const element = Array.from(
      document.querySelectorAll<HTMLElement>(selector)
    ).find((e) => e.textContent === text);
    expect(element).toBeDefined();
    await act(async () => element!.click());
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <TargetBranchPicker
            path="/sample"
            name="sample"
            value="main"
            resetLabel="Inherit"
            options={{
              branches: ['main', 'vk/agent'],
              remoteBranches: ['upstream/feature/a'],
            }}
            onChange={onChange}
            onOptions={onOptions}
          />
        </QueryClientProvider>
      )
    );
    await click('[data-branch-picker]', 'main');
    expect(document.querySelectorAll('[cmdk-group]')).toHaveLength(3);
    fetchBranches.mockResolvedValueOnce([
      { name: 'main', is_remote: false },
      { name: 'upstream/feature/a', is_remote: true },
    ]);
    await click('button', 'branchPicker.fetch');
    expect(onOptions).toHaveBeenCalledWith({
      branches: ['main'],
      remoteBranches: ['upstream/feature/a'],
    });
    await click('[cmdk-item]', 'upstream/feature/a');
    expect(trackBranch).not.toHaveBeenCalled();
    await click('button', 'branchPicker.back');
    expect(onChange).not.toHaveBeenCalled();
    await click('[cmdk-item]', 'upstream/feature/a');
    trackBranch
      .mockRejectedValueOnce(new Error('conflict'))
      .mockResolvedValueOnce('feature/a');
    await click('button', 'branchPicker.track');
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'conflict'
    );
    expect(onChange).not.toHaveBeenCalled();
    await click('button', 'branchPicker.track');
    expect(trackBranch).toHaveBeenCalledWith(
      '/sample',
      'upstream/feature/a',
      undefined
    );
    expect(onChange).toHaveBeenCalledWith('feature/a');
    await click('[data-branch-picker]', 'main');
    await click('[cmdk-item]', 'Inherit');
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(onOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ branches: ['main', 'vk/agent', 'feature/a'] })
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.unstubAllGlobals();
  }
});
