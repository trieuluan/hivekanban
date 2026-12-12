import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GitPanel } from './GitPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'git.states.push' ? 'Push' : key),
  }),
}));
afterEach(cleanup);

const base = {
  id: 'a',
  name: 'alpha',
  targetBranch: 'main',
  commitsAhead: 2,
  commitsBehind: 1,
};
it('locks both push controls and merge until revision approval', () => {
  const push = vi.fn();
  const view = (locked: boolean) => (
    <GitPanel
      workingBranchName="feature"
      onWorkingBranchNameChange={vi.fn()}
      onPushClick={push}
      repos={[
        {
          ...base,
          actionsLocked: locked,
          showPushButton: true,
          prNumber: 4,
          prStatus: 'open',
        },
      ]}
    />
  );
  const { rerender } = render(view(true));
  const controls = screen.getAllByRole('button', { name: 'Push' });
  expect(controls).toHaveLength(2);
  for (const button of [
    ...controls,
    screen.getByRole('button', { name: 'Merge' }),
  ]) {
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
  }
  expect(push).not.toHaveBeenCalled();
  rerender(view(false));
  fireEvent.click(controls[0]);
  expect(push).toHaveBeenCalledWith('a');
});
it('expands individual repositories and routes actions to the chosen repository', () => {
  const run = vi.fn();
  const { container } = render(
    <GitPanel
      workingBranchName="feature"
      onWorkingBranchNameChange={vi.fn()}
      onActionsClick={run}
      repos={[base, { ...base, id: 'b', name: 'beta' }]}
    />
  );
  const [a, b] = container.querySelectorAll('details');
  expect(a.open).toBe(true);
  expect(b.open).toBe(false);
  fireEvent.click(b.querySelector('summary')!);
  expect(b.open).toBe(true);
  fireEvent.click(
    Array.from(b.querySelectorAll('button')).find(
      (button) => button.textContent === 'Merge'
    )!
  );
  expect(run).toHaveBeenCalledWith('b', 'merge');
});
