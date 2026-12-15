import type { Issue, IssueRelationship } from 'shared/remote-types';
import { isRedundantRelated, type TaskLink } from '@/shared/lib/taskOrigin';

export type SpotlightTone =
  | 'focus'
  | 'blocking'
  | 'verification'
  | 'follow_up'
  | 'hierarchy';

export type SpotlightEdgeTone = Exclude<SpotlightTone, 'focus'>;

export interface SpotlightNodeRole {
  roleLabel: string;
  tone: SpotlightTone;
}

export interface SpotlightEdge {
  id: string;
  fromIssueId: string;
  toIssueId: string;
  tone: SpotlightEdgeTone;
  label: string;
}

export interface KanbanSpotlightGraph {
  focusIssueId: string;
  roles: Map<string, SpotlightNodeRole>;
  edges: SpotlightEdge[];
  parentByIssueId: Map<string, string>;
}

interface InternalNeighbor {
  neighborId: string;
  edge: SpotlightEdge;
  roleLabel: string;
}

const MAX_PINNED_NODES = 14;
const MAX_PINNED_DEPTH = 3;

function addNeighbor(
  adjacency: Map<string, InternalNeighbor[]>,
  fromId: string,
  entry: InternalNeighbor
) {
  const list = adjacency.get(fromId);
  if (list) list.push(entry);
  else adjacency.set(fromId, [entry]);
}

