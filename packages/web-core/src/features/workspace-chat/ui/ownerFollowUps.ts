// Local-only intent IDs. Never persist drafts, replies, card titles or model output.
const examples = {
  publishChanges: ['commit/push', 'commit and push', 'commit rồi push'],
  investigate: [
    'review kỹ lại đi',
    'phân tích nguyên nhân giúp tôi',
    'investigate the root cause',
  ],
  implement: [
    'ok triển khai đi',
    'triển khai đi',
    'implement the plan',
    'ok triển khai theo đề xuất đi',
  ],
  propose: ['đề xuất phương án đi', 'suggest a solution'],
  design: [
    'lập kế hoạch đi',
    'lập kế hoạch và tiêu chí nghiệm thu nhé',
    'write an implementation plan',
  ],
  verify: ['test lại nhé', 'chạy test lại đi', 'run the tests'],
  inspect: ['review lại đi', 'review the changes'],
} as const;
type Intent = keyof typeof examples;
const allowed = {
  diagnosed: ['propose', 'inspect'],
  proposal: ['design', 'inspect'],
  tested: ['publishChanges', 'inspect'],
  changed: ['verify', 'inspect'],
  plan: ['implement', 'inspect'],
  failure: ['investigate'],
} satisfies Record<string, Intent[]>;
export type Stage = keyof typeof allowed;

export type Progress = Stage | 'finished' | 'restricted';

// Require evidence of a delivered plan, change or test result. A request for
// one, a quoted command or a list of future tests is insufficient.
export function stageOf(
  reply: string,
  request = '',
  previous = '',
  previousRequest = ''
): Progress | undefined {
  const text = reply
    .slice(0, 12000)
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/[*`]/g, '');
  const plan = /kế hoạch|implementation plan|action plan/iu;
  const criteria =
    /(?:nghiệm thu|acceptance criteria|definition of done)\s*[:：\n]\s*\S/iu;
  const delivered =
    criteria.test(text) && (plan.test(text) || plan.test(request));
  // Conditions inside an individual option describe the work, not the
  // status of the whole plan. Keep global constraints and closing notes.
  const status = delivered
    ? text
        .split('\n')
        .filter((line) => !/^(?:\s*[-•]|\s{2,}|\|)/.test(line))
        .join('\n')
    : text;
  const limits =
    previousRequest.slice(0, 2000) +
    '\n' +
    request.slice(0, 2000) +
    '\n' +
    (delivered
      ? status.replace(/\b[A-Z] (?:chỉ đọc|is read-only)/gu, '')
      : status);
  if (
    /\b(?:failed|blocked|failing)\b|thất bại|vẫn lỗi|bị chặn|không (?:đạt|pass)|tests? did not pass/iu.test(
      status.replace(/\b0 failed\b/gi, '')
    )
  )
    return 'failure';
  if (
    /\b(?:pushed|deployed|merged|committed)\b|đã (?:commit|push|deploy|merge)|không còn (?:việc|gì)|nothing left/iu.test(
      status
    )
  )
    return 'finished';
  if (
    /chỉ[- ]đọc|read[- ]only|chỉ (?:lập kế hoạch|phân tích|review)|plan only|không (?:được )?(?:commit|push|triển khai|sửa code)|do not (?:commit|push|implement|edit)|chưa được (?:triển khai|sửa code)|chờ (?:bạn )?(?:duyệt|phê duyệt)|pending approval/iu.test(
      limits
    )
  )
    return 'restricted';
  const changed =
    /\b(?:implemented|fixed|refactored)\b|đã (?:triển khai|sửa|cập nhật|refactor)/iu;
  const passed =
    /\b(?:tests? passed|passed all tests|all tests pass)\b|(?:tests?|kiểm thử)\s+(?:đều |đã )?(?:đạt|qua\b|pass\b|thành công)/iu.test(
      status
    );
  const unverified =
    /chưa (?:chạy )?(?:test|kiểm thử)|tests? (?:not run|skipped)|not tested|chưa đạt|chưa pass|\bskipped\b/iu.test(
      status
    );
  if (/\bnot (?:implemented|fixed|refactored)\b/iu.test(status)) return;
  if (
    changed.test(status) ||
    (passed && changed.test(previous) && /test|kiểm thử/iu.test(request))
  ) {
    if (passed && !unverified) return 'tested';
    return 'changed';
  }
  if (
    delivered &&
    !/chưa (?:có|đủ) (?:kế hoạch|tiêu chí)|missing acceptance criteria/iu.test(
      text
    )
  )
    return 'plan';
  if (
    /(?:đề xuất|phương án|proposal|recommendation)\s*[:：]\s*\S|\((?:đề xuất|recommended)\)|\bi recommend\b/iu.test(
      text
    )
  )
    return 'proposal';
  if (/(?:nguyên nhân(?: gốc)?|root cause)\s*:\s*\S/iu.test(text))
    return 'diagnosed';
}

export function learningStage(
  progress: Progress | undefined
): Stage | undefined {
  return progress === 'finished' || progress === 'restricted'
    ? undefined
    : progress;
}

// Only locally constructed drafts may contain an implementation or publish
// request. No assistant prose, model output or free-form stored text is copied.
export function progressDraft(
  stage: Stage | undefined,
  option: string | undefined,
  role: string,
  vi: boolean,
  cardId?: string,
  readOnly?: string
) {
  const choice =
    option && /^[A-Z](?:\+[A-Z]){0,5}$/.test(option) ? ' ' + option : '';
  const target =
    cardId && /^[A-Z][\w-]*-\d+$/i.test(cardId) ? ' (' + cardId + ')' : '';
  const qualifier =
    readOnly &&
    /^[A-Z]$/.test(readOnly) &&
    choice.trim().split('+').includes(readOnly)
      ? vi
        ? `, giữ ${readOnly} chỉ đọc`
        : `, keep ${readOnly} read-only`
      : '';
  switch (stage) {
    case 'failure':
      return vi
        ? 'Phân tích nguyên nhân và đề xuất cách sửa nhé'
        : 'What caused this and how would you fix it?';
    case 'diagnosed':
      return vi
        ? 'Đề xuất phương án xử lý nhé'
        : 'Suggest a fix for the root cause.';
    case 'proposal':
      return vi
        ? `Lập kế hoạch${choice}${target} và tiêu chí nghiệm thu nhé`
        : `Outline the plan${choice}${target} and acceptance criteria.`;
    case 'plan':
      return role === 'captain'
        ? vi
          ? `Ok, tạo card và giao Crew triển khai${choice}${qualifier} theo kế hoạch nhé`
          : `Create cards and assign the plan${choice} to Crew${qualifier}.`
        : vi
          ? `Triển khai${choice} theo kế hoạch${qualifier} và kiểm thử lại nhé`
          : `Implement the plan${choice}${qualifier} and run the tests.`;
    case 'changed':
      return vi
        ? 'Rà kỹ và kiểm thử lại nhé'
        : 'Review the changes and run the tests.';
    case 'tested':
      return 'commit/push';
    default:
      return '';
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
  progress: Progress | undefined,
  text: string,
  contextualDraft = ''
) {
  const stage = learningStage(progress);
  if (!scope || !stage) return;
  const input = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, '')
    .replace(/\s+/g, ' ');
  // A matching local draft represents the stage's default intent.
  // Never save its option, card ID or free-form owner edits.
  let id =
    contextualDraft && text.trim() === contextualDraft
      ? permitted(stage)[0] + '-0'
      : '';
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
export function preferredFollowUp(
  scope: string,
  progress: Progress | undefined
) {
  const stage = learningStage(progress);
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
