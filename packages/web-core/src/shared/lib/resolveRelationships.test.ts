import { describe, expect, it } from 'vitest';
import type { Issue, IssueRelationship } from 'shared/remote-types';
import { resolveRelationshipsForIssue } from './resolveRelationships';

function makeIssue(id: string, simple_id: string, status_id: string): Issue {
  return {
    id,
    simple_id,
    title: `Title for ${simple_id}`,
    status_id,
  } as Issue;
}

describe('resolveRelationshipsForIssue', () => {
  const issueA = makeIssue('a', 'BOTT-16', 'done');
  const issueB = makeIssue('b', 'BOTT-26', 'todo');
  const issuesById = new Map<string, Issue>([
    [issueA.id, issueA],
    [issueB.id, issueB],
  ]);
  const rel = {
    id: 'rel-1',
    issue_id: 'a',
    related_issue_id: 'b',
    relationship_type: 'blocking',
  } as IssueRelationship;

  it('populates target title, status name, and resolution state when options are supplied', () => {
    const statusNameById = new Map([
      ['done', 'Done'],
      ['todo', 'Todo'],
    ]);
    const doneStatusIds = new Set(['done']);

    const fromB = resolveRelationshipsForIssue('b', [rel], issuesById, {
      statusNameById,
      doneStatusIds,
    });
    expect(fromB).toEqual([
      {
        relationshipId: 'rel-1',
        displayType: 'blocked_by',
        relatedIssueId: 'a',
        relatedIssueDisplayId: 'BOTT-16',
        relatedIssueTitle: 'Title for BOTT-16',
        relatedIssueStatusName: 'Done',
        isResolved: true,
      },
    ]);

    const fromA = resolveRelationshipsForIssue('a', [rel], issuesById, {
      statusNameById,
      doneStatusIds,
    });
    expect(fromA[0]).toMatchObject({
      displayType: 'blocks',
      relatedIssueDisplayId: 'BOTT-26',
      relatedIssueStatusName: 'Todo',
      isResolved: false,
    });
  });

  it('remains backwards-compatible without options', () => {
    const res = resolveRelationshipsForIssue('b', [rel], issuesById);
    expect(res[0]).toMatchObject({
      displayType: 'blocked_by',
      relatedIssueDisplayId: 'BOTT-16',
      relatedIssueTitle: 'Title for BOTT-16',
      relatedIssueStatusName: undefined,
      isResolved: false,
    });
  });
});
