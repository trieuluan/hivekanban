import { preferredFollowUp, stageOf } from './ownerFollowUps';
import type { AttentionCard } from '@/shared/hooks/usePlanRuns';
import type { Config } from 'shared/types';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import {
  isAutoTickMessage,
  isGitConfirmationMessage,
  isScheduledWakeupMessage,
  isStartupTick,
} from '../model/autoTick';
import { eligible, localSuffix, cleanSuffix } from './chatSuggestions';

export type Preferences = Pick<
  Config,
  | 'suggestion_provider'
  | 'suggestion_model'
  | 'suggestion_base_url'
  | 'suggestion_ai_first'
  | 'suggestion_long'
>;
const sensitive =
  /(?:\b(?:yes|ok|deploy|merge|push|commit|approve|delete|drop|grant|authorize|rearm|sudo|ssh|reset|remove|execute|publish|ship)\b|đồng ý|xác nhận|cho phép|(?<!trình\s)duyệt|cấp quyền|xoá|xóa|(?<!kế hoạch\s)triển khai|thực thi|chạy lệnh|mở lệnh|đóng lệnh)/iu;
function safe(text: string) {
  return eligible(text) && !sensitive.test(text);
}

const secretOrBidi =
  /[\u202a-\u202e\u2066-\u2069]|\b(?:password|secret|api[_ -]?key|authorization|bearer|private key|access[_ -]?token)\b/i;

export function extractAssistantExcerpt(markdown: string): string {
  const withoutFences = markdown
    .slice(0, 2000)
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/```[\s\S]*$/, '\n');
  for (const rawLine of withoutFences.split('\n')) {
    const cleaned = rawLine
      .replace(/^[#>*+\-\s]+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/[*_~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 3 && !secretOrBidi.test(cleaned)) {
      return cleaned.slice(0, 220);
    }
  }
  return '';
}

export type NextCard = Pick<AttentionCard, 'simple_id' | 'title'> & {
  group: NonNullable<AttentionCard['group']>;
};

export function priorityCard(
  groups: Record<'decision' | 'review' | 'suggestion', AttentionCard[]>,
  issueId?: string
): NextCard | undefined {
  for (const group of ['decision', 'review', 'suggestion'] as const) {
    const card = groups[group].find((c) => !issueId || c.id === issueId);
    if (card) return { group, simple_id: card.simple_id, title: card.title };
  }
}

// Prefer an unresolved point over a status headline. Ignore historical attention
// summaries, which can outlive the authoritative card state.
function actionLine(markdown: string) {
  const lines = markdown
    .slice(0, 8000)
    .replace(/```[\s\S]*?```/g, '')
    .replace(/```[\s\S]*$/, '')
    .split('\n');
  let action = '';
  for (const raw of lines) {
    const line = extractAssistantExcerpt(raw);
    if (/^(needs you|cần bạn)\s*:/i.test(line)) break;
    if (!line || !eligible(line) || /^(active|this tick)\s*:/i.test(line))
      continue;
    if (
      /^(?:done|completed|đã hoàn (?:tất|thành)|xong)|(?:no (?:remaining|further)|nothing left|không còn|không cần thêm|all tests passed|tests passed|đã (?:sửa|khắc phục) (?:xong )?lỗi)/i.test(
        line
      ) &&
      !/\?|\bbut\b|nhưng|vẫn còn/i.test(line)
    )
      continue;
    if (/^(?:0 failed|0 tests? failed|no failures|không còn lỗi)/i.test(line))
      continue;
    if (/\?$/.test(line)) return line;
    if (
      /\b(?:failed|failing|blocked|unresolved|pending|remaining|next steps?|untested|proposal|proposed|open findings?)\b|thất bại|vẫn lỗi|đang lỗi|gặp lỗi|chưa (?:xong|kiểm|test|hoàn|xử lý)|còn (?:lại|lỗi|thiếu)|bước tiếp theo|đề xuất|đang chặn|bị chặn/i.test(
        line
      )
    )
      action = line;
  }
  return action;
}

