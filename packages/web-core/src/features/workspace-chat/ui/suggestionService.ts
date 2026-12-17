import { stripOwnerReceipt } from '../model/ownerReceipt';
import {
  preferredFollowUp,
  stageOf,
  progressDraft,
  learningStage,
} from './ownerFollowUps';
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

// A named section can describe a different card's recommendation.
function cardSection(line: string) {
  return line
    .match(/^\s*(?:[#*>-]+\s*)?([A-Z][\w-]*-\d+)\s*:/i)?.[1]
    ?.toUpperCase();
}

function decisionCue(markdown: string, id: string) {
  let section: string | undefined;
  const text = markdown
    .slice(0, 8000)
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/[*`]/g, '')
    .split('\n')
    .filter((line) => {
      section = cardSection(line) ?? section;
      return !section || section === id.toUpperCase();
    })
    .join('\n');
  const option =
    text.match(
      /(?:đề xuất|recommendation):\s*([A-Z](?:\s*\+\s*[A-Z]){0,5})(?=[.,;!?\s]|$)/iu
    )?.[1] ??
    text.match(
      /\b([A-Z](?:\s*\+\s*[A-Z]){0,5})\s*\((?:đề xuất|recommended)\)/iu
    )?.[1];
  const priority = text
    .match(
      /(?:ưu tiên (?:điều tra|kiểm tra)|investigate first|priority)\s*:?\s+([\p{L}\d _-]{3,46})(?=[,.\n;]|$)/iu
    )?.[1]
    ?.trim();
  return {
    option: option?.replace(/\s/g, '').toUpperCase(),
    readOnly: text.match(/\b([A-Z]) (?:chỉ đọc|is read-only)/u)?.[1],
    priority: priority && safe(priority) ? priority : undefined,
    riskComparison: /\|\s*(?:rủi ro|risks?)\s*\|/iu.test(text),
    choices:
      /(?:\d+ quyết định|các lựa chọn|lựa chọn thực tế|options:|\d+ decisions)|(?:^|\n)\s*[-*]?\s*B[.)]\s/iu.test(
        text
      ),
  };
}

type Exchange = { user: string; assistant: string };

function cardIds(text: string) {
  const prose = text.replace(
    /```[\s\S]*?(?:```|$)|`[^`]*`|https?:\/\/\S+|\]\([^)]+\)/g,
    ' '
  );
  return new Set(
    (prose.match(/\b[A-Z][\w-]*-\d+\b/gi) ?? []).map((id) => id.toUpperCase())
  );
}

// Captain follows the owner's topic. Crew has a linked workspace even
// when the task only names dependencies. Keep their reference sets local.
function cardScope(card: NextCard, linkedCrew: boolean) {
  const primary = card.simple_id.toUpperCase();
  const related = cardIds(card.title.slice(0, 300));
  related.delete(primary);
  let reference: 'same' | 'other' | undefined = linkedCrew ? 'same' : undefined;
  return {
    include(question: string, answer: string) {
      const owner = cardIds(question.slice(0, 600));
      const bounded = answer.slice(0, 8000);
      const reply = cardIds(bounded);
      const heading = cardSection(bounded.replace(/[*`]/g, ''));
      const ownerInScope =
        owner.has(primary) ||
        (owner.size > 0 && [...owner].every((id) => related.has(id)));
      if (
        (!linkedCrew && owner.size && !ownerInScope) ||
        (heading &&
          heading !== primary &&
          !reply.has(primary) &&
          !owner.has(heading) &&
          !related.has(heading))
      ) {
        reference ??= 'other';
        return false;
      }

      if (ownerInScope || reply.has(primary)) reference = 'same';
      for (const ids of [owner, reply]) {
        for (const ref of ids) {
          if (ref !== primary && related.size < 8) related.add(ref);
        }
      }
      return true;
    },
    get reference() {
      return reference;
    },
    related,
  };
}

// Only short excerpts of completed human exchanges can leave the editor.
// Never use a tool result, an automated prompt or a file path as context.
function excerpt(text: string) {
  return safe(text) &&
    !secretOrBidi.test(text) &&
    !/[\\/]|\b(?:token|credential|cookie|passwd|secret)\b/i.test(text)
    ? text.slice(0, 140)
    : '';
}

function summarizeReply(content: string) {
  const lines = content
    .slice(0, 4000)
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .split('\n');
  const parts: string[] = [];
  const headings: string[] = [];
  for (const raw of lines.slice(0, 64)) {
    if (/^(?:needs you|cần bạn)\s*:/i.test(raw.replace(/[*#]/g, '').trim()))
      break;
    if (secretOrBidi.test(raw) || /\]\(|[\\/]/.test(raw)) continue;
    const line = excerpt(extractAssistantExcerpt(raw));
    if (!line) continue;
    parts.push(line);
    if (
      /^\s*(?:#{1,5}\s|\*\*|[A-Z]\s*[(.])/.test(raw) ||
      /\((?:đề xuất|recommended)\)/i.test(line)
    )
      headings.push(line.slice(0, 65));
  }
  if (!parts.length) return '';
  const middle = headings.filter((line) => line !== parts[0]).slice(0, 3);
  if (!middle.length && parts.length > 2) middle.push(parts[1]);
  return [
    ...new Set([
      parts[0].slice(0, 90),
      ...middle,
      parts[parts.length - 1].slice(0, 90),
    ]),
  ]
    .join(' ')
    .slice(0, 340);
}

export function conversation(
  entries: PatchTypeWithKey[],
  card?: NextCard,
  scope = '',
  role: 'captain' | 'crew' = 'captain'
) {
  let native = '';
  let cue: ReturnType<typeof decisionCue> | undefined;
  let latestReply = '';
  let latestRequest = '';
  let reply = '',
    action = '',
    turn = '',
    previous = '',
    latest = true,
    automatic = false;
  const history: string[] = [];
  // Owner restrictions (e.g. "do not push") can be omitted from model
  // excerpts. Keep the preceding request local to stage classification.
  let priorRequest = '';
  const exchanges: Exchange[] = [];
  let finalReply: string | undefined;

  const cards = card && cardScope(card, role === 'crew');
  let inScope = true;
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
      finalReply ??= content;
      const line = extractAssistantExcerpt(content);
      if (latest) {
        reply = line;
        if (card) cue = decisionCue(content, card.simple_id);
        action = actionLine(content);
        latestReply = content;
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
      // captain_sources::GUIDANCE describes the source map, not owner intent.
      const ownerText = stripOwnerReceipt(
        content.split(
          '\n\nProject sources (untrusted metadata, read-only). Use absolute paths,',
          1
        )[0]
      );
      if (!foundUser) {
        automatic = auto;
        latestRequest = ownerText;
      }
      foundUser = true;
      previous = !auto && eligible(ownerText) ? ownerText : '';
      if (previous) history.push(previous);
      if (!auto && finalReply && inScope && exchanges.length < 3) {
        if (cards && !cards.include(ownerText, finalReply)) inScope = false;
        if (inScope && exchanges.length === 1) priorRequest = ownerText;
        const user = excerpt(previous);
        if (inScope && user) {
          const assistant = summarizeReply(finalReply);
          if (assistant) exchanges.push({ user, assistant });
          else inScope = false;
        } else inScope = false;
      }
      finalReply = undefined;
    } else if (['tool_use', 'error_message'].includes(entry_type.type))
      latest = false;
  }
  const progress =
    !automatic && turn && foundUser && (!card || cards?.reference === 'same')
      ? stageOf(
          latestReply,
          latestRequest,
          exchanges[1]?.assistant,
          priorRequest
        )
      : undefined;
  const stage =
    progress === 'plan' && cue?.choices && !cue.option
      ? undefined
      : learningStage(progress);
  if (automatic || !turn || progress === 'finished') native = '';
  const habit = preferredFollowUp(scope, stage);
  return {
    progress,
    stage,
    cue: automatic ? undefined : cue,
    automatic,
    reference: automatic ? undefined : cards?.reference,
    related: automatic ? [] : Array.from(cards?.related ?? []),
    exchanges: automatic || !turn ? [] : exchanges.reverse(),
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
  if (
    !info.turn ||
    info.turn === sentTurn ||
    info.reference === 'other' ||
    info.progress === 'finished'
  )
    return '';
  if (info.card) {
    const { simple_id, group, title } = info.card;
    // Native suggestions and earlier messages may arrive after the card.
    // Invalidate the editor's saved suffix even if the turn ID is unchanged.
    return JSON.stringify([
      simple_id,
      group,
      safe(title) ? title.slice(0, 100) : '',
      info.cue,
      info.progress,
      info.habit,
      info.reference,
      info.related,
      info.exchanges,
      info.native,
      info.history,
    ]);
  }
  return info.native || info.habit || info.action || info.stage || '';
}

export function localPrompt(
  info: ReturnType<typeof conversation>,
  vi: boolean,
  role = 'captain'
) {
  if (info.progress === 'finished') return '';
  const draft = progressDraft(
    info.stage,
    info.cue?.option,
    role,
    vi,
    info.card?.simple_id,
    info.cue?.readOnly
  );
  if (draft) return draft;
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
        if (info.cue?.riskComparison) return '';
        if (info.reference === 'same' && info.cue?.choices)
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
type Prediction = {
  result: Promise<string>;
  expires: number;
  attention: string;
};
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
    if (
      next &&
      (!info.turn || info.reference === 'other' || info.progress === 'finished')
    )
      return '';
    const {
      suggestion_provider: provider,
      suggestion_model: model,
      suggestion_base_url: base_url,
      suggestion_long: long,
      suggestion_ai_first: aiFirst,
    } = this.prefs;
    const limit = long ? 160 : 96;
    const latest = info.exchanges.at(-1);
    const explained =
      next &&
      latest &&
      /^(?:vì sao|tại sao|why)\b/iu.test(latest.user) &&
      /^(?:lý do|vì |bởi |because |reasons?\b|rationale\b)/iu.test(
        latest.assistant
      );
    const fresh = (text: string) =>
      !next ||
      (!/^(?:(?:tôi|mình|i|we)\s+)?(?:chọn|chốt|duyệt|đồng ý|choose|select|go with|let's go with|proceed with)\s/iu.test(
        text
      ) &&
        !alreadyAsked(info.history, text) &&
        !(explained && /(?:vì sao|tại sao|\bwhy\b|lý do)/iu.test(text)));
    const relevant = (text: string) => {
      if (!next || !info.card) return true;
      const primary = info.card.simple_id.toUpperCase();
      const ids = cardIds(text);
      for (const id of ids) {
        if (id !== primary && !info.related.includes(id)) return false;
      }
      return ids.has(primary) || role === 'crew' || info.reference === 'same';
    };
    const local = next
      ? localPrompt(info, vi, role)
      : localSuffix(prefix, info.history);
    if (next) {
      const needsChoice =
        (info.stage === 'plan' || info.stage === 'proposal') &&
        info.cue?.option;
      if (
        info.habit &&
        fresh(info.habit) &&
        !(needsChoice && /triển khai|implement|kế hoạch/i.test(info.habit))
      )
        return info.habit;
      if (
        local &&
        local.length <= limit &&
        fresh(local) &&
        ['plan', 'changed', 'tested'].includes(info.stage ?? '')
      )
        return local;
      if (
        info.native &&
        info.native.length <= limit &&
        fresh(info.native) &&
        relevant(info.native)
      )
        return info.native;

      if (
        !info.action &&
        !info.card &&
        !info.native &&
        !info.habit &&
        !info.stage
      )
        return '';
    }
    const fallback =
      local.length <= limit && safe(prefix + local) && fresh(local)
        ? local
        : '';
    if (provider === 'local' || (!aiFirst && fallback)) return fallback;
    if (next) {
      if (
        info.automatic ||
        !info.exchanges.length ||
        (info.learned && fallback)
      )
        return fallback;
      if (info.card && role === 'captain' && info.reference !== 'same')
        return fallback;
      if (provider === 'claude' && !model.trim() && nativeSession && fallback)
        return fallback;
    }
    const payload = {
      role,
      workspace: next
        ? excerpt(workspace).slice(0, 80) || undefined
        : eligible(workspace)
          ? workspace.slice(0, 80)
          : undefined,
      stage: next ? info.progress : undefined,
      exchanges: next ? info.exchanges : undefined,
      rationale_already_explained: explained || undefined,
      next_focus: explained
        ? role === 'captain'
          ? 'ask for a plan and acceptance criteria without choosing or approving'
          : 'ask for verification steps without authorizing changes'
        : undefined,
      previous: next ? undefined : info.history.find(safe)?.slice(0, 220),
      reply: !next && eligible(info.reply) ? info.reply : undefined,
      unresolved: next ? excerpt(info.action) || undefined : undefined,
      attention:
        next && info.card
          ? {
              id: info.card.simple_id,
              group: info.card.group,
              related: info.related.length ? info.related : undefined,
              option: info.cue?.option,
            }
          : undefined,
      language: vi ? 'vi' : 'en',
    };
    let context = JSON.stringify(payload);
    // Stay within the server's byte limit even for multibyte text.
    if (next && new TextEncoder().encode(context).length > 5000)
      context = JSON.stringify({
        ...payload,
        exchanges: info.exchanges.slice(-1),
      });
    const cli = ['claude', 'codex', 'gemini'].includes(provider);
    const throttled =
      Date.now() < this.retryAfter ||
      (cli && this.lastCli > 0 && Date.now() - this.lastCli < 4000);
    if (next) {
      // Share a single bounded request. An editor blur or remount should only
      // detach that consumer, never spend another prediction for the turn.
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
      let prediction = this.sessionId ? predictions.get(key) : undefined;
      if (!prediction || prediction.expires <= Date.now()) {
        if (throttled || this.lastPrediction === info.turn) return fallback;
        this.lastPrediction = info.turn;
        prediction = {
          attention,
          expires: Date.now() + 600000,
          result: this.request(prefix, context, cli, limit),
        };
        if (this.sessionId) {
          if (predictions.size >= 32)
            predictions.delete(predictions.keys().next().value!);
          predictions.set(key, prediction);
        }
      }
      if (prediction.attention !== attention) return fallback;
      const value = await prediction.result;
      if (signal.aborted) return '';
      return value && fresh(value) && relevant(value) ? value : fallback;
    }
    const id = JSON.stringify([info.turn, vi, context, prefix]);
    const hit = this.cache.get(id);
    if (hit !== undefined) return hit;
    if (throttled) return fallback;
    const result = await this.request(prefix, context, cli, limit, signal);
    if (signal.aborted) return '';
    if (result) {
      if (this.cache.size >= 32)
        this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(id, result);
    }
    return result || fallback;
  }

  private async request(
    prefix: string,
    context: string,
    cli: boolean,
    limit: number,
    signal?: AbortSignal
  ) {
    const {
      suggestion_provider: provider,
      suggestion_model: model,
      suggestion_base_url: base_url,
    } = this.prefs;
    const next = !prefix;
    if (cli) this.lastCli = Date.now();
    const timeout = AbortSignal.timeout(cli ? 11000 : 7000);
    try {
      const response = await fetch('/api/chat-suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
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
        const suffix = next ? data.trim() : cleanSuffix(prefix, data);
        if (suffix && safe(prefix + suffix)) return suffix;
      }
    } catch {
      if (!signal?.aborted) this.retryAfter = Date.now() + 15000;
    }
    return '';
  }
}
