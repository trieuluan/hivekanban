import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Issue } from 'shared/remote-types';
import {
  doesSubIssueNeedAttention,
  useKanbanFilters,
} from './useKanbanFilters';

const parent = {
  id: 'parent',
  simple_id: 'TEST-132',
  issue_number: 132,
  title: 'Parent verification',
  parent_issue_id: null,
  status_id: 'active',
  priority: 'high',
  extension_metadata: null,
} as Issue;

const child = {
  id: 'child',
  simple_id: 'TEST-133',
  issue_number: 133,
  title: 'Isolated environment',
  parent_issue_id: 'parent',
  status_id: 'active',
  priority: 'high',
  extension_metadata: null,
} as Issue;

function visible(
  issue: Partial<Issue>,
  searchQuery = '',
  opts: Partial<Parameters<typeof useKanbanFilters>[0]> = {}
) {
  const mergedChild = { ...child, ...issue };
  function Probe() {
    const { filteredIssues } = useKanbanFilters({
      issues: [mergedChild],
      issueTags: [],
      issueRelationships: [],
      issuesById: new Map(),
      doneStatusIds: new Set(['done', 'cancelled']),
      reviewStatusId: 'review',
      filters: {
        searchQuery,
        priorities: [],
        tagIds: [],
        sortField: 'priority',
        sortDirection: 'asc',
      },
      ownerRequests: new Set(),
      showSubIssues: false,
      hideBlocked: false,
      ...opts,
    });
    return filteredIssues.map((i) => i.id).join(',');
  }
  return renderToStaticMarkup(createElement(Probe));
}

const plan = (status: string, enabled = true) => ({
  extension_metadata: { plan_workflow: { enabled, status } },
});

describe('doesSubIssueNeedAttention', () => {
  const baseOpts = {
    doneStatusIds: new Set(['done', 'cancelled']),
    reviewStatusId: 'review',
    ownerRequests: new Set<string>(),
  };

  it('detects awaiting_approval plans, in-review children, owner requests and revision proposals', () => {
    expect(
      doesSubIssueNeedAttention(
        { ...child, ...plan('awaiting_approval') },
        baseOpts
      )
    ).toBe(true);
    expect(
      doesSubIssueNeedAttention({ ...child, ...plan('approved') }, baseOpts)
    ).toBe(false);
    expect(
      doesSubIssueNeedAttention({ ...child, ...plan('planning') }, baseOpts)
    ).toBe(false);
    expect(
      doesSubIssueNeedAttention(
        { ...child, ...plan('awaiting_approval', false) },
        baseOpts
      )
    ).toBe(false);
    expect(
      doesSubIssueNeedAttention({ ...child, status_id: 'review' }, baseOpts)
    ).toBe(true);
    expect(
      doesSubIssueNeedAttention(child, {
        ...baseOpts,
        ownerRequests: new Set(['child']),
      })
    ).toBe(true);
    for (const key of [
      'hivekanban_approval_proposal',
      'hivedeck_approval_proposal',
    ]) {
      expect(
        doesSubIssueNeedAttention(
          {
            ...child,
            extension_metadata: {
              [key]: { id: 'id', revision: 'abc', reason: 'ready' },
            },
          },
          baseOpts
        )
      ).toBe(true);
    }
  });

  it('ignores root issues and terminal children', () => {
    expect(doesSubIssueNeedAttention(parent, baseOpts)).toBe(false);
    for (const status_id of ['done', 'cancelled']) {
      expect(
        doesSubIssueNeedAttention(
          { ...child, ...plan('awaiting_approval'), status_id },
          { ...baseOpts, ownerRequests: new Set(['child']) }
        )
      ).toBe(false);
    }
  });
});

describe('Board and list child visibility', () => {
  it('keeps parents, hides ordinary children, and avoids duplicating urgent children when parent is on board', () => {
    expect(visible({ parent_issue_id: null })).toBe('child');
    expect(visible({}, '   ')).toBe('');
    expect(visible({}, '', { showSubIssues: true })).toBe('child');

    const urgentChild = { ...child, ...plan('awaiting_approval') };
    expect(
      visible(plan('awaiting_approval'), '', {
        issues: [parent, urgentChild],
        issuesById: new Map([
          [parent.id, parent],
          [urgentChild.id, urgentChild],
        ]),
      })
    ).toBe('parent');
  });

  it('surfaces an urgent orphan child when its parent is absent from issuesById', () => {
    expect(visible(plan('awaiting_approval'))).toBe('child');
    expect(visible(plan('approved'))).toBe('');
    expect(visible(plan('planning'))).toBe('');
    expect(visible(plan('awaiting_approval', false))).toBe('');
    expect(visible({ extension_metadata: [] })).toBe('');
  });

  it.each(['test-133', ' 133 ', 'ISOLATED'])(
    'searches hidden children by %s',
    (q) => {
      expect(visible({}, q)).toBe('child');
      expect(visible({ status_id: 'done' }, q)).toBe('child');
    }
  );

  it('respects nonmatching queries and explicit tag and priority filters', () => {
    expect(visible(plan('awaiting_approval'), 'different')).toBe('');
    for (const filters of [
      { tagIds: ['other'], priorities: [] },
      { tagIds: [], priorities: ['low'] as const },
    ]) {
      expect(
        visible(plan('awaiting_approval'), '', {
          filters: {
            ...filters,
            priorities: [...filters.priorities],
            searchQuery: '133',
            sortField: 'priority',
            sortDirection: 'asc',
          },
        })
      ).toBe('');
    }
  });

  it('includes orphan review, active requests and both revision proposal formats', () => {
    expect(visible({ status_id: 'review' })).toBe('child');
    expect(visible({}, '', { ownerRequests: new Set(['child']) })).toBe(
      'child'
    );
    expect(visible({}, '', { ownerRequests: new Set(['other']) })).toBe('');
    for (const key of [
      'hivekanban_approval_proposal',
      'hivedeck_approval_proposal',
    ]) {
      expect(
        visible({
          extension_metadata: {
            [key]: { id: 'id', revision: 'abc', reason: 'ready' },
          },
        })
      ).toBe('child');
    }
  });

  it.each(['done', 'cancelled'])(
    'ignores stale requests on %s children',
    (status_id) => {
      expect(
        visible({ ...plan('awaiting_approval'), status_id }, '', {
          ownerRequests: new Set(['child']),
        })
      ).toBe('');
    }
  );
});
