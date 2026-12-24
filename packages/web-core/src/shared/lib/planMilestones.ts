import type { NormalizedEntry, ToolStatus } from 'shared/types';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';

export type PlanMilestoneSemanticKind =
  | 'enter_simple'
  | 'enter_cadence'
  | 'enter_replan'
  | 'exit_resume'
  | 'exit_handoff'
  | 'exit_approval';

export interface PlanMilestoneItem {
  key: string;
  index: number;
  chipLabel: string;
  semanticKind: PlanMilestoneSemanticKind;
  toolName: string;
  directionLabel: string;
  title: string;
  summary: string;
  markdown: string;
  status: ToolStatus;
}

const CIRCLED_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

function circledNumber(oneBased: number): string {
  return CIRCLED_NUMBERS[oneBased - 1] ?? `#${oneBased}`;
}

export function isEnterPlanToolName(toolName: string): boolean {
  return /^(enter_plan_mode|enterplanmode|plan_enter|enter_spec_mode|enterspecmode)/i.test(
    toolName.trim()
  );
}

export function isAutoHandoffExitToolName(toolName: string): boolean {
  return /^(exit_plan_mode|exit_spec_mode|plan_exit)$/i.test(toolName.trim());
}

function cleanNoisePrefix(line: string): string {
  return line
    .replace(/^#+\s*/, '')
    .replace(/^Enter plan mode:\s*/i, '')
    .replace(
      /^Status report(?:\s+at\s+plan\s+review\s+cadence|\s+for\s+plan\s+review)?:\s*/i,
      ''
    )
    .trim();
}

function extractSummaryLine(markdown: string): string {
  const lines = markdown
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (const raw of lines) {
    const cleaned = cleanNoisePrefix(raw)
      .replace(/^[-*]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .trim();
    if (
      !cleaned ||
      /^(done|completed|verifications? run|remaining|tình trạng|đã hoàn thành):?$/i.test(
        cleaned
      )
    ) {
      continue;
    }
    return cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
  }
  return '';
}

function extractPlanTitle(markdown: string, fallback: string): string {
  const lines = markdown
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .map((line) => line.trim());
  const firstLine =
    lines.find((line) => /^#{1,3}\s/.test(line))?.replace(/^#+\s+/, '') ??
    lines.find(Boolean) ??
    '';
  const cleaned = cleanNoisePrefix(firstLine);
  return cleaned || fallback;
}

export function classifySinglePlanMilestone(opts: {
  key: string;
  toolName: string;
  plan: string;
  status: ToolStatus;
  isApprovedLocally?: boolean;
  hasPrecedingMilestone?: boolean;
  exitPlanCountSoFar?: number;
  index?: number;
}): PlanMilestoneItem {
  const {
    key,
    toolName,
    plan,
    status,
    isApprovedLocally = false,
    hasPrecedingMilestone = false,
    exitPlanCountSoFar = 0,
    index = 0,
  } = opts;
  const num = circledNumber(index + 1);
  const pendingApproval = status.status === 'pending_approval';

  if (isEnterPlanToolName(toolName)) {
    const isCadenceReview =
      /plan review cadence|status report\s+(?:at|for)\s+plan\s+review|cadence review/i.test(
        plan
      );

    if (isCadenceReview) {
      return {
        key,
        index,
        chipLabel: `${num} Kiểm điểm`,
        semanticKind: 'enter_cadence',
        toolName,
        directionLabel: 'Executor → Orchestrator · Định kỳ',
        title: 'Kiểm điểm tiến độ thực thi',
        summary:
          extractSummaryLine(plan) ||
          'Báo cáo tiến độ thực thi định kỳ gửi Orchestrator.',
        markdown: plan,
        status,
      };
    }

    return {
      key,
      index,
      chipLabel: `${num} Báo cáo vướng mắc`,
      semanticKind: 'enter_replan',
      toolName,
      directionLabel: 'Executor → Orchestrator · Cần Re-plan',
      title: 'Tạm dừng · Yêu cầu điều chỉnh Kế hoạch',
      summary:
        extractSummaryLine(plan) ||
        'Bàn giao lại Orchestrator để điều chỉnh kế hoạch.',
      markdown: plan,
      status,
    };
  }

  const isResumeConfirmation =
    hasPrecedingMilestone &&
    /^(?:#+\s*)?(?:remaining plan|execution is on track|on track\b|continue execution|tiếp tục thực thi)/i.test(
      plan.trim()
    );

  if (isResumeConfirmation) {
    return {
      key,
      index,
      chipLabel: `${num} Xác nhận chạy tiếp`,
      semanticKind: 'exit_resume',
      toolName,
      directionLabel: 'Orchestrator → Executor · Tiếp tục',
      title: 'Orchestrator xác nhận đúng hướng · Tiếp tục thực thi',
      summary:
        extractSummaryLine(plan) ||
        'Tiếp tục triển khai các bước còn lại theo kế hoạch.',
      markdown: plan,
      status,
    };
  }

  const isAutoHandoff =
    !pendingApproval &&
    status.status === 'success' &&
    !isApprovedLocally &&
    isAutoHandoffExitToolName(toolName);

  if (isAutoHandoff) {
    const chipBase =
      exitPlanCountSoFar === 0 ? 'Kế hoạch gốc' : 'Kế hoạch cập nhật';
    return {
      key,
      index,
      chipLabel: `${num} ${chipBase}`,
      semanticKind: 'exit_handoff',
      toolName,
      directionLabel: 'Orchestrator → Executor',
      title: extractPlanTitle(plan, 'Kế hoạch thực thi'),
      summary:
        extractSummaryLine(plan) || 'Đã bàn giao kế hoạch xuống Executor.',
      markdown: plan,
      status,
    };
  }

  return {
    key,
    index,
    chipLabel: `${num} Kế hoạch`,
    semanticKind: 'exit_approval',
    toolName,
    directionLabel: pendingApproval ? 'Chờ người dùng duyệt' : 'Đã phê duyệt',
    title: extractPlanTitle(plan, 'Kế hoạch'),
    summary: extractSummaryLine(plan) || 'Bản kế hoạch đề xuất.',
    markdown: plan,
    status,
  };
}

export function extractPlanMilestones(
  entries: PatchTypeWithKey[],
  isApprovedLocally = false
): PlanMilestoneItem[] {
  const rawItems: Array<
    | {
        kind: 'presentation';
        key: string;
        toolName: string;
        plan: string;
        status: ToolStatus;
      }
    | {
        kind: 'simple_enter';
        key: string;
        toolName: string;
        description: string;
        status: ToolStatus;
      }
  > = [];

  let hasPlanPresentation = false;

  for (const entry of entries) {
    if (entry.type !== 'NORMALIZED_ENTRY' || !entry.content) continue;
    const normalized = entry.content as NormalizedEntry;
    if (normalized.entry_type?.type !== 'tool_use') continue;
    const { tool_name, action_type, status } = normalized.entry_type;

    if (
      action_type.action === 'plan_presentation' &&
      action_type.plan.trim().length > 0
    ) {
      hasPlanPresentation = true;
      rawItems.push({
        kind: 'presentation',
        key: entry.patchKey,
        toolName: tool_name,
        plan: action_type.plan,
        status,
      });
    } else if (
      action_type.action === 'other' &&
      /^Enter plan mode/i.test(action_type.description)
    ) {
      rawItems.push({
        kind: 'simple_enter',
        key: entry.patchKey,
        toolName: tool_name,
        description: action_type.description,
        status,
      });
    }
  }

  if (!hasPlanPresentation) {
    return [];
  }

  const milestones: PlanMilestoneItem[] = [];
  let exitPlanCount = 0;

  for (const raw of rawItems) {
    const idx = milestones.length;
    const num = circledNumber(idx + 1);

    if (raw.kind === 'simple_enter') {
      const reason = raw.description
        .replace(/^Enter plan mode:\s*/i, '')
        .trim();
      const isBareEnter =
        !reason || /^enter plan mode$/i.test(raw.description.trim());
      milestones.push({
        key: raw.key,
        index: idx,
        chipLabel: `${num} Bật Plan Mode`,
        semanticKind: 'enter_simple',
        toolName: raw.toolName,
        directionLabel: 'Chế độ Read-only',
        title: 'Chuyển sang chế độ Lên kế hoạch (Read-only)',
        summary: isBareEnter
          ? 'Tạm khóa ghi file để khảo sát codebase trước khi lập Plan.'
          : reason,
        markdown: isBareEnter
          ? 'Đã bật chế độ **Lên kế hoạch (Read-only)** để khảo sát codebase trước khi triển khai.'
          : `Đã bật chế độ **Lên kế hoạch**:\n\n> ${reason}`,
        status: raw.status,
      });
      continue;
    }

    const item = classifySinglePlanMilestone({
      key: raw.key,
      toolName: raw.toolName,
      plan: raw.plan,
      status: raw.status,
      isApprovedLocally,
      hasPrecedingMilestone: milestones.length > 0,
      exitPlanCountSoFar: exitPlanCount,
      index: idx,
    });
    if (
      !isEnterPlanToolName(raw.toolName) &&
      item.semanticKind !== 'exit_resume'
    ) {
      exitPlanCount += 1;
    }
    milestones.push(item);
  }

  return milestones;
}
