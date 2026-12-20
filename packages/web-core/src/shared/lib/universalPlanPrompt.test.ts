import { describe, expect, it } from 'vitest';
import {
  PLAN_MODE_END,
  PLAN_MODE_START,
  buildPlanApprovalFollowUpPrompt,
  buildPlanModeInstructionBlock,
  executorSupportsNativePlanPolicy,
  extractPlanModeBlock,
  stripPlanModeBlock,
} from './universalPlanPrompt';

describe('universalPlanPrompt', () => {
  it('identifies native plan executors accurately', () => {
    expect(executorSupportsNativePlanPolicy('CLAUDE_CODE')).toBe(true);
    expect(executorSupportsNativePlanPolicy('CLAUDE_CODE_HEADED')).toBe(true);
    expect(executorSupportsNativePlanPolicy('CODEX')).toBe(true);
    expect(executorSupportsNativePlanPolicy('ANTIGRAVITY')).toBe(true);
    for (const name of [
      'GEMINI',
      'QWEN_CODE',
      'MIMO_CODE',
      'OPENCODE',
      'OPENCODE_HEADED',
    ])
      expect(executorSupportsNativePlanPolicy(name)).toBe(true);
    expect(executorSupportsNativePlanPolicy('DROID')).toBe(false);
    expect(executorSupportsNativePlanPolicy(null)).toBe(false);
  });

  it('builds, extracts, and strips the plan-mode block cleanly', () => {
    const block = buildPlanModeInstructionBlock();
    expect(block.startsWith(PLAN_MODE_START)).toBe(true);
    expect(block.endsWith(PLAN_MODE_END)).toBe(true);
    expect(block).toContain('$HIVEKANBAN_ARTIFACTS_DIR/plan.md');

    const fullPrompt = `${block}\n\nThiết kế lại màn checkout.`;
    expect(extractPlanModeBlock(fullPrompt)).toBe(block);
    expect(stripPlanModeBlock(fullPrompt)).toBe('Thiết kế lại màn checkout.');
  });

  it('formats plan approval follow-up messages for artifact and inline plans', () => {
    expect(
      buildPlanApprovalFollowUpPrompt({ planPath: 'plan.md', hasMockup: true })
    ).toContain(
      '`$HIVEKANBAN_ARTIFACTS_DIR/plan.md` (cùng mockup giao diện đi kèm)'
    );
    expect(buildPlanApprovalFollowUpPrompt({ isInlinePlan: true })).toContain(
      'Bản kế hoạch vừa trình bày đã được duyệt'
    );
  });
});
