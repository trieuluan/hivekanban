import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import enCommon from '@/i18n/locales/en/common.json';
import viCommon from '@/i18n/locales/vi/common.json';
import type { PlanRunContinuation } from '@/shared/hooks/usePlanRuns';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const parts = key.split('.');
      let current: unknown = viCommon;
      for (const part of parts) {
        if (current && typeof current === 'object' && part in current) {
          current = (current as Record<string, unknown>)[part];
        } else {
          return key;
        }
      }
      return typeof current === 'string' ? current : key;
    },
  }),
}));

import {
  CaptainContinuationStrip,
  getContinuationTier,
  resolveVisibleContinuation,
} from './CaptainContinuationStrip';

const ALL_CONTINUATIONS: PlanRunContinuation[] = [
  'watcher_off',
  'budget',
  'queued',
  'recheck',
  'reviewing',
  'overdue',
  'stalled',
  'stopped',
  'awaiting_plan',
  'turn_failed',
];

describe('CaptainContinuationStrip', () => {
  it('maps every continuation state to the expected visual tier', () => {
    expect(getContinuationTier('queued')).toBe('auto');
    expect(getContinuationTier('recheck')).toBe('auto');
    expect(getContinuationTier('reviewing')).toBe('auto');

    expect(getContinuationTier('watcher_off')).toBe('warning');
    expect(getContinuationTier('budget')).toBe('warning');
    expect(getContinuationTier('overdue')).toBe('warning');
    expect(getContinuationTier('stopped')).toBe('warning');
    expect(getContinuationTier('awaiting_plan')).toBe('warning');

    expect(getContinuationTier('stalled')).toBe('error');
    expect(getContinuationTier('turn_failed')).toBe('error');
  });

  it('suppresses continuation on terminal cards and deduplicates awaiting_plan', () => {
    expect(
      resolveVisibleContinuation({
        continuation: null,
        isTerminalStatus: false,
        suppressAwaitingPlan: false,
      })
    ).toBeNull();

    expect(
      resolveVisibleContinuation({
        continuation: 'recheck',
        isTerminalStatus: true,
        suppressAwaitingPlan: false,
      })
    ).toBeNull();

    expect(
      resolveVisibleContinuation({
        continuation: 'awaiting_plan',
        isTerminalStatus: false,
        suppressAwaitingPlan: true,
      })
    ).toBeNull();

    expect(
      resolveVisibleContinuation({
        continuation: 'recheck',
        isTerminalStatus: false,
        suppressAwaitingPlan: true,
      })
    ).toBe('recheck');

    expect(
      resolveVisibleContinuation({
        continuation: 'stalled',
        isTerminalStatus: false,
        suppressAwaitingPlan: true,
      })
    ).toBe('stalled');

    expect(
      resolveVisibleContinuation({
        continuation: 'awaiting_plan',
        isTerminalStatus: false,
        suppressAwaitingPlan: false,
      })
    ).toBe('awaiting_plan');
  });

  it('provides non-empty vi and en translations for every state, short label, and action', () => {
    for (const locale of [viCommon, enCommon]) {
      for (const state of ALL_CONTINUATIONS) {
        expect(locale.continuation[state].trim().length).toBeGreaterThan(0);
        expect(locale.continuation.short[state].trim().length).toBeGreaterThan(
          0
        );
      }
      expect(
        locale.continuation.action.openCaptain.trim().length
      ).toBeGreaterThan(0);
      expect(
        locale.continuation.action.startCaptain.trim().length
      ).toBeGreaterThan(0);
      expect(
        locale.continuation.action.viewSubIssues.trim().length
      ).toBeGreaterThan(0);
    }
  });

  it('renders semantic strip tiers, pulse state, actions, and compact flush layout', () => {
    const recheckHtml = renderToStaticMarkup(
      createElement(CaptainContinuationStrip, {
        continuation: 'recheck',
        onAction: () => {},
      })
    );
    expect(recheckHtml).toContain('Captain hẹn kiểm tra lại');
    expect(recheckHtml).toContain('data-continuation="recheck"');
    expect(recheckHtml).toContain('data-continuation-tier="auto"');
    expect(recheckHtml).not.toContain('px-2 pt-1');

    const reviewingHtml = renderToStaticMarkup(
      createElement(CaptainContinuationStrip, {
        continuation: 'reviewing',
        onAction: () => {},
      })
    );
    expect(reviewingHtml).toContain('Captain đang xem kết quả');
    expect(reviewingHtml).toContain('animate-pulse');

    const watcherOffHtml = renderToStaticMarkup(
      createElement(CaptainContinuationStrip, {
        continuation: 'watcher_off',
        onAction: () => {},
      })
    );
    expect(watcherOffHtml).toContain('Bật Captain');
    expect(watcherOffHtml).toContain('data-continuation-tier="warning"');

    const stalledHtml = renderToStaticMarkup(
      createElement(CaptainContinuationStrip, {
        continuation: 'stalled',
        onAction: () => {},
      })
    );
    expect(stalledHtml).toContain('border-rose-500/40');
    expect(stalledHtml).toContain('Mở Captain');
    expect(stalledHtml).toContain('data-continuation-tier="error"');

    const compactHtml = renderToStaticMarkup(
      createElement(CaptainContinuationStrip, {
        continuation: 'recheck',
        compact: true,
        onAction: () => {},
      })
    );
    expect(compactHtml).toContain('text-[11px]');
    expect(compactHtml).not.toContain('px-2 pt-1');
  });
});