function category(text: string) {
  if (/fail|blocked|lỗi|error|thất bại|bị chặn/i.test(text)) return 'failure';
  if (/test|kiểm thử|passed|chưa kiểm tra/i.test(text)) return 'tests';
  if (/review|rà soát|đánh giá/i.test(text)) return 'review';
  if (/plan|proposal|proposed|kế hoạch|đề xuất/i.test(text)) return 'plan';
  return '';
}

// Keep comparisons local. A fresh execution ID does not mean a new question.
function normalizedPrompt(text: string) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, ' ')
    .trim();
}

function alreadyAsked(history: string[], candidate: string) {
  const key = normalizedPrompt(candidate);
  return history.some((message) => normalizedPrompt(message) === key);
}

function decisionCue(markdown: string, id: string) {
  const text = markdown
    .slice(0, 8000)
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/[*`]/g, '');
  const mentionsCard = text.split(/[^\w-]+/).includes(id);
  const option = text.match(
    /\b([A-Z](?:\s*\+\s*[A-Z]){0,5})\s*\((?:đề xuất|recommended)\)/iu
  )?.[1];
  const priority = text
    .match(
      /(?:ưu tiên (?:điều tra|kiểm tra)|investigate first|priority)\s*:?\s+([\p{L}\d _-]{3,46})(?=[,.\n;]|$)/iu
    )?.[1]
    ?.trim();
  return {
    mentionsCard,
    option,
    priority: priority && safe(priority) ? priority : undefined,
    choices:
      /(?:\d+ quyết định|các lựa chọn|lựa chọn thực tế|options:|\d+ decisions)|(?:^|\n)\s*[-*]?\s*B[.)]\s/iu.test(
        text
      ),
  };
}

export function conversation(
  entries: PatchTypeWithKey[],
  card?: NextCard,
  scope = ''
) {
  let native = '';
  let cue: ReturnType<typeof decisionCue> | undefined;
  let stage: ReturnType<typeof stageOf>;
  let reply = '',
    action = '',
    turn = '',
    previous = '',
    latest = true,
    automatic = false;
  const history: string[] = [];
  let learned = '',
    foundUser = false;
  for (
    let i = entries.length - 1;
    i >= Math.max(0, entries.length - 80) && history.length < 12;
    i--
  ) {
    const item = entries[i];
    if (item.type !== 'NORMALIZED_ENTRY') continue;
    const { entry_type, content } = item.content;
    if (entry_type.type === 'assistant_message') {
      const line = extractAssistantExcerpt(content);
      if (latest) {
        reply = line;
        if (card) cue = decisionCue(content, card.simple_id);
        action = actionLine(content);
        stage = stageOf(content.slice(-2000));
        const prediction = item.nativeSuggestion?.trim();
        if (prediction && safe(prediction) && !secretOrBidi.test(prediction))
          native = prediction;
        turn = item.executionProcessId + ':' + item.patchKey;
        latest = false;
      } else if (
        !learned &&
        previous &&
        category(reply) &&
        category(line) === category(reply) &&
        safe(previous)
      )
        learned = previous;
      previous = '';
    } else if (entry_type.type === 'user_message') {
      latest = false;
      const auto =
        isStartupTick(content) ||
        isAutoTickMessage(content) ||
        isScheduledWakeupMessage(content) ||
        isGitConfirmationMessage(content);
      if (!foundUser) automatic = auto;
      foundUser = true;
      previous = !auto && eligible(content) ? content : '';
      if (previous) history.push(previous);
    } else if (['tool_use', 'error_message'].includes(entry_type.type))
      latest = false;
  }
  if (automatic || !turn) {
    stage = undefined;
    native = '';
  }
  const habit =
    card || action.endsWith('?') ? '' : preferredFollowUp(scope, stage);
  return {
    stage,
    cue: automatic ? undefined : cue,
    automatic,
    native,
    habit,
    reply: automatic ? '' : reply,
    turn,
    history,
    learned,
    action: automatic ? '' : action,
    card: turn ? card : undefined,
  };
}

export function nextContext(
  info: ReturnType<typeof conversation>,
  sentTurn: string
) {
  if (!info.turn || info.turn === sentTurn) return '';
  if (info.card) {
    const { simple_id, group, title } = info.card;
    // Native suggestions and earlier messages may arrive after the card.
    // Invalidate the editor's saved suffix even if the turn ID is unchanged.
    return JSON.stringify([
      simple_id,
      group,
      safe(title) ? title.slice(0, 100) : '',
      info.cue,
      info.native,
      info.history,
    ]);
  }
  return info.native || info.habit || info.action;
}

export function localPrompt(
  info: ReturnType<typeof conversation>,
  vi: boolean,
  role = 'captain'
) {
  if (info.card) {
    const id = info.card.simple_id;
    if (role === 'crew') {
      const topic = info.cue?.priority;
      if (topic)
        return vi
          ? `Với ${id}, cần kiểm tra gì để xác định nguyên nhân của ${topic}?`
          : `What checks would isolate the cause of ${topic} in ${id}?`;
      return vi
        ? `Còn điểm nào trong ${id} chưa đủ bằng chứng và cách kiểm tra là gì?`
        : `What evidence is missing for ${id} and how can we verify it?`;
    }
    switch (info.card.group) {
      case 'decision':
        if (info.cue?.mentionsCard && info.cue.option)
          return vi
            ? `Vì sao bạn đề xuất ${info.cue.option} cho ${id} thay vì các phương án khác?`
            : `Why recommend ${info.cue.option} over the alternatives for ${id}?`;
        if (info.cue?.mentionsCard && info.cue.choices)
          return vi
            ? `Với ${id}, rủi ro chính của từng phương án là gì?`
            : `What are the main risks of each option for ${id}?`;
        return vi
          ? `Với ${id}, mình cần quyết định gì và có những lựa chọn nào?`
          : `What decision is needed for ${id} and what are the options?`;
      case 'review':
        return vi
          ? `Đối chiếu kết quả ${id} với yêu cầu và nêu phần còn thiếu nhé`
          : `Compare ${id} with its requirements and flag any gaps.`;
      case 'suggestion':
        return vi
          ? `Đề xuất cho ${id} giải quyết vấn đề gì?`
          : `What problem would the suggestion for ${id} solve?`;
    }
  }
  if (info.habit) return info.habit;
  if (!info.action) return '';
  if (
    info.learned &&
    category(info.action) &&
    category(info.action) === category(info.reply)
  )
    return info.learned;
  switch (category(info.action)) {
    case 'tests':
      return vi
        ? 'Còn trường hợp nào chưa được kiểm thử?'
        : 'Which cases still need tests?';
    case 'failure':
      return vi
        ? 'Phân tích nguyên nhân và đề xuất cách sửa nhé'
        : 'What caused this and how would you fix it?';
    case 'plan':
      return vi
        ? 'Rà lại rủi ro của phương án này nhé'
        : 'What risks does this plan have?';
    case 'review':
      return vi
        ? 'Ưu tiên xử lý vấn đề nào trước?'
        : 'Which finding should we address first?';
    default:
      return info.action.endsWith('?')
        ? vi
          ? 'Bạn đề xuất lựa chọn nào và vì sao?'
          : 'Which option do you recommend and why?'
        : '';
  }
}

// Share only next-turn results across editor remounts. Never retain typed drafts here.
type Prediction = { value: string; expires: number; attention: string };
const predictions = new Map<string, Prediction>();

export class SuggestionService {
  private lastPrediction = '';
  private cache = new Map<string, string>();
  private retryAfter = 0;
  private lastCli = 0;
  constructor(
    private prefs: Preferences,
    private sessionId?: string
  ) {}
  async suggest(
    prefix: string,
    info: ReturnType<typeof conversation>,
    role: string,
    workspace: string,
    vi: boolean,
    signal: AbortSignal,
    nativeSession = false
  ) {
    if (signal.aborted) return '';
    const next = !prefix;
    if (next && !nextContext(info, '')) return '';
    const {
      suggestion_provider: provider,
      suggestion_model: model,
      suggestion_base_url: base_url,
      suggestion_long: long,
      suggestion_ai_first: aiFirst,
    } = this.prefs;
    const limit = long ? 160 : 96;
    const fresh = (text: string) => !next || !alreadyAsked(info.history, text);
    if (next) {
      if (
        info.native &&
        info.native.length <= limit &&
        fresh(info.native) &&
        (!info.card ||
          info.native.split(/[^\w-]+/).includes(info.card.simple_id) ||
          ((role === 'crew' || info.cue?.mentionsCard) &&
            !/\b[A-Z][\w-]*-\d+\b/i.test(info.native)))
      )
        return info.native;
      if (info.habit && !info.card && fresh(info.habit)) return info.habit;
      if (!info.action && !info.card) return '';
    }
    const local = next
      ? localPrompt(info, vi, role)
      : localSuffix(prefix, info.history);
    const fallback =
      local.length <= limit && safe(prefix + local) && fresh(local)
        ? local
        : '';
    if (
      (next &&
        (info.automatic ||
          (info.card &&
            ((!info.action && !info.cue?.option && !info.cue?.priority) ||
              !aiFirst ||
              (role === 'captain' && !info.cue?.mentionsCard))) ||
          (info.learned && fallback) ||
          (provider === 'claude' && !model.trim() && nativeSession))) ||
      provider === 'local' ||
      (!aiFirst && fallback)
    )
      return fallback;
    const context = JSON.stringify({
      role,
      workspace: eligible(workspace) ? workspace.slice(0, 80) : undefined,
      previous: info.history.find(safe)?.slice(0, 220),
      reply: eligible(info.reply) ? info.reply : undefined,
      unresolved: next ? info.action : undefined,
      attention:
        next && info.card
          ? {
              id: info.card.simple_id,
              group: info.card.group,
              option: info.cue?.option,
            }
          : undefined,
      language: vi ? 'vi' : 'en',
    });
    const id = JSON.stringify([info.turn, vi, context, prefix]);
    const hit = this.cache.get(id);
    if (hit !== undefined) return fresh(hit) ? hit : fallback;
    const cli = ['claude', 'codex', 'gemini'].includes(provider);
    if (
      Date.now() < this.retryAfter ||
      (cli && this.lastCli > 0 && Date.now() - this.lastCli < 4000)
    )
      return fallback;
    // Only one paid prediction per turn, including cancelled requests and
    // providers returning no answer. Typing completions keep a separate cache.
    let prediction: Prediction | undefined;
    if (next && this.sessionId) {
      const key = JSON.stringify([
        this.sessionId,
        role,
        info.turn,
        provider,
        model,
        base_url,
        long,
        aiFirst,
        vi,
      ]);
      const attention = info.card
        ? info.card.simple_id + ':' + info.card.group
        : '';
      const cached = predictions.get(key);
      if (cached && cached.expires > Date.now())
        return cached.attention === attention && fresh(cached.value)
          ? cached.value
          : fallback;
      prediction = { attention, value: fallback, expires: Date.now() + 600000 };
      if (predictions.size >= 32)
        predictions.delete(predictions.keys().next().value!);
      predictions.set(key, prediction);
    }
    if (next) {
      if (this.lastPrediction === info.turn) return fallback;
      this.lastPrediction = info.turn;
    }
    if (cli) this.lastCli = Date.now();
    let result = fallback;
    let shouldCache = false;
    try {
      const response = await fetch('/api/chat-suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(cli ? 11000 : 7000),
        ]),
        body: JSON.stringify({
          provider,
          model,
          base_url,
          prefix,
          context,
          next,
        }),
      });
      if (!response.ok) throw new Error('unavailable');
      const { data } = await response.json();
      if (!data) {
        this.retryAfter = Date.now() + 4000;
      } else if (typeof data === 'string' && data.length <= limit) {
        shouldCache = true;
        const suffix = next ? data.trim() : cleanSuffix(prefix, data);
        if (suffix && safe(prefix + suffix) && fresh(suffix)) result = suffix;
      }
    } catch {
      if (!signal.aborted) this.retryAfter = Date.now() + 15000;
    }
    if (signal.aborted) return '';
    if (prediction) prediction.value = result;
    if (shouldCache) {
      if (this.cache.size >= 32)
        this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(id, result);
    }
    return result;
  }
}
