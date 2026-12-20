export const PLAN_MODE_START = '<!-- vk:plan-mode:start -->';
export const PLAN_MODE_END = '<!-- vk:plan-mode:end -->';

const NATIVE_PLAN_EXECUTORS = new Set([
  'CLAUDE_CODE',
  'CLAUDE_CODE_HEADED',
  'CODEX',
  'ANTIGRAVITY',
]);

export function executorSupportsNativePlanPolicy(
  executor: string | null | undefined
): boolean {
  if (!executor) return false;
  return NATIVE_PLAN_EXECUTORS.has(executor.trim().toUpperCase());
}

export function buildPlanModeInstructionBlock(): string {
  return [
    PLAN_MODE_START,
    '## Chế độ Lên Plan (Read-Only trước khi Code)',
    '- CHỈ đọc và khảo sát codebase để thiết kế kế hoạch kỹ thuật. **TUYỆT ĐỐI KHÔNG sửa, tạo mới hoặc xoá bất kỳ file mã nguồn nào trong git repository, và không chạy lệnh thay đổi code/migration.**',
    '- Ghi bản kế hoạch chi tiết chuẩn Markdown (chia mục `## ...`, nêu rõ các file liên quan kèm dòng tham chiếu, luồng dữ liệu, và danh sách kiểm thử xác minh) vào `$HIVEKANBAN_ARTIFACTS_DIR/plan.md`.',
    '- Nếu yêu cầu có liên quan đến giao diện UI/UX hoặc màn hình, hãy tạo thêm mockup HTML/CSS tương tác tự chạy được vào `$HIVEKANBAN_ARTIFACTS_DIR/mockup.html` để người dùng xem trực tiếp trên Browser tab.',
    '- Tóm tắt ngắn gọn các ý chính trong Chat và DỪNG LẠI chờ người dùng duyệt trên Right Workbench trước khi bắt đầu code.',
    PLAN_MODE_END,
  ].join('\n');
}

const PLAN_MODE_BLOCK_RE =
  /<!-- vk:plan-mode:start -->[\s\S]*?<!-- vk:plan-mode:end -->/;

export function extractPlanModeBlock(content: string): string | null {
  const match = PLAN_MODE_BLOCK_RE.exec(content);
  return match ? match[0] : null;
}

export function stripPlanModeBlock(content: string): string {
  return content.replace(PLAN_MODE_BLOCK_RE, '').trim();
}

export function buildPlanApprovalFollowUpPrompt(opts?: {
  planPath?: string;
  hasMockup?: boolean;
  isInlinePlan?: boolean;
}): string {
  const next =
    'Tiếp tục triển khai và kiểm thử trong phạm vi đã được cấp. Đối chiếu context_status trước khi thực thi. Phân biệt giới hạn do Owner đặt với đề xuất của agent. Không tự chia nhỏ quyền, không chạy lại bước đã đạt.';
  if (opts?.isInlinePlan) {
    return `Bản kế hoạch vừa trình bày đã được duyệt. ${next}`;
  }
  const planPath = opts?.planPath?.trim() || 'plan.md';
  const mockupNote = opts?.hasMockup ? ' (cùng mockup giao diện đi kèm)' : '';
  return `Kế hoạch tại \`$HIVEKANBAN_ARTIFACTS_DIR/${planPath}\`${mockupNote} đã được duyệt. ${next}`;
}

export function buildInterruptedPlanContinuationPrompt(opts?: {
  planPath?: string;
  isInlinePlan?: boolean;
}): string {
  if (opts?.isInlinePlan) {
    return 'Phiên thực thi trước bị dừng giữa chừng. Hãy kiểm tra `git status` / `git diff` và các file trong worktree để nắm những phần đã làm xong, sau đó tiếp tục hoàn thành các bước còn dở theo kế hoạch (không làm đè lại từ đầu) và chạy kiểm thử xác minh.';
  }
  const planPath = opts?.planPath?.trim() || 'plan.md';
  return `Phiên thực thi trước bị dừng giữa chừng. Hãy kiểm tra \`git status\` / \`git diff\` và đối chiếu với kế hoạch tại \`$HIVEKANBAN_ARTIFACTS_DIR/${planPath}\` để nắm phần đã làm xong, sau đó tiếp tục hoàn thành phần còn dở (không làm đè lại từ đầu) và chạy kiểm thử xác minh.`;
}
