import { describe, expect, it } from 'vitest';
import type { Issue, IssueRelationship } from 'shared/remote-types';
import { indexTaskLinks } from '@/shared/lib/taskOrigin';
import { computeKanbanSpotlight } from './kanbanSpotlight';

function makeIssue(
  id: string,
  simple_id: string,
  opts: Partial<Issue> = {}
): Issue {
  return {
    id,
    simple_id,
    project_id: 'proj-1',
    parent_issue_id: null,
    status_id: 'todo',
    title: `Task ${simple_id}`,
    extension_metadata: null,
    ...opts,
  } as Issue;
}

describe('computeKanbanSpotlight', () => {
  const rev = 'b'.repeat(40);
  const i127 = makeIssue('127', 'BOTT-127');
  const i128 = makeIssue('128', 'BOTT-128', {
    extension_metadata: {
      task_origin: {
        source_issue_id: '127',
        source_workspace_id: 'ws-127',
        source_key: 'BOTT-127',
        source_branch: 'vk/127',
        repo_id: 'repo-1',
        revision: rev,
        mode: 'follow_up',
      },
    },
  });
  const i132 = makeIssue('132', 'BOTT-132', {
    extension_metadata: {
      task_origin: {
        source_issue_id: '128',
        source_workspace_id: 'ws-128',
        source_key: 'BOTT-128',
        source_branch: 'vk/128',
        repo_id: 'repo-1',
        revision: rev,
        mode: 'verification',
      },
    },
  });
  const i133 = makeIssue('133', 'BOTT-133', { parent_issue_id: '132' });
  const i16 = makeIssue('16', 'BOTT-16');
  const i26 = makeIssue('26', 'BOTT-26');
  const isolated = makeIssue('67', 'BOTT-67');

  const allIssues = [i127, i128, i132, i133, i16, i26, isolated];
  const issuesById = new Map(allIssues.map((i) => [i.id, i]));
  const childrenByParentId = new Map<string, Issue[]>([['132', [i133]]]);
  const issueRelationships = [
    {
      id: 'rel-block',
      issue_id: '16',
      related_issue_id: '26',
      relationship_type: 'blocking',
    } as IssueRelationship,
    // Redundant related edge for task_origin should be ignored
    {
      id: 'rel-dup-origin',
      issue_id: '128',
      related_issue_id: '132',
      relationship_type: 'related',
    } as IssueRelationship,
  ];
  const taskLinks = indexTaskLinks(allIssues);

  it('returns null when hovering an isolated card with zero connections', () => {
    expect(
      computeKanbanSpotlight({
        focusIssueId: '67',
        isPinned: false,
        issuesById,
        childrenByParentId,
        issueRelationships,
        taskLinks,
      })
    ).toBeNull();
  });

  it('lights 1-hop neighbors on hover without pulling distant unrelated clusters', () => {
    const graph = computeKanbanSpotlight({
      focusIssueId: '128',
      isPinned: false,
      issuesById,
      childrenByParentId,
      issueRelationships,
      taskLinks,
    });
    expect(graph).not.toBeNull();
    expect(graph!.roles.get('128')).toEqual({
      roleLabel: 'Thẻ đang xem',
      tone: 'focus',
    });
    expect(graph!.roles.get('127')).toEqual({
      roleLabel: 'Thẻ nguồn',
      tone: 'follow_up',
    });
    expect(graph!.roles.get('132')).toEqual({
      roleLabel: 'Nghiệm thu',
      tone: 'verification',
    });
    // Direct child of included 132 is included
    expect(graph!.roles.get('133')).toEqual({
      roleLabel: 'Issue con',
      tone: 'hierarchy',
    });
    expect(graph!.roles.has('16')).toBe(false);
    // Redundant related edge 128<->132 is suppressed
    expect(graph!.edges.some((e) => e.label === 'Liên quan')).toBe(false);
  });

  it('expands multi-hop downstream workflow chain when pinned', () => {
    const graph = computeKanbanSpotlight({
      focusIssueId: '127',
      isPinned: true,
      issuesById,
      childrenByParentId,
      issueRelationships,
      taskLinks,
    });
    expect(graph).not.toBeNull();
    expect(Array.from(graph!.roles.keys()).sort()).toEqual([
      '127',
      '128',
      '132',
      '133',
    ]);
    expect(graph!.edges).toHaveLength(3);
  });

  it('labels blocking edges with distinct Đang chặn / Bị chặn roles', () => {
    const graph = computeKanbanSpotlight({
      focusIssueId: '26',
      isPinned: false,
      issuesById,
      childrenByParentId,
      issueRelationships,
      taskLinks,
    });
    expect(graph!.roles.get('16')).toEqual({
      roleLabel: 'Đang chặn',
      tone: 'blocking',
    });
    expect(graph!.edges).toMatchObject([
      { fromIssueId: '16', toIssueId: '26', tone: 'blocking', label: 'Chặn' },
    ]);
  });
});
