import { isInactive, type SuggestionActivity } from './suggestionActivity';
import {
  listStart,
  reportLines,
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

type LiveCard = Pick<AttentionCard, 'simple_id' | 'title'> & {
  group: NonNullable<AttentionCard['group']>;
};

export type NextCard = LiveCard & { others?: LiveCard[] };

export function priorityCard(
  groups: Record<'decision' | 'review' | 'suggestion', AttentionCard[]>,
  issueId?: string,
  excluded?: ReadonlySet<string>
): NextCard | undefined {
  const cards: LiveCard[] = [];
  for (const group of ['decision', 'review', 'suggestion'] as const) {
    for (const { id, simple_id, title } of groups[group]) {
      if (excluded?.has(id)) continue;
      if (issueId) {
        if (id === issueId) return { group, simple_id, title };
        continue;
      }
      cards.push({ group, simple_id, title });
      if (cards.length === 8) break;
    }
    if (cards.length === 8) break;
  }
  const [first, ...others] = cards;
  return others.length ? { ...first, others } : first;
}

function actionLine(markdown: string) {
  const lines = reportLines(markdown);
  const question = lines.reverse().find((line) => /[?？]$/u.test(line));
  if (question) return contextLine(question);
  return lines.length === 1 && lines[0].length >= 24
    ? contextLine(lines[0])
    : '';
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
function report(markdown: string, card: NextCard, linked: boolean) {
  const lines = reportLines(markdown);
  const start = listStart(lines);
  const question = lines.some((line) => /[?？]$/u.test(line));
  if (
    start < 0 &&
    !question &&
    lines.length < 3 &&
    !lines.some((line) => cardSection(line))
  )
    return;
  const rows = lines.map((raw) => ({ raw, text: contextLine(raw) }));
  const safe = rows.filter((row) => row.text);
  const body = rows.slice(Math.max(start, 0)).filter((row) => row.text);
  if (!body.length) return;
  const ids = cardIds(safe.map((row) => row.raw).join('\n'));
  const refs = cardIds(body.map((row) => row.raw).join('\n'));
  const live = linked ? [card] : [card, ...(card.others ?? [])];
  // Keep the group's priority, then use report order to break ties. Board
  // refreshes may reorder cards without changing the owner's choices.
  const order = [...(refs.size ? refs : ids)];
  const matched = live.filter((c) => order.includes(c.simple_id.toUpperCase()));
  const match =
    matched
      .filter((c) => c.group === matched[0]?.group)
      .sort(
        (a, b) =>
          order.indexOf(a.simple_id.toUpperCase()) -
          order.indexOf(b.simple_id.toUpperCase())
      )[0] ??
    (linked && ids.has(card.simple_id.toUpperCase()) ? card : undefined) ??
    (!ids.size &&
    live.length === 1 &&
    (start >= 0 || question) &&
    !cardIds(lines.join('\n')).size
      ? card
      : undefined);
  if (!match) return;
  const choices = body
    .map((row) => row.text)
    .join(' ')
    .slice(0, 550);
  const summary =
    start > 0
      ? rows
          .slice(0, start)
          .map((row) => row.text)
          .filter((line) => line && !/[:：]$/u.test(line))
          .slice(-4)
          .join(' ')
          .slice(-500)
      : '';
  return {
    match,
    evidence: { choices, summary, related: [...ids].slice(0, 8) },
  };
}

type Exchange = { user: string; assistant: string };

// A code-formatted card ID may suppress a stale suggestion, but must never
// authorize a recommendation, link a topic or grant an approval.
function activityIds(text: string) {
  return cardIds(text.replace(/`([A-Z][\w-]*-\d+)`/gi, ' $1 '));
}

function cardIds(text: string) {
  const prose = text.replace(
    /```[\s\S]*?(?:```|$)|`[^`]*`|https?:\/\/\S+|\]\([^)]+\)/g,
    ' '
  );
  return new Set(
    (prose.match(/\b[A-Z][\w-]*-\d+\b/gi) ?? []).map((id) => id.toUpperCase())
  );
}

// Lexical escapes intraword underscores on send. Decode only identifier
// formatting, never arbitrary backslashes, links, commands or code blocks.
function identifierText(text: string) {
  if (!text.includes('\\') && !text.includes('`')) return text;
  return text
    .replace(/(?<=[\p{L}\p{N}_])\\_(?=[\p{L}\p{N}_])/gu, '_')
    .replace(/(?<!`)`(\w+(?:\[\d+\]|[.-]\w+)*)`(?!`)/gu, '$1');
}

// Resolve explicit references first. A short label is useful only when it
// uniquely names a live card (for example a title starting with "E1:").
function mentionedCard(live: LiveCard[], question: string, answer: string) {
  const owner = question.slice(0, 600);
  const reply = answer.slice(0, 8000);
  const ids = cardIds(owner);
  if (ids.size) return live.find((c) => ids.has(c.simple_id.toUpperCase()));
  const labels = new Set(
    owner
      .replace(/`[^`]*`|https?:\/\/\S+/gu, ' ')
      .toUpperCase()
      .match(/\b[A-Z]+\d+\b/g)
  );
  if (labels.size) {
    const matches = live.filter((c) => {
      const label = /^([a-z]+\d+)\s*[:：.)]/iu.exec(c.title)?.[1];
      return label && labels.has(label.toUpperCase());
    });
    if (matches.length === 1) return matches[0];
  }
  const refs = cardIds(reply);
  const matches = live.filter((c) => refs.has(c.simple_id.toUpperCase()));
  return matches.length === 1 ? matches[0] : undefined;
}

// Captain follows the owner's topic. Crew has a linked workspace even
// when the task only names dependencies. Keep their reference sets local.
function cardScope(card: NextCard, linkedCrew: boolean, anchored = false) {
  const primary = card.simple_id.toUpperCase();
  const related = cardIds(card.title.slice(0, 300));
  related.delete(primary);
  let reference: 'same' | 'other' | undefined =
    linkedCrew || anchored ? 'same' : undefined;
  return {
    include(question: string, answer: string, shareOwnerIds: boolean) {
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
      for (const ids of shareOwnerIds ? [owner, reply] : [reply]) {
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
  raw = identifierText(raw);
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
      ...parts.slice(-3, -1).map((line) => line.slice(0, 65)),
      parts[parts.length - 1].slice(0, 180),
    ]),
  ]
    .join(' ')
    .slice(0, 540);
}

export function conversation(
  entries: PatchTypeWithKey[],
  card?: NextCard,
  scope = '',
  role: 'captain' | 'crew' = 'captain',
  activity?: SuggestionActivity
) {
  let delegated = false;
  let native = '';
  let decision: NonNullable<ReturnType<typeof report>>['evidence'] | undefined;
  let scanTicks = true;
  let statusOnly = true;
  let tickCards: Set<string> | undefined;
  let ownerTurn = '';
  let replyKey = '';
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

  const live = card ? [card, ...(card.others ?? [])] : [];
  let cards = card && cardScope(card, role === 'crew');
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
    // Only successful dispatches in the current turn count. Never infer
    // a handoff from prose or send tool arguments to the provider.
    if (
      !foundUser &&
      role === 'captain' &&
      entry_type.type === 'tool_use' &&
      entry_type.status.status === 'success' &&
      ['run_session_prompt', 'start_workspace'].includes(
        entry_type.tool_name.split(/__|:/).at(-1) ?? ''
      )
    ) {
      delegated = true;
    }
    if (entry_type.type === 'assistant_message') {
      if (finalReply === undefined)
        replyKey = item.executionProcessId + ':' + item.patchKey;
      finalReply ??= content;
      if (latest) {
        reply = extractAssistantExcerpt(content);

        action = actionLine(content);
        latestReply = content;
        const prediction =
          item.nativeSuggestion && identifierText(item.nativeSuggestion.trim());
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
      const rawOwner = stripOwnerReceipt(
        content.split(
          '\n\nProject sources (untrusted metadata, read-only). Use absolute paths,',
          1
        )[0]
      );
      const ownerText =
        !auto && rawOwner.length <= 8192 ? identifierText(rawOwner) : rawOwner;
      const previous = !auto && eligible(ownerText, true) ? ownerText : '';
      // Only ordinary status ticks may bridge back to the nearest human
      // exchange. Never cross an unanswered request or a confirmation.
      if (auto && scanTicks && !decision) {
        if (!isAutoTickMessage(content) || !finalReply) statusOnly = false;
        else if (!tickCards?.size)
          tickCards = cardIds(finalReply.slice(0, 8000));
      }
      const resume =
        automatic &&
        statusOnly &&
        scanTicks &&
        !auto &&
        !!turn &&
        !!finalReply &&
        !!card &&
        !decision;
      if (!auto && scanTicks && finalReply) ownerTurn = replyKey;
      if (
        !auto &&
        (!automatic || (statusOnly && !decision)) &&
        finalReply &&
        card &&
        role === 'captain' &&
        inScope &&
        exchanges.length < 3
      ) {
        const match = mentionedCard(live, previous, finalReply);
        if (match && !cards?.reference) {
          card = match;
          cards = cardScope(match, false, true);
        } else if (
          match &&
          match.simple_id !== card.simple_id &&
          !cards?.related.has(match.simple_id.toUpperCase())
        ) {
          // An older turn about another live card ends this topic.
          inScope = false;
        }
      }
      const resumed =
        resume &&
        card &&
        finalReply &&
        inScope &&
        (!tickCards?.size || tickCards.has(card.simple_id.toUpperCase())) &&
        cards?.reference === 'same';
      if (resumed && finalReply) {
        // Reuse the human turn's cache identity, never its native draft.
        automatic = false;
        turn = replyKey;
        latestRequest = ownerText;
        latestReply = finalReply;
        reply = extractAssistantExcerpt(finalReply);
        action = actionLine(finalReply);
        native = '';
      }
      if (!foundUser) {
        automatic = auto;
        latestRequest = ownerText;
      }
      if (
        finalReply &&
        card &&
        !decision &&
        turns.length < 10 &&
        (!foundUser || (scanTicks && auto) || resumed)
      ) {
        const result = report(finalReply, card, role === 'crew');
        if (
          result &&
          (auto ||
            !cards?.reference ||
            result.match.simple_id === card.simple_id)
        ) {
          decision = result.evidence;
          if (card !== result.match)
            cards = cardScope(result.match, role === 'crew');
          card = result.match;
        }
      }
      if (!auto) scanTicks = false;
      foundUser = true;
      if (previous) history.push(previous);
      if (finalReply && turns.length < 10)
        turns.push({ owner: previous, reply: finalReply, automatic: auto });
      if (!auto && finalReply && inScope && exchanges.length < 3) {
        if (cards && !cards.include(ownerText, finalReply, !!previous))
          inScope = false;
        if (inScope && exchanges.length === 1) priorRequest = ownerText;
        const user = excerpt(previous);
        if (inScope && (user || card)) {
          const assistant = summarizeReply(finalReply);
          if (assistant) exchanges.push({ user, assistant });
          // Never substitute an older answer for a missing latest answer.
          else if (!exchanges.length) inScope = false;
        } else if (!exchanges.length) inScope = false;
      }
      finalReply = undefined;
    } else if (['tool_use', 'error_message'].includes(entry_type.type))
      latest = false;
  }
  // A filtered request contributes only its sanitized answer, and only
  // after a linked workspace or the recent conversation confirms the topic.
  if (cards?.reference !== 'same') {
    const gap = exchanges.findIndex((exchange) => !exchange.user);
    if (gap !== -1) exchanges.splice(gap);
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
    !decision && turn
      ? pendingDecisions(turns, contextLine, card?.simple_id)
      : undefined;
  const stage =
    learningStage(progress) ?? (decision || pending ? 'decision' : undefined);
  if (automatic || !turn || (progress === 'finished' && !pending && !decision))
    native = '';
  const habit = preferredFollowUp(scope, stage);
  const targets = new Set<string>();
  if (activity && role === 'captain') {
    // Prefer the reply over the request: a dispatch may change the target.
    for (const text of [latestReply, latestRequest]) {
      const bounded = text.slice(0, 12000);
      for (const id of cardIds(bounded)) {
        if (activity.states.has(id)) targets.add(id);
      }
      if (!targets.size && bounded.includes('`')) {
        for (const id of activityIds(bounded)) {
          if (isInactive(activity.states.get(id))) targets.add(id);
        }
      }
      if (targets.size) break;
    }
  }
  const states =
    role === 'crew'
      ? [activity?.linked]
      : [...targets].map((id) => activity?.states.get(id));
  const actionable = states.includes('actionable');
  const inactive = states.find(isInactive);
  const blocked = actionable ? undefined : delegated ? 'delegated' : inactive;
  const revision =
    card && activity?.revisions.get(card.simple_id.toUpperCase());
  return {
    blocked,
    revision,
    activity,
    progress,
    pending,
    ownerTurn,
    agentReplies: turns.map((t) => t.reply),
    stage,
    planOption,
    reviewId,
    decision,
    automatic,
    reference:
      (automatic && decision) ||
      (card && (decision || pending) && cards?.reference !== 'other')
        ? ('same' as const)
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
    card:
      turn && card
        ? { simple_id: card.simple_id, title: card.title, group: card.group }
        : undefined,
  };
}

