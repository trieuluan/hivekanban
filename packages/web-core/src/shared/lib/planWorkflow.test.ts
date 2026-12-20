import { describe, expect, it } from 'vitest';
import {
  extractPlanOptionChips,
  getPlanWorkflowMeta,
  isHivekanbanArtifactFilePath,
  isPlanArtifactPath,
  isPlanPendingReview,
  parsePlanTransitionMessage,
} from './planWorkflow';

describe('planWorkflow', () => {
  it('requires a workspace and a revision together for BOTT-147', () => {
    const parse = (snapshot: unknown) =>
      getPlanWorkflowMeta({
        plan_workflow: { enabled: true, status: 'awaiting_approval', snapshot },
      });
    expect(parse({ workspace: '55f9', revision: '0e9c' })).toMatchObject({
      workspace: '55f9',
      revision: '0e9c',
    });
    expect(parse({ revision: 42 })?.revision).toBeUndefined();
    expect(parse({ revision: 'old' })?.revision).toBeUndefined();
  });
  it('returns null when extensionMetadata has no enabled plan_workflow', () => {
    expect(getPlanWorkflowMeta(null)).toBeNull();
    expect(getPlanWorkflowMeta({})).toBeNull();
    expect(
      getPlanWorkflowMeta({ plan_workflow: { enabled: false } })
    ).toBeNull();
  });

  it('normalizes valid plan_workflow metadata and defaults invalid status to planning', () => {
    expect(
      getPlanWorkflowMeta({
        plan_workflow: {
          enabled: true,
          status: 'awaiting_approval',
          plan_path: 'plan.md',
        },
      })
    ).toEqual({
      enabled: true,
      status: 'awaiting_approval',
      plan_path: 'plan.md',
      approved_at: undefined,
    });

    expect(
      getPlanWorkflowMeta({
        plan_workflow: {
          enabled: true,
          status: 'captain_review',
          captain_rounds: 1,
          captain_note: 'Thiếu edge case timezone.',
          captain_note_kind: 'revision_requested',
          captain_review_started_at: '2026-12-17T10:00:00Z',
        },
      })
    ).toEqual({
      enabled: true,
      status: 'captain_review',
      plan_path: undefined,
      approved_at: undefined,
      captain_rounds: 1,
      captain_note: 'Thiếu edge case timezone.',
      captain_note_kind: 'revision_requested',
      captain_review_started_at: '2026-12-17T10:00:00Z',
    });

    expect(isPlanPendingReview('captain_review')).toBe(true);
    expect(isPlanPendingReview('awaiting_approval')).toBe(true);
    expect(isPlanPendingReview('planning')).toBe(false);

    expect(
      getPlanWorkflowMeta({
        plan_workflow: {
          enabled: true,
          status: 'unknown_state',
        },
      })
    ).toEqual({
      enabled: true,
      status: 'planning',
      plan_path: undefined,
      approved_at: undefined,
    });
  });

  it('recognizes plan.md and *-plan.md artifact paths', () => {
    expect(isPlanArtifactPath('plan.md')).toBe(true);
    expect(isPlanArtifactPath('nested/feature-plan.md')).toBe(true);
    expect(isPlanArtifactPath('plan.md?v=123')).toBe(true);
    expect(isPlanArtifactPath('mockup.html')).toBe(false);
    expect(isPlanArtifactPath('README.md')).toBe(false);
  });

  it('recognizes HiveKanban artifact files separately from repo source files', () => {
    expect(isHivekanbanArtifactFilePath('plan.md')).toBe(true);
    expect(isHivekanbanArtifactFilePath('mockup.html')).toBe(true);
    expect(
      isHivekanbanArtifactFilePath(
        '/Users/louis/.hivekanban/artifacts/p1/i1/mockup-desktop-1440.png'
      )
    ).toBe(true);
    expect(
      isHivekanbanArtifactFilePath('$HIVEKANBAN_ARTIFACTS_DIR/mockup.html')
    ).toBe(true);
    expect(isHivekanbanArtifactFilePath('desktop/ui/app.js')).toBe(false);
    expect(isHivekanbanArtifactFilePath('src/components/MockupView.tsx')).toBe(
      false
    );
  });

  it('extracts deduplicated plan option labels from headings and list leads', () => {
    const md = `
## Phương án A · Giữ hàm cũ
- **Phương án B**: Tách deal_cost_audit
### Option C: Fallback
## Phương án A · Trùng
`;
    expect(extractPlanOptionChips(md)).toEqual([
      'Phương án A',
      'Phương án B',
      'Option C',
    ]);
    expect(extractPlanOptionChips('')).toEqual([]);
  });

  it('keeps option labels and the owner note separate from Captain context', () => {
    const approval = parsePlanTransitionMessage(
      'Owner approved local implementation. The design phase is over.\n\nOwner decision note (reviewed only):\nPalette: A\nKeep SVG\n\nReviewed task (reference only) — X\nCaptain review (reference only) — ok\n\nPrior plan (reference only):\n# Plan'
    );
    expect(approval?.note).toBe('Palette: A\nKeep SVG');
    expect(approval?.kind).toBe('approved');
  });

  it('parses host-generated plan transition prompts for approved, owner_replan, and captain_replan', () => {
    const approved = parsePlanTransitionMessage(
      'Implement only the reviewed local changes. No external effects.\n\nOwner decision note (authorizes choices):\nUse sha256 hex32.\n\nPrior plan (reference only):\n# Plan body\nStep 1'
    );
    expect(approved).toEqual({
      kind: 'approved',
      instruction:
        'Implement only the reviewed local changes. No external effects.',
      note: 'Use sha256 hex32.',
      priorPlan: '# Plan body\nStep 1',
    });

    const ownerReplan = parsePlanTransitionMessage(
      'Review and revise the prior plan against the current checkout. Do not implement.\n\nOwner revision feedback (incorporate into the revised read-only plan; do not implement):\nAdd rollback step\n\nPrior plan (reference only):\n# Old Plan'
    );
    expect(ownerReplan).toEqual({
      kind: 'owner_replan',
      instruction:
        'Review and revise the prior plan against the current checkout. Do not implement.',
      note: 'Add rollback step',
      priorPlan: '# Old Plan',
    });

    const captainReplan = parsePlanTransitionMessage(
      'Captain plan review feedback (revise the plan in read-only mode; do not implement codebase files):\nMissing edge case test.\n\nPrior plan (reference only):\n# Draft'
    );
    expect(captainReplan).toEqual({
      kind: 'captain_replan',
      instruction:
        'Captain plan review feedback (revise the plan in read-only mode; do not implement codebase files)',
      note: 'Missing edge case test.',
      priorPlan: '# Draft',
    });

    expect(
      parsePlanTransitionMessage('Hello crew, please check tests')
    ).toBeNull();
  });
});
