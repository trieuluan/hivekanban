import { describe, it, expect, vi } from 'vitest';
import { collectOwnerRequests } from './useOwnerRequests';

vi.mock('@/shared/dialogs/orchestrator/SpawnOrchestratorDialog', () => ({
  orchestratorStatusKey: () => [],
}));

type Args = Parameters<typeof collectOwnerRequests>;
describe('Owner requests for child visibility', () => {
  it('matches only pending, active workspaces linked to the project', () => {
    const links = ['pending', 'archived', 'other', 'old', 'clear', 'git'].map(
      (id) => ({
        project_id: id === 'other' ? 'elsewhere' : 'p',
        local_workspace_id: id,
        issue_id: id,
        archived: id === 'old',
      })
    ) as Args[1];
    const active = links.map(({ issue_id: id }) => ({
      id,
      hasPendingApproval: id !== 'clear' && id !== 'git',
      isArchived: id === 'archived',
    })) as Args[2];
    expect(
      collectOwnerRequests('p', links, active, [], [
        {
          confirmation: { status: 'pending', workspace_id: 'git' },
          gitAction: {},
        },
      ] as Args[4])
    ).toEqual(new Set(['pending', 'git']));
  });
  it('deduplicates decisions and ignores passive findings and resolved or unrelated confirmations', () => {
    const decisions = [
      { issue: 'a', finding: { waiting: true } },
      { issue: 'b', finding: { authority: 'owner' } },
      { issue: 'c', finding: { inspection_plan: {} } },
      { issue: 'd', finding: { coordination: 'awaiting_owner' } },
      { issue: 'passive', finding: { waiting: false } },
    ] as Args[3];
    const git = [
      {
        confirmation: { status: 'pending', issue_id: 'a', project_id: 'p' },
        gitAction: {},
      },
      { confirmation: { status: 'pending' }, gitAction: { issueId: 'e' } },
      {
        confirmation: { status: 'confirmed', issue_id: 'done' },
        gitAction: {},
      },
      {
        confirmation: {
          status: 'pending',
          issue_id: 'other',
          project_id: 'elsewhere',
        },
        gitAction: {},
      },
    ] as Args[4];
    expect(collectOwnerRequests('p', [], [], decisions, git)).toEqual(
      new Set(['a', 'b', 'c', 'd', 'e'])
    );
    expect(collectOwnerRequests('p', [], []).size).toBe(0);
  });
});