export function computeKanbanSpotlight(params: {
  focusIssueId: string | null;
  isPinned: boolean;
  issuesById: ReadonlyMap<string, Issue>;
  childrenByParentId: ReadonlyMap<string, readonly Issue[]>;
  issueRelationships: readonly IssueRelationship[];
  taskLinks: ReadonlyMap<string, readonly TaskLink[]>;
}): KanbanSpotlightGraph | null {
  const {
    focusIssueId,
    isPinned,
    issuesById,
    childrenByParentId,
    issueRelationships,
    taskLinks,
  } = params;

  if (!focusIssueId || !issuesById.has(focusIssueId)) {
    return null;
  }

  const adjacency = new Map<string, InternalNeighbor[]>();
  const parentByIssueId = new Map<string, string>();
  const allEdges = new Map<string, SpotlightEdge>();

  const registerEdge = (
    edge: SpotlightEdge,
    fromRoleLabel: string,
    toRoleLabel: string
  ) => {
    if (edge.fromIssueId === edge.toIssueId) return;
    if (!issuesById.has(edge.fromIssueId) || !issuesById.has(edge.toIssueId)) {
      return;
    }
    if (!allEdges.has(edge.id)) {
      allEdges.set(edge.id, edge);
    }
    addNeighbor(adjacency, edge.fromIssueId, {
      neighborId: edge.toIssueId,
      edge,
      roleLabel: toRoleLabel,
    });
    addNeighbor(adjacency, edge.toIssueId, {
      neighborId: edge.fromIssueId,
      edge,
      roleLabel: fromRoleLabel,
    });
  };

  // 1. Parent <-> child hierarchy
  for (const issue of issuesById.values()) {
    if (issue.parent_issue_id && issuesById.has(issue.parent_issue_id)) {
      parentByIssueId.set(issue.id, issue.parent_issue_id);
      registerEdge(
        {
          id: `hierarchy:${issue.parent_issue_id}:${issue.id}`,
          fromIssueId: issue.parent_issue_id,
          toIssueId: issue.id,
          tone: 'hierarchy',
          label: 'Cha → Con',
        },
        'Thẻ cha',
        'Issue con'
      );
    }
  }

  // 2. Explicit issue relationships (skipping direct parent-child & redundant task-origin links)
  for (const rel of issueRelationships) {
    const source = issuesById.get(rel.issue_id);
    const target = issuesById.get(rel.related_issue_id);
    if (!source || !target) continue;
    if (
      source.parent_issue_id === target.id ||
      target.parent_issue_id === source.id
    ) {
      continue;
    }

    const displayTypeForSource =
      rel.relationship_type === 'blocking'
        ? 'blocks'
        : rel.relationship_type === 'related'
          ? 'related'
          : 'duplicate_of';
    if (
      isRedundantRelated(taskLinks.get(source.id), {
        displayType: displayTypeForSource,
        relatedIssueId: target.id,
      })
    ) {
      continue;
    }

    if (rel.relationship_type === 'blocking') {
      registerEdge(
        {
          id: `blocking:${source.id}:${target.id}`,
          fromIssueId: source.id,
          toIssueId: target.id,
          tone: 'blocking',
          label: 'Chặn',
        },
        'Đang chặn',
        'Bị chặn'
      );
    } else {
      registerEdge(
        {
          id: `rel:${rel.relationship_type}:${source.id}:${target.id}`,
          fromIssueId: source.id,
          toIssueId: target.id,
          tone: 'follow_up',
          label:
            rel.relationship_type === 'related' ? 'Liên quan' : 'Trùng lặp',
        },
        rel.relationship_type === 'related' ? 'Liên quan' : 'Trùng lặp',
        rel.relationship_type === 'related' ? 'Liên quan' : 'Trùng lặp'
      );
    }
  }

  // 3. Task origins (verification vs follow-up splits)
  for (const [issueId, links] of taskLinks.entries()) {
    for (const link of links) {
      if (!link.available) continue;
      const fromId = link.direction === 'from' ? link.id : issueId;
      const toId = link.direction === 'from' ? issueId : link.id;
      if (link.verification) {
        registerEdge(
          {
            id: `verify:${fromId}:${toId}`,
            fromIssueId: fromId,
            toIssueId: toId,
            tone: 'verification',
            label: 'Nghiệm thu',
          },
          'Nguồn nghiệm thu',
          'Nghiệm thu'
        );
      } else {
        registerEdge(
          {
            id: `followup:${fromId}:${toId}`,
            fromIssueId: fromId,
            toIssueId: toId,
            tone: 'follow_up',
            label: 'Tiếp nối',
          },
          'Thẻ nguồn',
          'Tiếp nối'
        );
      }
    }
  }

  const directNeighbors = adjacency.get(focusIssueId) ?? [];
  if (directNeighbors.length === 0 && !isPinned) {
    return null;
  }

  const roles = new Map<string, SpotlightNodeRole>([
    [focusIssueId, { roleLabel: 'Thẻ đang xem', tone: 'focus' }],
  ]);

  if (!isPinned) {
    for (const item of directNeighbors) {
      if (!roles.has(item.neighborId)) {
        roles.set(item.neighborId, {
          roleLabel: item.roleLabel,
          tone: item.edge.tone,
        });
      }
    }
    // Include direct children of any included node so inline child rows stay lit.
    for (const nodeId of Array.from(roles.keys())) {
      for (const child of childrenByParentId.get(nodeId) ?? []) {
        if (!roles.has(child.id) && issuesById.has(child.id)) {
          roles.set(child.id, { roleLabel: 'Issue con', tone: 'hierarchy' });
        }
      }
    }
  } else {
    // BFS up to depth 3, capped at 14 nodes so full chains (e.g. 127 -> 128 -> 132 -> 133) light up.
    const queue: Array<{ id: string; depth: number }> = [
      { id: focusIssueId, depth: 0 },
    ];
    while (queue.length > 0 && roles.size < MAX_PINNED_NODES) {
      const current = queue.shift()!;
      if (current.depth >= MAX_PINNED_DEPTH) continue;
      for (const item of adjacency.get(current.id) ?? []) {
        if (roles.size >= MAX_PINNED_NODES) break;
        if (!roles.has(item.neighborId)) {
          roles.set(item.neighborId, {
            roleLabel: item.roleLabel,
            tone: item.edge.tone,
          });
          queue.push({ id: item.neighborId, depth: current.depth + 1 });
        }
      }
    }
  }

  const edges = Array.from(allEdges.values()).filter(
    (edge) => roles.has(edge.fromIssueId) && roles.has(edge.toIssueId)
  );

  return {
    focusIssueId,
    roles,
    edges,
    parentByIssueId,
  };
}
