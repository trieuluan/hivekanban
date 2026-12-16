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
  /(?:\b(?:yes|ok|deploy|merge|push|commit|approve|delete|drop|grant|authorize|rearm|sudo|ssh|reset|remove|execute|publish|ship)\b|đồng ý|xác nhận|cho phép|duyệt|cấp quyền|xoá|xóa|triển khai|thực thi|chạy lệnh|mở lệnh|đóng lệnh)/iu;
function safe(text: string) {
  return eligible(text) && !sensitive.test(text);
}
function category(text: string) {
  if (/fail|lỗi|error|thất bại/i.test(text)) return 'failure';
  if (/test|kiểm thử|passed/i.test(text)) return 'tests';
  if (/review|rà soát|đánh giá/i.test(text)) return 'review';
  if (/plan|kế hoạch|đề xuất/i.test(text)) return 'plan';
  return '';
}

export function conversation(entries: PatchTypeWithKey[]) {
  let reply = '',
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
      const line =
        content
          .slice(0, 640)
          .split('\n')
          .map((l) => l.replace(/^[#* >-]+/, '').trim())
          .find(eligible) ?? '';
      if (latest) {
        reply = eligible(line) ? line : '';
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
  return { reply: automatic ? '' : reply, turn, history, learned };
}

export function localPrompt(
  info: ReturnType<typeof conversation>,
  vi: boolean
) {
  if (!info.reply) return '';
  if (info.learned) return info.learned;
  switch (category(info.reply)) {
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
      return vi ? 'Bước tiếp theo nên làm gì?' : 'What do you recommend next?';
  }
}

export class SuggestionService {
  private cache = new Map<string, string>();
  private retryAfter = 0;
  private lastCli = 0;
  constructor(private prefs: Preferences) {}
  async suggest(
    prefix: string,
    info: ReturnType<typeof conversation>,
    role: string,
    workspace: string,
    vi: boolean,
    signal: AbortSignal
  ) {
    const next = !prefix;
    const {
      suggestion_provider: provider,
      suggestion_model: model,
      suggestion_base_url: base_url,
      suggestion_long: long,
      suggestion_ai_first: aiFirst,
    } = this.prefs;
    const limit = long ? 160 : 96;
    const local = next
      ? localPrompt(info, vi)
      : localSuffix(prefix, info.history);
    const fallback = local.length <= limit && safe(prefix + local) ? local : '';
    if (
      signal.aborted ||
      provider === 'local' ||
      (!aiFirst && fallback && (!next || info.learned))
    )
      return fallback;
    const context = JSON.stringify({
      role,
      workspace: eligible(workspace) ? workspace.slice(0, 80) : undefined,
      previous: info.history.find(safe)?.slice(0, 220),
      reply: info.reply,
      language: vi ? 'vi' : 'en',
    });
    const id = JSON.stringify([info.turn, vi, next ? '' : context, prefix]);
    if (this.cache.has(id)) return this.cache.get(id)!;
    const cli = ['claude', 'codex', 'gemini'].includes(provider);
    if (
      Date.now() < this.retryAfter ||
      (cli && this.lastCli > 0 && Date.now() - this.lastCli < 4000)
    )
      return fallback;
    if (cli) this.lastCli = Date.now();
    let result = fallback;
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
      if (!data) this.retryAfter = Date.now() + 4000;
      if (typeof data === 'string' && data.length <= limit) {
        const suffix = next ? data.trim() : cleanSuffix(prefix, data);
        if (suffix && safe(prefix + suffix)) result = suffix;
      }
    } catch {
      if (!signal.aborted) this.retryAfter = Date.now() + 15000;
    }
    if (signal.aborted) return '';
    if (this.cache.size >= 32)
      this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(id, result);
    return result;
  }
}
