import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Issue } from 'shared/remote-types';
import { useKanbanFilters } from './useKanbanFilters';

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
  function Probe() {
    const { filteredIssues } = useKanbanFilters({
      issues: [{ ...child, ...issue }],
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
describe('Board and list child visibility', () => {
  it('keeps parents, hides ordinary children and respects the sub-board override', () => {
    expect(visible({ parent_issue_id: null })).toBe('child');
    expect(visible({}, '   ')).toBe('');
    expect(visible({}, '', { showSubIssues: true })).toBe('child');
  });
  it('surfaces a pending plan even without a workspace, then hides it after approval', () => {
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
  it('includes review, active requests and both revision proposal formats', () => {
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