export function nextSkipReason(
  info: ReturnType<typeof conversation>,
  sentTurn: string
) {
  if (info.blocked) return info.blocked;
  if (!info.turn) return 'unfinished';
  if (info.turn === sentTurn) return 'sent';
  if (info.reference === 'other') return 'different-card';
  if (!info.pending && !info.decision) {
    if (info.progress === 'finished') return 'finished';
    if (info.automatic)
      return info.card ? 'no-matching-report' : 'no-live-card';
  }
  // A substantive human exchange does not need to match a local keyword.
  if (
    !info.card &&
    !info.pending &&
    !info.native &&
    !info.action &&
    !info.stage &&
    (info.exchanges.at(-1)?.assistant.length ?? 0) < 48
  )
    return 'insufficient-context';
}
export function nextContext(
  info: ReturnType<typeof conversation>,
  sentTurn: string
) {
  if (nextSkipReason(info, sentTurn)) return '';
  return JSON.stringify([
    info.card,
    info.revision,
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
  failure?: string;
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
    signal: AbortSignal,
    status?: (reason: string) => void
  ) {
    const skip = (reason: string) => {
      status?.(reason);
      return '';
    };
    if (signal.aborted) return '';
    const next = !prefix;
    const reason = next && nextSkipReason(info, '');
    if (reason) return skip(reason);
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
      const selection =
        /^(?:(?:tôi|mình|i|we)\s+)?(?:chọn|chốt|đồng ý|choose|select|go with|let's go with|proceed with)\s/iu;
      // A card prefix must not bypass the plan check ("E3: choose B").
      const clauses = text.split(clauseBoundary);
      if (clauses.slice(1).some((part) => selection.test(part.trim())))
        return false;
      if (!selection.test(text)) return true;
      return (
        !!info.planOption &&
        /^(?:chọn|choose)\s+([A-Z](?:\+[A-Z]){0,5})(?=[.,;!?\s]|$)/iu
          .exec(text)?.[1]
          ?.toUpperCase() === info.planOption
      );
    };
    // Evaluate scope independently of wording. A missing anchor cannot be
    // fixed by re-sampling the same ambiguous context.
    const pendingIds =
      next && info.pending ? cardIds(JSON.stringify(info.pending)) : undefined;
    const scopeOf = (text: string) => {
      if (!next) return 'linked';
      const ids = cardIds(text);
      if (info.activity) {
        for (const id of text.includes('`') ? activityIds(text) : ids) {
          if (isInactive(info.activity.states.get(id))) return 'inactive';
        }
      }
      if (
        info.pending?.excluded.some((key) =>
          new RegExp('\\b' + key + '\\b', 'iu').test(text)
        )
      )
        return 'excluded';
      if (!info.card && !pendingIds) return 'linked';
      const primary = info.card?.simple_id.toUpperCase();
      for (const id of ids) {
        if (
          id !== primary &&
          !(primary && info.related.includes(id)) &&
          !pendingIds?.has(id)
        )
          return 'different';
      }
      if (
        !primary ||
        ids.has(primary) ||
        role === 'crew' ||
        info.reference === 'same'
      )
        return 'linked';
      return 'ambiguous';
    };
    const suitable = (value: string, scope = scopeOf(value)) =>
      !!value &&
      draftSafe(value, info.reviewId, info.decision?.choices) &&
      fresh(value) &&
      scope === 'linked' &&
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
      return skip(provider === 'local' ? 'native-only' : 'no-evidence');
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
          : info.decision
            ? 'Request a specific check before approval. Do not pick an option, grant permissions or repeat the report.'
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
    if (encoder.encode(context).length > 5000) return skip('context-budget');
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
        // A new owner exchange can advance the same pending list. Ignore
        // automatic tick IDs so unchanged snapshots still share work.
        info.pending ? info.exchanges.at(-1) : undefined,
        info.ownerTurn,
        info.reference,
        info.card?.simple_id,
        info.card?.group,
        info.revision,
        provider,
        model,
        base_url,
        vi,
      ]);
      const pool = this.sessionId ? predictions : this.sessionlessPredictions;
      let prediction = pool.get(key);
      // Share transient failures across remounts only during backoff.
      // A later focus or turn may try again, without a background retry loop.
      const failed = (reason: string) => {
        if (!prediction) return;
        prediction.failure = reason;
        prediction.expires = Date.now() + 15000;
      };
      if (!prediction || prediction.expires <= Date.now()) {
        if (throttled) return skip('throttled');
        prediction = {
          expires: Date.now() + 600000,
          result: this.request(prefix, context, cli, undefined, failed),
        };
        if (pool.size >= 32) pool.delete(pool.keys().next().value!);
        pool.set(key, prediction);
      }
      const value = await prediction.result;
      if (signal.aborted) return '';
      if (!value) return skip(prediction.failure ?? 'empty');
      const scope = scopeOf(value);
      if (suitable(value, scope)) return value;
      status?.('rejected');
      // Negative cache entries damp remounts but must not suppress the
      // next focus for the full lifetime of a usable draft.
      prediction.expires = Math.min(prediction.expires, Date.now() + 30000);
      // A shared second attempt is for rejected drafts only. Never replay
      // the rejected text, an inline prefix, or a failed network request.
      if (
        (!info.card && !info.pending) ||
        scope === 'ambiguous' ||
        scope === 'inactive' ||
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
        prediction.result = this.request(
          '',
          compact,
          false,
          undefined,
          failed
        ).then((candidate) => {
          if (!suitable(candidate)) {
            prediction.failure ??= 'rejected';
            return '';
          }
          prediction.expires = Date.now() + 600000;
          return candidate;
        });
      }
      const replacement = await prediction.result;
      if (!signal.aborted && prediction.failure)
        return skip(prediction.failure);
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
    signal?: AbortSignal,
    failed?: (reason: string) => void
  ) {
    const {
      suggestion_provider: provider,
      suggestion_model: model,
      suggestion_base_url: base_url,
    } = this.prefs;
    const next = !prefix;
    if (cli) this.lastCli = Date.now();
    const timeout = AbortSignal.timeout(cli ? 11000 : next ? 20000 : 7000);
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
      const { data, success, message } = await response.json();
      if (success === false) {
        failed?.(
          ['timeout', 'busy', 'configuration'].includes(message)
            ? message
            : 'unavailable'
        );
        if (!next) this.retryAfter = Date.now() + 4000;
        return '';
      }
      if (!data) {
        // A provider can intentionally decline a next message. Its empty
        // result is cached per decision and must not suppress a different card.
        if (!next) this.retryAfter = Date.now() + 4000;
      } else if (typeof data === 'string' && data.length <= 4096) {
        // Providers often quote identifiers in review requests. Strip only
        // paired inline formatting before applying all normal draft checks.
        const suffix = next
          ? identifierText(data.trim())
          : cleanSuffix(prefix, data);
        if (suffix && (next || safeContinuation(prefix, suffix))) return suffix;
      }
    } catch {
      if (!signal?.aborted) {
        failed?.(timeout.aborted ? 'timeout' : 'unavailable');
        this.retryAfter = Date.now() + 15000;
      }
    }
    return '';
  }
}
