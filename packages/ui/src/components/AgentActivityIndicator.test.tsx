import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentActivityIndicator,
  ElapsedTime,
  formatElapsed,
  isStale,
} from './AgentActivityIndicator';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      `${key}${opts ? JSON.stringify(opts) : ''}`,
  }),
}));

afterEach(cleanup);

describe('AgentActivityIndicator', () => {
  it('ticks all cards together and stops when the last one unmounts', () => {
    vi.useFakeTimers();
    try {
      const startedAt = new Date(Date.now() - 99000).toISOString();
      const view = render(
        <>
          {Array.from({ length: 30 }, (_, i) => (
            <ElapsedTime key={i} startedAt={startedAt} />
          ))}
        </>
      );
      expect(vi.getTimerCount()).toBe(1);
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(view.container.textContent).toBe('01:42'.repeat(30));
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('formats elapsed', () => {
    expect(formatElapsed(65_000)).toBe('1:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
  });

  it('detects stale past threshold only', () => {
    const activity = { startedAt: 0, lastActivityAt: 1000 };
    expect(isStale(activity, 1000 + 9 * 60_000)).toBe(false);
    expect(isStale(activity, 1000 + 10 * 60_000)).toBe(true);
  });

  it('shows no warning when fresh', () => {
    const now = Date.now();
    render(
      <AgentActivityIndicator
        activity={{ startedAt: now - 5000, lastActivityAt: now - 1000 }}
      />
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows accessible warning when stale', () => {
    const now = Date.now();
    render(
      <AgentActivityIndicator
        activity={{ startedAt: now - 3_600_000, lastActivityAt: now - 660_000 }}
      />
    );
    expect(screen.getByRole('status').textContent).toContain('unresponsive');
  });

  it('renders compact elapsed timer with detail tooltip and stale warning', () => {
    const now = Date.now();
    const { container, rerender } = render(
      <AgentActivityIndicator
        activity={{ startedAt: now - 65_000, lastActivityAt: now - 1000 }}
        compact
      />
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.textContent).toContain('1:05');
    expect(wrapper.getAttribute('title')).toContain('elapsed');
    expect(wrapper.getAttribute('title')).toContain('lastActivityNow');
    expect(screen.queryByRole('status')).toBeNull();

    rerender(
      <AgentActivityIndicator
        activity={{ startedAt: now - 3_600_000, lastActivityAt: now - 660_000 }}
        compact
      />
    );
    expect(screen.getByRole('status').textContent).toContain('unresponsive');
  });
});
