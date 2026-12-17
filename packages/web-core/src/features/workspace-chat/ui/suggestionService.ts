import {
  hasDecisionSection,
  ownerStyle,
  pendingDecisions,
  repeatsAgent,
  type Turn,
} from './decisionMemory';
import { stripOwnerReceipt } from '../model/ownerReceipt';
import { preferredFollowUp, stageOf, learningStage } from './ownerFollowUps';
import type { AttentionCard } from '@/shared/hooks/usePlanRuns';
import type { Config } from 'shared/types';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import {
  isAutoTickMessage,
  isGitConfirmationMessage,
  isScheduledWakeupMessage,
  isStartupTick,
} from '../model/autoTick';
import {
  eligible,
  cleanSuffix,
  containsPath,
  inlinePrefix,
} from './chatSuggestions';

export type Preferences = Pick<
  Config,
  | 'suggestion_provider'
  | 'suggestion_model'
  | 'suggestion_base_url'
  | 'suggestion_long'
>;

// Only direct requests at a clause boundary are actionable. Mentioning an
// operation in a question, constraint or prerequisite is not authorization.
const clauseBoundary =
  /(?:[.!;,:。]|(?<=\?)|&&|\|\||\s+(?:rồi|sau đó|then)\s+)/iu;
const directive =
  /^(?:(?:hãy|vui lòng|giúp tôi|please|can you|could you|let's|git|tôi|mình)\s+)*(?:yes|ok|deploy|merge|push|commit|approve|delete|drop|grant|authorize|rearm|sudo|ssh|reset|remove|execute|publish|ship|đồng ý|xác nhận|cho phép|(?:phê )?duyệt|cấp quyền|xoá|xóa|triển khai|thực thi|chạy lệnh|mở lệnh|đóng lệnh)(?![\p{L}\p{N}_])/iu;
const reviewRequest =
  /(?:duyệt|approve)\s+([A-Z][\w-]*-\d+)\s*(?:→|->|as)\s*done\b/iu;
// "OK" alone grants nothing. Allow it as a preface only for a matching
// list of cards the agent explicitly asked to move to Done.
function matchesReview(text: string, choices?: string) {
  const move =
    /(?:chuyển|move)\s+([A-Z][\w-]*-\d+(?:\s+(?:và|and)\s+[A-Z][\w-]*-\d+)*)\s*(?:→|->|sang|to)\s*done\b/iu;
  const request = choices && move.exec(choices);
  const draft = move.exec(text);
  return (
    !!request &&
    draft?.index === 0 &&
    request[1].toUpperCase() === draft[1].toUpperCase()
  );
}

function draftSafe(value: string, reviewId?: string, choices?: string) {
  if (!eligible(value, true)) return false;
  const text = value.normalize('NFKC');
  const body = text.replace(/^ok,?\s+/iu, '');
  return (body !== text && matchesReview(body, choices) ? body : text)
    .split(clauseBoundary)
    .every((part) => {
      // Coordinated objects in a question share the same governing verb.
      // Separate sequential commands are always checked independently.
      const parts =
        part.endsWith('?') &&
        /(?:trước khi|sau khi|before|after)\s/iu.test(part)
          ? [part]
          : part.split(/\s+(?:và|and)\s+/iu);
      return parts.every((segment) => {
        const clause = segment.trim().replace(/^[\s*"'“”()-]+/u, '');
        if (!directive.test(clause)) return true;
        const review = reviewRequest.exec(clause);
        return (
          !!reviewId &&
          review?.index === 0 &&
          review[0] === clause &&
          review[1].toUpperCase() === reviewId
        );
      });
    });
}
// Validate generated clauses, including a command split at the caret.
// A complete instruction already typed by the owner is not generated text.
function safeContinuation(prefix: string, suffix: string) {
  const partial = /^\s/u.test(suffix)
    ? ''
    : (prefix.match(/[\p{L}\p{N}_-]+$/u)?.[0] ?? '');
  if (partial && directive.test((partial + suffix).normalize('NFKC')))
    return false;
  return suffix.trim().length < 3
    ? !directive.test(suffix.trim())
    : draftSafe(suffix);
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
      .replace(/[*~]+/g, '')
      .replace(/(?<!\w)(__?)(\S(?:.*?\S)?)\1(?!\w)/gu, '$2')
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

// Keep comparisons local. A fresh execution ID does not mean a new question.
function normalizedPrompt(text: string) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/(?:->|→|[\p{P}\s])+/gu, ' ')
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

// Automatic reports are data, never the automation prompt or tool output.
// A stable decision survives later status-only ticks for the same open card.
function report(markdown: string, card?: NextCard) {
  const plain = markdown
    .slice(0, 12000)
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/[*#]/g, '');
  const parts = plain.split(
    /(?:^|\n)\s*(?:needs you|cần bạn quyết(?: định)?|decision required)\s*:/iu
  );
  if (!card || parts.length < 2) return;
  const primary = card.simple_id.toUpperCase();
  const ids = cardIds(plain);
  if (!ids.has(primary)) return;
  const active = plain.match(/^Active:.*$/im)?.[0];
  const specific = cardIds(plain.replace(/^Active:.*$/gim, ''));
  if (specific.size && !specific.has(primary)) return;
  const decision = parts.at(-1)!.split(/\n(?:Active|This tick)\s*:/i)[0];
  const clean = (text: string) =>
    text
      .split('\n')
      .map((line) => contextLine(line))
      .filter(Boolean);
  const choices = clean(decision).join(' ').slice(0, 550);
  if (!choices || /^(?:none|không có|nothing pending)\b/iu.test(choices))
    return;
  const details = clean(parts[0]).filter(
    (line) => !/^(active|this tick):/i.test(line)
  );
  return {
    choices,
    summary: details.slice(-4).join(' ').slice(-500),
    active: active ? contextLine(active) : undefined,
    related: [...ids].slice(0, 8),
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

// Input evidence can mention constraints such as "do not push". The
// stricter output filter must not strip those constraints from the prompt.
function contextLine(raw: string) {
  if (
    secretOrBidi.test(raw) ||
    containsPath(raw) ||
    /\]\(|\b(?:token|credential|cookie|passwd|secret)\b/i.test(raw)
  )
    return '';
  const line = extractAssistantExcerpt(raw);
  return eligible(line) ? line : '';
}
function excerpt(text: string) {
  return eligible(text, true) && !secretOrBidi.test(text)
    ? text.slice(0, 140)
    : '';
}

function summarizeReply(content: string) {
  const lines = content
    .slice(0, 12000)
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .split('\n');
  const parts: string[] = [];
  const headings: string[] = [];
  for (const raw of lines.length > 64
    ? [...lines.slice(0, 40), ...lines.slice(-24)]
    : lines) {
    const line = contextLine(raw);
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
      ...middle.slice(0, 2),
      ...parts.slice(-3, -1).map((line) => line.slice(0, 100)),
      parts[parts.length - 1].slice(0, 90),
    ]),
  ]
    .join(' ')
    .slice(0, 540);
}

export function conversation(
  entries: PatchTypeWithKey[],
  card?: NextCard,
  scope = '',
  role: 'captain' | 'crew' = 'captain'
) {
  let native = '';
  let decision: ReturnType<typeof report>;
  let scanTicks = true;
  let latestReply = '';
  let latestRequest = '';
  let reply = '',
    action = '',
    turn = '',
    latest = true,
    automatic = false;
  const history: string[] = [];
  const turns: Turn[] = [];
  // Owner restrictions (e.g. "do not push") can be omitted from model
  // excerpts. Keep the preceding request local to stage classification.
  let priorRequest = '';
  const exchanges: Exchange[] = [];
  let finalReply: string | undefined;

  const cards = card && cardScope(card, role === 'crew');
  let inScope = true;
  let foundUser = false;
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
      if (latest) {
        reply = extractAssistantExcerpt(content);

        action = actionLine(content);
        latestReply = content;
        const prediction = item.nativeSuggestion?.trim();
        if (
          prediction &&
          eligible(prediction, true) &&
          !secretOrBidi.test(prediction)
        )
          native = prediction;
        turn = item.executionProcessId + ':' + item.patchKey;
        latest = false;
      }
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
      if (!foundUser && !auto && finalReply && card)
        decision = report(finalReply, card);
      if (scanTicks && auto && finalReply && !decision && card) {
        decision = report(finalReply, card);
        if (
          !decision &&
          !/(?:không có thay đổi|no changes?|unchanged)/iu.test(finalReply)
        )
          scanTicks = false;
      }
      if (!auto) scanTicks = false;
      foundUser = true;
      const previous = !auto && eligible(ownerText, true) ? ownerText : '';
      if (previous) history.push(previous);
      if (
        finalReply &&
        turns.length < 10 &&
        !(
          auto &&
          /không có thay đổi|no changes?|unchanged/iu.test(finalReply) &&
          !hasDecisionSection(finalReply)
        )
      )
        turns.push({ owner: previous, reply: finalReply, automatic: auto });
      if (!auto && finalReply && inScope && exchanges.length < 3) {
        if (cards && !cards.include(ownerText, finalReply)) inScope = false;
        if (inScope && exchanges.length === 1) priorRequest = ownerText;
        const user = excerpt(previous);
        if (
          inScope &&
          (user || (role === 'crew' && !exchanges.length && card))
        ) {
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
  // A pending card may authorize drafting its own review response only.
  // Keep the strict filter for inline text, generic approvals and other IDs.
  const reviewId =
    card?.group === 'decision' &&
    decision &&
    role === 'captain' &&
    reviewRequest.exec(decision.choices)?.[1]?.toUpperCase() ===
      card.simple_id.toUpperCase()
      ? card.simple_id.toUpperCase()
      : undefined;
  const planOption =
    progress === 'plan'
      ? latestReply
          .slice(0, 12000)
          .replace(/```[\s\S]*?(?:```|$)/g, '')
          .replace(/[*]/g, '')
          .match(
            /(?:đề xuất|recommendation):\s*([A-Z](?:\+[A-Z]){0,5})(?=[.,;!?\s]|$)/iu
          )?.[1]
          ?.toUpperCase()
      : undefined;
  if (native && !draftSafe(native, reviewId, decision?.choices)) native = '';
  const pending =
    !decision && turn && turns.some((t) => hasDecisionSection(t.reply))
      ? pendingDecisions(turns, contextLine, card?.simple_id)
      : undefined;
  const stage =
    learningStage(progress) ?? (decision || pending ? 'decision' : undefined);
  if (automatic || !turn || (progress === 'finished' && !pending && !decision))
    native = '';
  const habit = preferredFollowUp(scope, stage);
  return {
    progress,
    pending,
    agentReplies: turns.map((t) => t.reply),
    stage,
    planOption,
    reviewId,
    decision,
    automatic,
    reference: automatic
      ? decision
        ? ('same' as const)
        : undefined
      : cards?.reference,
    related: automatic
      ? (decision?.related ?? [])
      : Array.from(cards?.related ?? []),
    exchanges: !turn ? [] : exchanges.reverse(),
    native,
    habit,
    reply: automatic ? '' : reply,
    turn,
    history,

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
    (info.progress === 'finished' && !info.pending && !info.decision)
  )
    return '';
  if (info.automatic && !info.decision && !info.pending) return '';
  // A substantive human exchange does not need to match a local keyword.
  if (
    !info.card &&
    !info.pending &&
    !info.native &&
    !info.action &&
    !info.stage &&
    (info.exchanges.at(-1)?.assistant.length ?? 0) < 48
  )
    return '';
  return JSON.stringify([
    info.card,
    info.decision,
    info.pending,
    info.planOption,
    info.progress,
    info.habit,
    info.reference,
    info.related,
    info.exchanges,
    info.native,
    info.history,
  ]);
}

// Share only next-turn results across editor remounts. Never retain typed drafts here.
type Prediction = {
  result: Promise<string>;
  retried?: boolean;
  expires: number;
};
const predictions = new Map<string, Prediction>();

export class SuggestionService {
  private sessionlessPredictions = new Map<string, Prediction>();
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
    signal: AbortSignal
  ) {
    if (signal.aborted) return '';
    const next = !prefix;
    if (next && !nextContext(info, '')) return '';
    const {
      suggestion_provider: provider,
      suggestion_model: model,
      suggestion_base_url: base_url,
    } = this.prefs;
    if (!next) {
      if (provider === 'local') return '';
      prefix = inlinePrefix(prefix);
      if (!prefix.trim() || prefix.trim().length < 3) return '';
    }
    const latest = info.exchanges.at(-1);
    const explained =
      next &&
      latest &&
      /^(?:vì sao|tại sao|why)\b/iu.test(latest.user) &&
      /^(?:lý do|vì |bởi |because |reasons?\b|rationale\b)/iu.test(
        latest.assistant
      );
    const fresh = (text: string) => {
      if (
        alreadyAsked(info.history, text) ||
        repeatsAgent(text, info.agentReplies)
      )
        return false;
      if (explained && /(?:vì sao|tại sao|\bwhy\b|lý do)/iu.test(text))
        return false;
      // Reject superseded combinations even when they occur mid-sentence.
      if (
        info.planOption &&
        text
          .match(/\b[A-Z](?:\s*\+\s*[A-Z])+\b/gi)
          ?.some(
            (option) =>
              option.replace(/\s/g, '').toUpperCase() !== info.planOption
          )
      )
        return false;
      if (
        !/^(?:(?:tôi|mình|i|we)\s+)?(?:chọn|chốt|đồng ý|choose|select|go with|let's go with|proceed with)\s/iu.test(
          text
        )
      )
        return true;
      return (
        !!info.planOption &&
        /^(?:chọn|choose)\s+([A-Z](?:\+[A-Z]){0,5})(?=[.,;!?\s]|$)/iu
          .exec(text)?.[1]
          ?.toUpperCase() === info.planOption
      );
    };
    const relevant = (text: string) => {
      if (!next) return true;
      if (
        info.pending?.excluded.some((key) =>
          new RegExp('\\b' + key + '\\b', 'iu').test(text)
        )
      )
        return false;
      if (!info.card) {
        if (!info.pending) return true;
        const known = cardIds(JSON.stringify(info.pending));
        return [...cardIds(text)].every((id) => known.has(id));
      }
      const primary = info.card.simple_id.toUpperCase();
      const ids = cardIds(text);
      const pendingIds = info.pending && cardIds(JSON.stringify(info.pending));
      for (const id of ids) {
        if (
          id !== primary &&
          !info.related.includes(id) &&
          !pendingIds?.has(id)
        )
          return false;
      }
      return ids.has(primary) || role === 'crew' || info.reference === 'same';
    };
    const suitable = (value: string) =>
      !!value &&
      draftSafe(value, info.reviewId, info.decision?.choices) &&
      fresh(value) &&
      relevant(value) &&
      !(
        (info.decision || info.pending) &&
        /cần quyết định gì|có những lựa chọn nào|what (?:decision|are (?:my|the) options)/iu.test(
          value
        )
      );
    if (next && suitable(info.native)) return info.native;
    if (
      provider === 'local' ||
      (next && !info.exchanges.length && !info.decision && !info.pending)
    )
      return '';
    const payload = {
      role,
      workspace: next
        ? excerpt(workspace).slice(0, 80) || undefined
        : eligible(workspace, true)
          ? workspace.slice(0, 80)
          : undefined,
      stage: next
        ? info.progress === 'finished'
          ? info.stage
          : info.progress
        : undefined,
      current_recommendation: next ? info.planOption : undefined,
      exchanges: next ? info.exchanges : undefined,
      rationale_already_explained: explained || undefined,
      owner_intent: info.habit || undefined,
      decision: next ? info.decision : undefined,
      earlier_choices: next ? info.pending : undefined,
      owner_style: ownerStyle(info.history),
      intent: next
        ? info.planOption
          ? 'Plan complete. Use current_recommendation only. Coordinate the next step with scoped read-only limits.'
          : 'Draft the owner response. Prefer concise related next steps. Resolve earlier choices against updates. Avoid repeating either speaker.'
        : undefined,
      open_choices: next
        ? undefined
        : (info.decision?.choices ?? info.pending?.proposals.join(' '))?.slice(
            0,
            420
          ),
      previous: next
        ? undefined
        : excerpt(info.history.find((text) => draftSafe(text)) ?? '') ||
          undefined,
      reply: !next
        ? excerpt(info.reply || info.exchanges.at(-1)?.assistant || '') ||
          undefined
        : undefined,
      unresolved: next ? excerpt(info.action) || undefined : undefined,
      attention:
        next && info.card
          ? {
              id: info.card.simple_id,
              group: info.card.group,
              related: info.related.length ? info.related : undefined,
              title: excerpt(info.card.title),
            }
          : undefined,
      language: vi ? 'vi' : 'en',
    };
    let context = JSON.stringify(payload);
    // Stay within the server's byte limit even for multibyte text.
    const encoder = new TextEncoder();
    if (next) {
      const exchanges = info.exchanges.slice();
      while (encoder.encode(context).length > 4200 && exchanges.length) {
        exchanges.shift();
        context = JSON.stringify({ ...payload, exchanges });
      }
      if (!exchanges.length && !info.decision && !info.pending) return '';
    }
    if (encoder.encode(context).length > 5000) return '';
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
        info.pending
          ? 'pending'
          : info.automatic
            ? [info.decision?.choices, info.decision?.related]
            : [info.turn, info.planOption],
        info.pending,
        info.card?.simple_id,
        info.card?.group,
        provider,
        model,
        base_url,
        vi,
      ]);
      const pool = this.sessionId ? predictions : this.sessionlessPredictions;
      let prediction = pool.get(key);
      if (!prediction || prediction.expires <= Date.now()) {
        if (throttled) return '';
        prediction = {
          expires: Date.now() + 600000,
          result: this.request(prefix, context, cli),
        };
        if (pool.size >= 32) pool.delete(pool.keys().next().value!);
        pool.set(key, prediction);
      }
      const value = await prediction.result;
      if (signal.aborted || !value) return '';
      if (suitable(value)) return value;
      // A shared second attempt is for rejected drafts only. Never replay
      // the rejected text, an inline prefix, or a failed network request.
      if (
        (!info.card && !info.pending) ||
        !eligible(value, true) ||
        cli ||
        (typeof document !== 'undefined' && document.hidden)
      )
        return '';
      if (!prediction.retried) {
        if (Date.now() < this.retryAfter) return '';
        const compact = JSON.stringify({
          role,
          language: payload.language,
          attention: payload.attention,
          decision: info.decision
            ? { choices: info.decision.choices }
            : undefined,
          current_recommendation: info.planOption,
          earlier_choices: info.pending,
          stage: payload.stage,
          exchanges: info.exchanges.slice(-1),
          intent:
            'Draft a different owner response to an unresolved choice. Do not grant approvals or repeat a question.',
        });
        if (encoder.encode(compact).length > 3000) return '';
        prediction.retried = true;
        // Replace rejected drafts, retaining only a valid result or a
        // no-suggestion marker so another tick cannot start a retry loop.
        prediction.result = this.request('', compact, false).then(
          (candidate) => (suitable(candidate) ? candidate : '')
        );
      }
      const replacement = await prediction.result;
      return !signal.aborted && suitable(replacement) ? replacement : '';
    }
    const id = JSON.stringify([info.turn, vi, context, prefix]);
    const hit = this.cache.get(id);
    if (hit !== undefined) return hit;
    if (throttled) return '';
    const result = await this.request(prefix, context, cli, signal);
    if (signal.aborted) return '';
    if (result) {
      if (this.cache.size >= 32)
        this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(id, result);
    }
    return result;
  }

  private async request(
    prefix: string,
    context: string,
    cli: boolean,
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
        // A provider can intentionally decline a next message. Its empty
        // result is cached per decision and must not suppress a different card.
        if (!next) this.retryAfter = Date.now() + 4000;
      } else if (typeof data === 'string' && data.length <= 4096) {
        const suffix = next ? data.trim() : cleanSuffix(prefix, data);
        if (suffix && (next || safeContinuation(prefix, suffix))) return suffix;
      }
    } catch {
      if (!signal?.aborted) this.retryAfter = Date.now() + 15000;
    }
    return '';
  }
}
