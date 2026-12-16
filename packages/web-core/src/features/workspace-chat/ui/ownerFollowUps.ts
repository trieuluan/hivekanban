// Local-only intent IDs. Never persist drafts, replies, card titles or model output.
const examples = {
  publishChanges: ['commit/push', 'commit and push', 'commit rồi push'],
  investigate: [
    'review kỹ lại đi',
    'phân tích nguyên nhân giúp tôi',
    'investigate the root cause',
  ],
  implement: ['ok triển khai đi', 'triển khai đi', 'implement the plan'],
  verify: ['test lại nhé', 'chạy test lại đi', 'run the tests'],
  inspect: ['review lại đi', 'review the changes'],
} as const;
type Intent = keyof typeof examples;
const allowed = {
  tested: ['publishChanges', 'inspect'],
  changed: ['verify', 'inspect'],
  plan: ['implement', 'inspect'],
  failure: ['investigate'],
} satisfies Record<string, Intent[]>;
export type Stage = keyof typeof allowed;

export function stageOf(reply: string): Stage | undefined {
  if (/\b(?:failed|blocked|failing)\b|thất bại|vẫn lỗi|bị chặn/iu.test(reply))
    return 'failure';
  if (
    /\b(?:pushed|deployed|merged|committed)\b|đã (?:commit|push|deploy|merge)|không (?:được )?(?:commit|push)|do not (?:commit|push)|chưa (?:test|kiểm thử)|tests? (?:not run|skipped)/iu.test(
      reply
    )
  )
    return;
  if (/đề xuất|kế hoạch|proposed|proposal|implementation plan/iu.test(reply))
    return 'plan';
  if (
    /\b(?:implemented|fixed|updated|changed|refactored)\b|đã (?:triển khai|sửa|cập nhật|refactor)/iu.test(
      reply
    )
  ) {
    return /tests? passed|passed all tests|test.*(?:đạt|qua|pass)|kiểm thử.*(?:đạt|qua)/iu.test(
      reply
    )
      ? 'tested'
      : 'changed';
  }
}

function key(scope: string, stage: Stage) {
  return 'hivekanban:follow-up:v1:' + scope + ':' + stage;
}
function recent(scope: string, stage: Stage): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(key(scope, stage)) ?? '[]');
    return Array.isArray(value) ? value.slice(-3) : [];
  } catch {
    return [];
  }
}
const permitted = (stage: Stage): readonly Intent[] => allowed[stage];

export function recordFollowUp(
  scope: string,
  stage: Stage | undefined,
  text: string
) {
  if (!scope || !stage) return;
  const input = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, '')
    .replace(/\s+/g, ' ');
  let id = '';
  for (const intent of permitted(stage)) {
    const index = examples[intent].findIndex((x) => x === input);
    if (index >= 0) id = intent + '-' + index;
  }
  try {
    const ids = recent(scope, stage);
    if (id || ids.length)
      localStorage.setItem(
        key(scope, stage),
        JSON.stringify([...ids.slice(-2), id])
      );
  } catch {
    /* Storage may be disabled. */
  }
}
export function preferredFollowUp(scope: string, stage: Stage | undefined) {
  if (!scope || !stage) return '';
  const ids = recent(scope, stage);
  const last = ids.at(-1);
  if (!last || ids.filter((id) => id === last).length < 2) return '';
  for (const intent of permitted(stage)) {
    const phrase = examples[intent].find((_, i) => intent + '-' + i === last);
    if (phrase) return phrase;
  }
  return '';
}
