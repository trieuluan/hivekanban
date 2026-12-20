// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PlanReviewResponse } from '@/shared/lib/api';
import { PlanChoices, usePlanChoices } from './PlanChoices';

it('shares the decision between review surfaces only for the same snapshot', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const review: PlanReviewResponse = {
    snapshot: {
      workspace: 'ws',
      execution: 'first',
      revision: 'r1',
      bases: [],
    },
    markdown: '# Plan',
    session: 's',
    status: 'awaiting_approval',
    choices: [
      {
        label: 'Palette',
        options: ['Warm', 'Neutral'],
        recommended: 'Neutral',
        required: true,
        multiple: false,
      },
      {
        label: 'Extras',
        options: ['SVG', 'Glass'],
        required: false,
        multiple: true,
      },
    ],
  };
  let draft: ReturnType<typeof usePlanChoices>;
  function Surface({ issue }: { issue: string }) {
    draft = usePlanChoices(issue, review);
    return createElement(PlanChoices, {
      decision: draft,
      vi: true,
      disabled: false,
    });
  }
  const show = (key: string, issue = 'issue') =>
    act(() => root.render(createElement(Surface, { key, issue })));
  const click = (i: number) =>
    act(() => host.querySelectorAll('input')[i].click());
  try {
    show('captain');
    expect(host.textContent).toContain('Khuyên dùng');
    expect(draft!.missing).toBe(true);
    expect(host.querySelector(':checked')).toBeNull();
    click(1);
    click(0);
    click(2);
    click(3);
    act(() => draft.setNote('keep thumbnails'));
    show('workbench');
    expect(draft!.selections).toEqual([[0], [0, 1]]);
    expect(draft!.missing).toBe(false);
    expect(draft!.note).toBe('keep thumbnails');
    show('other', 'different');
    expect(draft!.note).toBe('');
    show('crew');
    expect(draft!.note).toBe('keep thumbnails');
    review.snapshot.execution = 'replan';
    show('crew');
    expect(draft!.missing).toBe(true);
    expect(draft!.note).toBe('');
    click(0);
    review.snapshot.revision = 'r2';
    show('crew');
    expect(draft!.missing).toBe(true);
    click(1);
    act(() => draft.clear());
    expect(draft!.missing).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
