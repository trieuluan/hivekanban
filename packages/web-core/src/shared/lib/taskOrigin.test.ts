import { expect, it } from 'vitest';
import {
  readTaskOrigin,
  indexTaskLinks,
  workspaceTaskLinks,
  isRedundantRelated,
} from './taskOrigin';
const origin = {
  source_issue_id: 'a',
  source_workspace_id: 'ws-a',
  source_key: 'A-1',
  source_branch: 'feature',
  repo_id: 'r',
  revision: 'b'.repeat(40),
  mode: 'verification',
};
it('distinguishes snapshots, independent work and unrelated metadata', () => {
  expect(readTaskOrigin({ task_origin: origin })?.verification).toBe(true);
  expect(
    readTaskOrigin({ task_origin: { ...origin, mode: 'follow_up' } })
      ?.verification
  ).toBe(false);
  expect(
    readTaskOrigin({ task_origin: { ...origin, revision: 'main' } })
  ).toBeNull();
  expect(readTaskOrigin({ related: 'a' })).toBeNull();
});

const a = {
  id: 'a',
  simple_id: 'A-1',
  project_id: 'p',
  parent_issue_id: null,
  extension_metadata: {},
};
const b = {
  ...a,
  id: 'b',
  simple_id: 'A-2',
  extension_metadata: { task_origin: origin },
};
it('links independent splits in both directions and scopes the reverse link to the actual source workspace', () => {
  const c = {
    ...b,
    id: 'c',
    simple_id: 'A-3',
    extension_metadata: {
      task_origin: {
        ...origin,
        mode: 'follow_up',
        source_workspace_id: 'other',
      },
    },
  };
  const links = indexTaskLinks([b, a, c]);
  expect(links.get('b')).toMatchObject([
    { direction: 'from', key: 'A-1', verification: true },
  ]);
  expect(links.get('a')).toHaveLength(2);
  expect(workspaceTaskLinks(links.get('a'), 'ws-a')).toMatchObject([
    { direction: 'to', key: 'A-2' },
  ]);
  expect(workspaceTaskLinks(links.get('a'), 'other')).toMatchObject([
    { key: 'A-3', verification: false },
  ]);
  expect(workspaceTaskLinks(links.get('b'), 'ws-b')).toHaveLength(1);
});
it('only suppresses an exact related edge represented by a visible origin', () => {
  const links = indexTaskLinks([a, b]);
  for (const [id, other] of [
    ['a', 'b'],
    ['b', 'a'],
  ]) {
    for (const type of [
      'blocks',
      'blocked_by',
      'duplicate_of',
      'duplicated_by',
      'related',
    ]) {
      expect(
        isRedundantRelated(links.get(id), {
          displayType: type,
          relatedIssueId: other,
        })
      ).toBe(type === 'related');
    }
  }
  expect(
    isRedundantRelated(links.get('a'), {
      displayType: 'related',
      relatedIssueId: 'c',
    })
  ).toBe(false);
});
it('keeps real children separate and rejects broken or cross-project references', () => {
  for (const invalid of [
    { ...b, parent_issue_id: 'a' },
    { ...b, project_id: 'q' },
    { ...b, id: 'a' },
    {
      ...b,
      extension_metadata: {
        task_origin: { ...origin, source_workspace_id: null },
      },
    },
  ]) {
    expect(indexTaskLinks([a, invalid]).size).toBe(0);
  }
  expect(indexTaskLinks([b]).get('b')).toMatchObject([
    { available: false, key: 'A-1' },
  ]);
});
