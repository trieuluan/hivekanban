import { suggestionActivity } from './suggestionActivity';
import { recordFollowUp } from './ownerFollowUps';
import { afterEach, expect, it, vi } from 'vitest';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import {
  conversation,
  nextContext,
  priorityCard,
  SuggestionService,
  type Preferences,
} from './suggestionService';

function messages(...texts: string[]) {
  return texts.map(
    (content, index): PatchTypeWithKey => ({
      type: 'NORMALIZED_ENTRY',
      executionProcessId: String(index),
      patchKey: String(index),
      content: {
        entry_type: {
          type: index % 2 === 0 ? 'user_message' : 'assistant_message',
        },
        timestamp: null,
        content,
      },
    })
  );
}
function history(...texts: string[]) {
  return conversation(messages(...texts));
}
const info = history('check it', 'Integration tests are pending');
const prefs: Preferences = {
  suggestion_provider: 'router',
  suggestion_model: 'fast',
  suggestion_base_url: '',
  suggestion_long: false,
};
afterEach(() => vi.unstubAllGlobals());
it('ignores ticks, secrets and unfinished turns', () => {
  expect(history('<!-- hivekanban:auto-tick -->', 'tests passed').reply).toBe(
    ''
  );
  expect(history('request', 'response', 'more').reply).toBe('');
  expect(history('password: hello', 'answer').history).toEqual([]);
});
it('requests once per turn and rejects unsafe output', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: 'deploy now' }),
  });
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
  });
  const suggest = () =>
    service.suggest(
      '',
      info,
      'captain',
      'demo',
      false,
      new AbortController().signal
    );
  expect(await suggest()).toBe('');
  await suggest();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
    next: true,
    prefix: '',
    provider: 'router',
    model: 'fast',
  });
});
it('ignores stale results without caching and avoids repeated CLI spawns', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ data: ' logs' }) });
  vi.stubGlobal('fetch', fetch);
  const ac = new AbortController();
  const service = new SuggestionService(prefs);
  const request = service.suggest(
    'review',
    info,
    'crew',
    'test',
    false,
    ac.signal
  );
  ac.abort();
  expect(await request).toBe('');
  const cli = new SuggestionService({ ...prefs, suggestion_provider: 'codex' });
  const signal = new AbortController().signal;
  expect(await cli.suggest('review', info, 'crew', 'test', false, signal)).toBe(
    ' logs'
  );
  await cli.suggest('review again', info, 'crew', 'test', false, signal);
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('backs off after network errors without local completions', async () => {
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
  });
  const signal = new AbortController().signal;
  expect(
    await service.suggest('check', info, 'crew', 'demo', false, signal)
  ).toBe('');
  await service.suggest('another', info, 'crew', 'demo', false, signal);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('extracts excerpts from markdown assistant replies containing backticks, paths, and code blocks', () => {
  const md = history(
    'check bugs',
    '```ts\nconst x = 1;\n```\n- Fixed bug in `crates/server/src/routes/chat.rs` for issue #123 and all tests passed'
  );
  expect(md.reply).toBe(
    'Fixed bug in crates/server/src/routes/chat.rs for issue #123 and all tests passed'
  );
  expect(md.exchanges).toEqual([]);
});

it('allows Vietnamese technical phrases like trình duyệt while blocking approval phrases', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: ' và API' }),
  });
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
  });
  const signal = new AbortController().signal;
  expect(
    await service.suggest(
      'Kiểm tra lỗi trên trình duyệt',
      info,
      'crew',
      'demo',
      true,
      signal
    )
  ).toBe(' và API');

  const blocked = history(
    'test it',
    'Integration tests are pending',
    'Duyệt PR này luôn',
    'done',
    'test again',
    'Integration tests are pending'
  );
  expect(blocked.native).toBe('');
});

it('does not permanently cache empty transient responses once backoff expires', async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: '' }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: ' logs' }),
      });
    vi.stubGlobal('fetch', fetch);
    const service = new SuggestionService(prefs);
    const signal = new AbortController().signal;
    expect(
      await service.suggest('review', info, 'crew', 'demo', false, signal)
    ).toBe('');
    vi.advanceTimersByTime(5000);
    expect(
      await service.suggest('review', info, 'crew', 'demo', false, signal)
    ).toBe(' logs');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('does not suggest filler after completion or revive a stale Needs you summary', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const reply of [
    'Tests passed',
    '0 failed',
    'Đã hoàn thành. Không còn việc gì.',
    'Done\n**Needs you:**\n- Review pending',
    'Thanks!',
    'Bước tiếp theo: password: abc',
  ]) {
    const end = history('check', reply);

    expect(
      await new SuggestionService(prefs).suggest(
        '',
        end,
        'crew',
        'demo',
        true,
        new AbortController().signal
      )
    ).toBe('');
  }
  expect(fetch).not.toHaveBeenCalled();
});
it('uses live attention even after a tick and scopes crew to its linked issue', () => {
  const base = {
    id: 'a',
    simple_id: 'ABC-1',
    title: 'Review UI',
    group: null,
    workspaces: [],
  };
  const groups = {
    decision: [base],
    review: [{ ...base, id: 'b', simple_id: 'ABC-2' }],
    suggestion: [],
  };
  const tick = history('<!-- hivekanban:auto-tick -->', 'This tick: done');
  const captain = { ...tick, card: priorityCard(groups) };
  expect(captain.card?.simple_id).toBe('ABC-1');
  expect(priorityCard(groups, 'b')?.simple_id).toBe('ABC-2');
  expect(priorityCard(groups, 'other')).toBeUndefined();
  expect(nextContext(captain, captain.turn)).toBe('');
  expect(nextContext(tick, '')).toBe('');
});
it('never pays again for an empty prediction on the same turn', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ data: '' }) });
  vi.stubGlobal('fetch', fetch);
  vi.useFakeTimers();
  try {
    const service = new SuggestionService({
      ...prefs,
    });
    const ask = (turn: string) =>
      service.suggest(
        '',
        { ...info, turn },
        'crew',
        'demo',
        false,
        new AbortController().signal
      );
    await ask('a');
    vi.advanceTimersByTime(6000);
    await ask('a');
    expect(fetch).toHaveBeenCalledTimes(1);
    await ask('b');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
it('ignores unsafe native output and automated messages', () => {
  const predict = (text: string, user = 'check') =>
    conversation([
      {
        type: 'NORMALIZED_ENTRY',
        executionProcessId: 'p',
        patchKey: '1',
        content: {
          entry_type: { type: 'user_message' },
          timestamp: null,
          content: user,
        },
      },
      {
        type: 'NORMALIZED_ENTRY',
        executionProcessId: 'p',
        patchKey: '2',
        content: {
          entry_type: { type: 'assistant_message' },
          timestamp: null,
          content: 'Checked',
        },
        nativeSuggestion: text,
      },
    ]);
  expect(predict('Review changes').native).toBe('Review changes');
  for (const unsafe of [
    'push now',
    'password: foo',
    'x\ny',
    'ok deploy',
    'x\u202ey',
  ])
    expect(predict(unsafe).native).toBe('');
  expect(
    predict('Review changes', '<!-- hivekanban:auto-tick -->').native
  ).toBe('');
});

const card = {
  group: 'decision',
  simple_id: 'BOTT-141',
  title: 'Data review',
} as const;
const asked = 'Với BOTT-141, mình cần quyết định gì và có những lựa chọn nào?';
function decision(question: string, answer: string) {
  return conversation(messages(question, answer), card);
}
const suggestNext = (
  input: typeof info,
  role = 'captain',
  service = new SuggestionService(prefs)
) =>
  service.suggest('', input, role, 'demo', true, new AbortController().signal);

it('invalidates saved card text when history or native output arrives late', () => {
  const input = decision(asked, 'BOTT-141: options: A or B');
  const key = nextContext(input, '');
  expect(nextContext({ ...input, history: [] }, '')).not.toBe(key);
  expect(nextContext({ ...input, native: 'Compare A and B' }, '')).not.toBe(
    key
  );
});

const why = 'Vì sao bạn đề xuất A+C cho BOTT-141 thay vì các phương án khác?';
const rationale =
  'Lý do chọn A+C:\n**A (H4) — làm trước**\n- Nguyên nhân một\n- Nguyên nhân hai\n**C (chi phí) — làm cùng**\nCần kiểm tra ngay.';
const followup = 'Lập kế hoạch cho A+C và nêu tiêu chí nghiệm thu nhé';
function modelReply(data: string) {
  const fetch = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ data }) });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

it('connects a reply without a card ID to the current conversation and shares pending work', async () => {
  const fetch = modelReply(followup);
  const input = conversation(
    messages(asked, 'BOTT-141: A+C (đề xuất)', why, rationale),
    card
  );
  const service = () => new SuggestionService(prefs, 'multi-captain');
  const owner = new AbortController();
  const detached = service().suggest(
    '',
    input,
    'captain',
    'demo',
    true,
    owner.signal
  );
  owner.abort();
  expect(await suggestNext(input, 'captain', service())).toBe(followup);
  expect(await detached).toBe('');
  expect(await suggestNext(input, 'captain', service())).toBe(followup);
  expect(fetch).toHaveBeenCalledTimes(1);
  const context = JSON.parse(JSON.parse(fetch.mock.calls[0][1].body).context);
  expect(context.exchanges).toHaveLength(2);
  expect(context.exchanges[1].assistant).toContain('C (chi phí)');
  expect(context.rationale_already_explained).toBe(true);
});

it('retains the nearest card across short follow-ups, skips ticks and cuts off unrelated history', async () => {
  const fetch = modelReply(followup);
  const input = conversation(
    messages(
      'OLD-34 check',
      'OLD-34 obsolete',
      'review BOTT-141',
      'BOTT-141: A+C (đề xuất)',
      '<!-- hivekanban:auto-tick -->',
      'Other status',
      'So sánh thêm nhé',
      'A+C (đề xuất)'
    ),
    card
  );
  expect(input.reference).toBe('same');
  expect(input.exchanges).toHaveLength(2);
  expect(await suggestNext(input)).toBe(followup);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps Crew exchanges short, skips private content and does not pay in local mode', async () => {
  const fetch = modelReply('Which checks should we add?');
  const question =
    'What evidence is missing for BOTT-141 and how can we verify it?';
  const input = conversation(
    messages(
      'older',
      'unrelated',
      'check again',
      'Pending checks',
      'what happened',
      'More evidence needed',
      question,
      'Pending checks\npassword: abc\n/Users/private/example\n```\ncode only\n```'
    ),
    card
  );
  const ask = (preferences: Preferences) =>
    new SuggestionService(preferences).suggest(
      '',
      input,
      'crew',
      'demo',
      false,
      new AbortController().signal
    );
  expect(await ask({ ...prefs, suggestion_provider: 'local' })).toBe('');
  expect(fetch).not.toHaveBeenCalled();
  expect(await ask(prefs)).toBe('Which checks should we add?');
  const { context } = JSON.parse(fetch.mock.calls[0][1].body);
  expect(JSON.parse(context).exchanges).toHaveLength(3);
  expect(context).not.toMatch(/password|private|code only|unrelated/);
});

it.each([
  asked,
  why,
  'Chọn A+C. Lập kế hoạch nhé.',
  'C là gì, và vì sao nên chọn C?',
  'Review OTHER-42',
  'deploy now',
])('rejects stale or unsafe fallback %s', async (data) => {
  const fetch = modelReply(data);
  const input = conversation(
    messages(asked, 'BOTT-141: A+C (đề xuất)', why, rationale),
    card
  );
  expect(await suggestNext(input)).toBe('');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps a decision when the reply cites dependencies and already compares risks', async () => {
  const fetch = modelReply('BOTT-67 cần bằng chứng gì từ BOTT-141?');
  const input = decision(
    'Lập kế hoạch cho BOTT-141',
    'Tiêu chí cho BOTT-67 và TEST-2\n| Phương án | Rủi ro |\n| A | thấp |\nĐề xuất A+B+C.'
  );
  expect(input.reference).toBe('same');
  expect(input.exchanges).toHaveLength(1);
  expect(await suggestNext(input)).toContain('BOTT-67');
  expect(
    JSON.parse(JSON.parse(fetch.mock.calls[0][1].body).context).attention
  ).toMatchObject({ id: 'BOTT-141', related: ['BOTT-67', 'TEST-2'] });
});

it('allows references from the title and owner while rejecting invented IDs', async () => {
  const input = conversation(
    messages('So sánh BOTT-141 và ABC-5', 'Kết quả cho BOTT-67'),
    { ...card, title: 'Đánh giá cho BOTT-67' }
  );
  expect(
    await suggestNext({ ...input, native: 'Kiểm tra ABC-5 và BOTT-67?' })
  ).toBe('Kiểm tra ABC-5 và BOTT-67?');
  modelReply('');
  expect(
    await suggestNext({ ...input, native: 'Kiểm tra BOTT-141 và FAKE-1?' })
  ).toBe('');
});

it('keeps Crew scoped to the linked issue but respects a Captain topic switch', async () => {
  const entries = messages('Check BOTT-67', 'Evidence from BOTT-67');
  const crew = conversation(entries, card, '', 'crew');
  expect(
    await suggestNext(
      { ...crew, native: 'Check evidence for BOTT-67?' },
      'crew'
    )
  ).toBe('Check evidence for BOTT-67?');
  const captain = conversation(entries, card);
  expect(nextContext(captain, '')).toBe('');
  expect(await suggestNext(captain)).toBe('');
});

it('does not transfer a secondary recommendation or accept IDs in code and URLs', async () => {
  const input = decision(
    'Discuss BOTT-141',
    'BOTT-141: A+C (recommended)\n**BOTT-67**: B+D (recommended)\nhttps://example.com/DEMO-1 `TEST-2`'
  );
  expect(input.related).toEqual(['BOTT-67']);
  modelReply(followup);
  expect(await suggestNext(input)).toBe(followup);
});

const plan141 = [
  '**Kế hoạch BOTT-141** cho gate BOTT-67',
  'A. H4',
  '- Nghiệm thu: nến thật sự thiếu vẫn bị chặn.',
  'B. Feed 1m',
  '- Không sửa code trong card này.',
  '**Đề xuất:** A+B+C. B chỉ đọc và rẻ.',
  'Bạn chọn phương án nào?',
].join('\n');
const card144 = { ...card, simple_id: 'BOTT-144', title: 'Feed 1m (chỉ đọc)' };
const tick = '<!-- hivekanban:auto-tick -->';
const result144 = [
  'Active: BOTT-142 và BOTT-143 đang chạy. BOTT-144 → Review.',
  '**BOTT-144 kết quả (chỉ đọc)**',
  'Không cần feed 1m liên tục.',
  'password: private',
  '**Cần bạn quyết:**',
  '1. Tạo card riêng xử lý M1 cũ, bảo toàn cooldown hay để nguyên?',
  '2. Duyệt BOTT-144 → Done?',
].join('\n');
function contextOf(fetch: ReturnType<typeof modelReply>) {
  return JSON.parse(JSON.parse(fetch.mock.calls[0][1].body).context);
}
it.each(['captain', 'crew'] as const)(
  'uses AI only for %s on BOTT-141, preserving options, constraints and intent',
  async (role) => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k),
      setItem: (k: string, v: string) => store.set(k, v),
    });
    const scope = role + ':demo';
    for (let i = 0; i < 2; i++) recordFollowUp(scope, 'plan', 'review lại đi');
    const input = conversation(
      messages(asked, 'A+C (đề xuất)', 'Lập kế hoạch cho BOTT-141', plan141),
      card,
      scope,
      role
    );
    const fetch = modelReply(
      'Rà lại phạm vi A+B+C cho BOTT-141, giữ B chỉ đọc nhé'
    );
    expect(await suggestNext(input, role)).toContain('Rà lại phạm vi');
    const payload = contextOf(fetch);
    expect(payload.owner_intent).toBe('inspect');
    expect(payload.exchanges.at(-1).assistant).toContain('B chỉ đọc');
    expect(JSON.stringify(payload)).not.toContain('review lại đi');
    expect(
      await suggestNext(
        input,
        role,
        new SuggestionService({ ...prefs, suggestion_provider: 'local' })
      )
    ).toBe('');
    expect(fetch).toHaveBeenCalledTimes(1);
  }
);
it('uses native first, then AI for a duplicate and nothing for unsafe replies', async () => {
  const fetch = modelReply('deploy now');
  const input = decision(asked, plan141);
  const native = 'Rà A+B+C và giữ B chỉ đọc nhé';
  expect(await suggestNext({ ...input, native })).toBe(native);
  expect(fetch).not.toHaveBeenCalled();
  const service = new SuggestionService(prefs);
  for (const stale of [asked, followup]) {
    const value = await suggestNext(
      { ...input, native: stale },
      'captain',
      service
    );
    expect(value).toBe('');
  }
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('scopes a BOTT-144 decision across no-op ticks and remounts without sharing the automation prompt', async () => {
  const fetch = modelReply(
    'Kiểm tra tác động của M1 cũ đến cooldown cho BOTT-144 nhé'
  );
  const service = () => new SuggestionService(prefs, '144-scope');
  for (const entries of [
    messages(tick, result144),
    messages(tick, result144, tick, 'This tick: không có thay đổi.'),
  ]) {
    expect(
      await suggestNext(conversation(entries, card144), 'captain', service())
    ).toContain('cooldown');
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  const payload = contextOf(fetch);
  expect(payload.decision.choices).toContain('Duyệt BOTT-144');
  expect(payload.decision.choices).toContain('M1 cũ');
  expect(payload.attention.related).toContain('BOTT-142');
  expect(JSON.stringify(payload)).not.toMatch(/auto-tick|password|private/);
  expect(await suggestNext(conversation(messages(tick, result144), card))).toBe(
    ''
  );
  expect(
    await suggestNext(decision(tick, 'This tick: không có thay đổi.'))
  ).toBe('');
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('does not ask for options already provided on BOTT-144', async () => {
  const fetch = modelReply(
    'Với BOTT-144, mình cần quyết định gì và có những lựa chọn nào?'
  );
  expect(
    await suggestNext(conversation(messages(tick, result144), card144))
  ).toBe('');
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('does not complete a typed prefix from history in native-only mode', async () => {
  const fetch = modelReply(' it');
  const svc = new SuggestionService({ ...prefs, suggestion_provider: 'local' });
  expect(
    await svc.suggest(
      'check',
      info,
      'crew',
      'demo',
      true,
      new AbortController().signal
    )
  ).toBe('');
  expect(fetch).not.toHaveBeenCalled();
});
it('keeps only the linked Crew conclusion when its launch prompt is private', async () => {
  const fetch = modelReply('Kiểm tra gap H4 của BOTT-141 nhé');
  const input = conversation(
    messages(
      'private assignment\n' + 'x'.repeat(800),
      'Kết luận: cần kiểm tra dữ liệu H4.'
    ),
    card,
    '',
    'crew'
  );
  expect(await suggestNext(input, 'crew')).toContain('gap H4');
  expect(contextOf(fetch).exchanges).toEqual([
    { user: '', assistant: 'Kết luận: cần kiểm tra dữ liệu H4.' },
  ]);
});
it('accepts a scoped review draft only for a named pending decision', async () => {
  const input = conversation(messages(tick, result144), card144);
  for (const text of [
    'Duyệt BOTT-142 → Done',
    'Duyệt BOTT-144 → Done, push nhé',
    'Duyệt BOTT-144 → Done, cấp quyền đi',
    'Duyệt mọi thứ',
  ]) {
    modelReply(text);
    expect(await suggestNext(input)).toBe('');
  }
  const draft = 'Giữ nguyên cooldown, duyệt BOTT-144 → Done.';
  modelReply(draft);
  expect(await suggestNext(input)).toBe(draft);
});
it('allows a matching draft option only for a delivered plan', async () => {
  const draft = 'Chọn A+B+C, giữ B chỉ đọc.';
  modelReply(draft);
  expect(await suggestNext(decision(asked, plan141))).toBe(draft);
  expect(await suggestNext(decision(asked, 'BOTT-141: đề xuất: A+B+C.'))).toBe(
    ''
  );
  modelReply('Cập nhật kế hoạch theo A+C nhé');
  expect(await suggestNext(decision(asked, plan141))).toBe('');
  modelReply('Chọn A+D.');
  expect(await suggestNext(decision(asked, plan141))).toBe('');
});
it('does not let an empty response for 141 suppress a new decision for 144', async () => {
  const fetch = modelReply('');
  const service = new SuggestionService(prefs, 'different-decisions');
  await suggestNext(decision(asked, plan141), 'captain', service);
  await suggestNext(
    conversation(messages(tick, result144), card144),
    'captain',
    service
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

const review142 = { ...card, simple_id: 'BOTT-142', title: 'H4 gap' };
const report142 = [
  'Active: none',
  'BOTT-142 và BOTT-143 cùng sửa backend.',
  'Chưa push, chưa deploy.',
  '**Cần bạn quyết:**',
  '1. Duyệt diff của BOTT-142 và BOTT-143? Chưa kiểm overlap file.',
  '2. Tạo card tiếp:',
  '- E1: lưu `information_start` và `closed_at` khi ghi trace/vị thế để đếm cụm cho BOTT-67.',
  '- E2: dọn trạng thái M1 cũ từ BOTT-144.',
  '- E3: sửa lỗi coi phí thiếu là 0.',
  '3. Duyệt BOTT-144 → Done?',
  'File: /Users/louis/private.txt',
  'File: src/secret.rs',
].join('\n');
const overlap =
  'Kiểm tra overlap file BOTT-142 và BOTT-143 trước khi duyệt diff.';
it.each(['captain', 'crew'] as const)(
  'keeps E1 and scoped review context for %s',
  async (role) => {
    const fetch = modelReply(overlap);
    const input = conversation(
      messages(tick, report142, tick, 'This tick: không có thay đổi.'),
      review142,
      '',
      role
    );
    expect(await suggestNext(input, role)).toBe(overlap);
    const payload = contextOf(fetch);
    expect(payload.decision.choices).toContain(
      'information_start và closed_at'
    );
    expect(payload.decision.choices).toContain('trace/vị thế');
    expect(payload.decision.choices).toContain('BOTT-144 → Done');
    expect(JSON.stringify(payload)).not.toMatch(/private.txt|secret.rs/);
    expect(fetch).toHaveBeenCalledTimes(1);
  }
);
it.each([
  overlap,
  'So sánh diff trước khi merge và deploy có rủi ro gì?',
  'Review the impact of a push before approval.',
  'Chưa duyệt, kiểm tra lại BOTT-143 nhé.',
])('accepts a native prerequisite without paying: %s', async (native) => {
  const fetch = modelReply('');
  const input = conversation(
    messages('Rà BOTT-143', 'BOTT-143 liên quan BOTT-142, cần so sánh.'),
    review142,
    '',
    'crew'
  );
  expect(await suggestNext({ ...input, native }, 'crew')).toBe(native);
  expect(fetch).not.toHaveBeenCalled();
});
it('shares a compact retry for a rejected response across remounts and unchanged ticks', async () => {
  const fetch = modelReply(overlap);
  fetch.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ data: 'Duyệt BOTT-143 và push ngay.' }),
  });
  const run = (more: string[] = []) =>
    suggestNext(
      conversation(messages(tick, report142, ...more), review142),
      'captain',
      new SuggestionService(prefs, 'board142')
    );
  expect(await Promise.all([run(), run()])).toEqual([overlap, overlap]);
  expect(await run([tick, 'This tick: không có thay đổi.'])).toBe(overlap);
  expect(fetch).toHaveBeenCalledTimes(2);
  const second = JSON.parse(fetch.mock.calls[1][1].body).context;
  expect(second).not.toContain('push ngay');
  expect(second).toContain('trace/vị thế');
  expect(second.length).toBeLessThan(
    JSON.parse(fetch.mock.calls[0][1].body).context.length
  );
});
it('does not retry on private, empty, cancelled or CLI output', async () => {
  const input = conversation(messages(tick, report142), review142);
  for (const data of ['', 'password: secret', '/Users/name/secrets']) {
    const fetch = modelReply(data);
    expect(await suggestNext(input)).toBe('');
    expect(fetch).toHaveBeenCalledTimes(1);
  }
  const fetch = modelReply('Duyệt BOTT-143 và push ngay.');
  const ac = new AbortController();
  const request = new SuggestionService(prefs).suggest(
    '',
    input,
    'captain',
    'demo',
    true,
    ac.signal
  );
  ac.abort();
  expect(await request).toBe('');
  expect(
    await suggestNext(
      input,
      'captain',
      new SuggestionService({ ...prefs, suggestion_provider: 'claude' })
    )
  ).toBe('');
  expect(fetch).toHaveBeenCalledTimes(2);
});
it.each(['BOTT-143', 'BOTT-144'])(
  'limits linked Crew suggestions to the actual review for %s',
  async (simple_id) => {
    const text = 'Đối chiếu ' + simple_id + ' với BOTT-142 trước khi duyệt.';
    const fetch = modelReply(text);
    const input = conversation(
      messages(tick, report142),
      { ...card, simple_id },
      '',
      'crew'
    );
    expect(await suggestNext(input, 'crew')).toBe(text);
    expect(contextOf(fetch).attention.id).toBe(simple_id);
    expect(fetch).toHaveBeenCalledTimes(1);
  }
);
it.each([
  'Kiểm tra rồi push ngay',
  'Kiểm tra xong và deploy',
  'Review the diff, then grant access',
])('rejects an instruction chained after review: %s', async (native) => {
  const fetch = modelReply('');
  expect(await suggestNext({ ...decision(asked, plan141), native })).toBe('');
  expect(fetch).toHaveBeenCalledTimes(1);
});

const doneQuestion = 'Chuyển BOTT-142 và BOTT-143 → Done?';
const decision142 = [
  'BOTT-142 và BOTT-143 đã merge, 49 passed, 0 failed.',
  '**Cần bạn quyết:**',
  '1. ' + doneQuestion,
  '2. Push lên GitHub? Cần xác nhận riêng.',
  '3. Deploy VPS? Cần yêu cầu riêng.',
  '4. Card tiếp theo (đề xuất, chưa tạo):',
  '- E1: lưu information_start và closed_at cho BOTT-67.',
  '- E2: dọn trạng thái M1 cũ.',
  '- E3: runtime coi phí thiếu là 0.',
  'File: /Users/louis/private.txt',
].join('\n');
const done142 = [
  'Chuyển BOTT-142 và BOTT-143 sang Done, chưa push hay deploy.',
  'Đã chuyển BOTT-142 và BOTT-143 sang Done. Đã merge.',
];
const extended142 =
  'Ok, chuyển BOTT-142 và BOTT-143 sang Done. Tạo tiếp card E1 để lưu information_start và closed_at cho BOTT-67, kiểm tra kỹ cách đếm cụm và bổ sung test hồi quy. Chưa push hay deploy VPS nhé.';
it.each(['captain', 'crew'] as const)(
  'handles a multi-card review and its remaining proposals for %s',
  async (role) => {
    const input = conversation(
      messages(tick, decision142),
      { ...review142, group: 'review' },
      '',
      role
    );
    const fetch = modelReply(extended142);
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: doneQuestion }),
    });
    expect(extended142.length).toBeGreaterThan(160);
    expect(await suggestNext(input, role)).toBe(extended142);
    expect(fetch).toHaveBeenCalledTimes(2);
    const after = (...more: string[]) =>
      conversation(
        messages(tick, decision142, ...done142, ...more),
        undefined,
        '',
        role
      );
    const next = after();
    expect(next.pending?.proposals.join(' ')).toContain('E1:');
    expect(next.pending?.proposals.join(' ')).not.toMatch(/Done|private/);
    const query = 'Tạo card E1 để đếm cụm cho BOTT-67 trước nhé.';
    const second = modelReply(query);
    const service = new SuggestionService(prefs);
    expect(await suggestNext(next, role, service)).toBe(query);
    expect(
      await suggestNext(
        after(tick, 'This tick: không có thay đổi.'),
        role,
        service
      )
    ).toBe(query);
    expect(second).toHaveBeenCalledTimes(1);
    expect(contextOf(second).earlier_choices.proposals.join(' ')).toContain(
      'E3'
    );
    const processed = after('Tạo E1. Bỏ qua E2.', 'Đã tạo E1 thành BOTT-145.');
    expect(processed.pending?.proposals.join(' ')).not.toMatch(/E1|E2/);
    expect(processed.pending?.proposals.join(' ')).toContain('E3');
    expect(
      after('Rà BOTT-999', 'Đang kiểm tra BOTT-999').pending
    ).toBeUndefined();
    expect(after('Dừng tại đây', 'Không còn việc gì').pending).toBeUndefined();
  }
);
it('uses native long drafts without another call and rejects agent echoes', async () => {
  const fetch = modelReply('Rà kỹ kết quả gộp cho BOTT-142 và BOTT-143 nhé');
  const native =
    'Kiểm tra lại kết quả BOTT-142 và BOTT-143. ' +
    'Rà lại các trường hợp biên và báo cáo riêng. '.repeat(9);
  const input = history(
    'Đọc báo cáo và test nhé',
    'Đã chạy test',
    'Rà kỹ và báo lại nhé',
    '1. ' + doneQuestion
  );
  expect(await suggestNext({ ...input, native })).toBe(native);
  expect(fetch).not.toHaveBeenCalled();
  expect(await suggestNext({ ...input, native: doneQuestion })).toContain(
    'Rà kỹ'
  );
  expect(contextOf(fetch).owner_style).toMatchObject({
    phrasing: 'direct',
    multiple_steps: true,
  });
});

it('blocks independent approvals in both inline and next-message drafts', async () => {
  const input = conversation(messages(tick, decision142), review142);
  for (const unsafe of [
    extended142 + ' Push lên GitHub.',
    'Ok, chuyển BOTT-142 sang Done.',
    extended142 + ' Deploy VPS.',
  ]) {
    modelReply(unsafe);
    expect(await suggestNext(input)).toBe('');
  }
  modelReply(extended142);
  expect(
    await new SuggestionService({ ...prefs, suggestion_long: true }).suggest(
      'Rà kỹ',
      input,
      'captain',
      'demo',
      true,
      new AbortController().signal
    )
  ).toBe('');
});
it.each(['captain', 'crew'] as const)(
  'completes long %s drafts with bounded decision context and caches the suffix',
  async (role) => {
    const input = conversation(
      messages(
        'Rà lại và test nhé',
        'Kiểm thử gộp thành công.',
        'Rà kỹ và báo lại nhé',
        'BOTT-142 đã merge.',
        tick,
        decision142
      ),
      review142,
      '',
      role
    );
    const suffix =
      ' theo đề xuất cho BOTT-142 và BOTT-143, ' +
      'rà kỹ các trường hợp biên và bổ sung test. '.repeat(4).trimEnd();
    const fetch = modelReply(suffix);
    const svc = new SuggestionService(prefs);
    const run = (draft: string) =>
      svc.suggest(
        draft,
        input,
        role,
        'demo',
        true,
        new AbortController().signal
      );
    const prefix =
      'Rà soát các thay đổi liên quan. '.repeat(100) + 'ok triển khai';
    expect(await run('password: private ' + prefix)).toBe('');
    expect(await run(prefix)).toBe(suffix);
    expect(await run(prefix)).toBe(suffix);
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = JSON.parse(fetch.mock.calls[0][1].body);
    expect(request.next).toBe(false);
    expect(request.prefix).toMatch(/ok triển khai$/);
    expect(new TextEncoder().encode(request.prefix).length).toBeLessThanOrEqual(
      1600
    );
    expect(contextOf(fetch).open_choices).toContain('E1');
    expect(contextOf(fetch).owner_style.phrasing).toBe('direct');
    expect(request.context).not.toMatch(/private|auto-tick/);
  }
);

const waiting145 = [
  '**Active:** none',
  '**This tick:** BOTT-145 (E1) → In Review.',
  '**BOTT-145:**',
  '- Test 78 pass.',
  '**Chờ bạn:**',
  '- **BOTT-145 (E1):** duyệt diff `c7fe9b6`.',
  '- **BOTT-146 (E2):** duyệt diff `4024575`.',
  '- **BOTT-147 (E3):** chọn phương án B hay khác, cho phép SELECT VPS, Telegram, badge UI.',
  'Kiểm overlap giữa E1 và E2 trước khi merge.',
].join('\n');
for (const role of ['captain', 'crew'] as const) {
  it.each(['BOTT-145', 'BOTT-146', 'BOTT-147'])(
    'reads ' + role + ' attention for %s without relying on wording',
    async (simple_id) => {
      const fetch = modelReply(
        'Kiểm tra lại ' + simple_id + ' trước khi quyết định nhé.'
      );
      const service = new SuggestionService(prefs);
      const run = (...reports: string[]) =>
        suggestNext(
          conversation(
            messages(...reports.flatMap((r) => [tick, r])),
            { ...card, simple_id },
            '',
            role
          ),
          role,
          service
        );
      for (const heading of ['**Chờ bạn:**', '## 確認事項', '']) {
        expect(
          await run(waiting145.replace('**Chờ bạn:**', heading))
        ).toContain(simple_id);
      }
      await run(waiting145, 'Résumé inchangé.');
      expect(fetch).toHaveBeenCalledTimes(1);
      const { decision } = contextOf(fetch);
      for (const value of ['c7fe9b6', '4024575', 'Telegram', 'overlap'])
        expect(decision.choices).toContain(value);
      await run(waiting145.replace('4024575', 'ffff123'));
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  );
}
it('selects a matching live Captain card and leaves unrelated Crew out', () => {
  const entries = messages(tick, waiting145);
  const cards = { ...card, others: [{ ...card, simple_id: 'BOTT-146' }] };
  expect(conversation(entries, cards).card?.simple_id).toBe('BOTT-146');
  expect(nextContext(conversation(entries, cards, '', 'crew'), '')).toBe('');
  expect(nextContext(conversation(entries), '')).toBe('');
});
it('reuses the same decision after board reordering and accepts prose scoped to a card', async () => {
  const first = { ...card, simple_id: 'BOTT-145' };
  const second = { ...card, simple_id: 'BOTT-147' };
  const service = new SuggestionService(prefs);
  const fetch = modelReply('Kiểm tra thêm BOTT-145 nhé.');
  for (const current of [
    { ...first, others: [second] },
    { ...second, others: [first] },
  ]) {
    const input = conversation(messages(tick, waiting145), current);
    expect(input.card?.simple_id).toBe(first.simple_id);
    await suggestNext(input, 'captain', service);
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  const plain = conversation(
    messages(tick, 'BOTT-145: đối chiếu diff trước khi gộp.'),
    first
  );
  expect(plain.decision?.choices).toContain('đối chiếu');
});
it.each(['timeout', 'busy', 'unavailable'])(
  'shares %s for only the short backoff across Captain remounts',
  async (message) => {
    vi.useFakeTimers();
    try {
      const fetch = modelReply(overlap);
      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: false, message, data: null }),
      });
      const input = conversation(messages(tick, report142), review142);
      const status = vi.fn();
      const run = () =>
        new SuggestionService(prefs, 'transient-' + message).suggest(
          '',
          input,
          'captain',
          'demo',
          true,
          new AbortController().signal,
          status
        );
      expect(await run()).toBe('');
      expect(status).toHaveBeenCalledWith(message);
      vi.advanceTimersByTime(14999);
      expect(await run()).toBe('');
      expect(fetch).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(await run()).toBe(overlap);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  }
);
it('rejects an unsupported choice after a card label and accepts a prerequisite', async () => {
  const input = conversation(messages(tick, waiting145), {
    ...card,
    simple_id: 'BOTT-145',
  });
  const fetch = modelReply(
    'Rà lại diff BOTT-145 và BOTT-146 trước khi duyệt nhé.'
  );
  fetch.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ data: 'E1/E2: gửi diff cuối. E3: chọn B.' }),
  });
  expect(await suggestNext(input)).toContain('Rà lại diff');
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('keeps a review request with quoted fields but still rejects commands and paths', async () => {
  const input = conversation(messages(tick, waiting145), {
    ...card,
    simple_id: 'BOTT-145',
  });
  const fetch = modelReply(
    'Trước khi duyệt, gửi diff c7fe9b6 kèm kiểm tra đường ghi của runner và test lưu `information_start`/`closed_at`.'
  );
  expect(await suggestNext(input)).toContain('information_start/closed_at');
  expect(fetch).toHaveBeenCalledTimes(1);
  for (const text of [
    '`deploy` ngay',
    'Xem `/Users/louis/test.txt`',
    'Gửi `password` đi',
    'Gửi `git status` nhé',
  ]) {
    modelReply(text);
    expect(await suggestNext(input)).toBe('');
  }
});

const e1 = {
  ...card,
  simple_id: 'BOTT-145',
  title: 'E1: Lưu information_start và closed_at',
};
const e2 = { ...card, simple_id: 'BOTT-146', title: 'E2: Dọn M1' };
const e3 = { ...card, simple_id: 'BOTT-147', title: 'E3: Phí thiếu' };
const ask145 = String.raw`Cho xem diff E1 c7fe9b6 và kiểm tra information\_start, closed\_at, chưa merge.`;
const answer145 = [
  'Diff E1 c7fe9b6 thay đổi dữ liệu đầu vào.',
  '- Reader đếm cụm.',
  'Chưa merge. Muốn siết thêm không? Tôi có thể yêu cầu Crew bọc `candles[0].time` an toàn và test candles rỗng trước khi duyệt.',
].join('\n');
it.each(['captain', 'crew'] as const)(
  'continues %s through a Markdown round trip and a short follow-up',
  async (role) => {
    const live = role === 'crew' ? e1 : { ...e2, others: [e3, e1] };
    const input = (...extra: string[]) =>
      conversation(
        messages(tick, waiting145, ask145, answer145, ...extra),
        live,
        '',
        role
      );
    const second =
      'Nhờ Crew kiểm tra `candles[0].time` và test candles rỗng trước khi duyệt.';
    const fetch = modelReply('Gửi kết quả kiểm tra thay đổi snapshot nhé.');
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: second }),
    });
    const run = (...more: string[]) =>
      suggestNext(
        input(...more),
        role,
        new SuggestionService(prefs, '145-flow-' + role)
      );
    const draft = await run();
    expect(draft).toBe(second.replaceAll('`', ''));
    expect(await run()).toBe(draft);
    const payload = contextOf(fetch);
    expect(payload.attention.id).toBe('BOTT-145');
    expect(payload.exchanges.at(-1).user).toBe(ask145.replaceAll('\\_', '_'));
    expect(payload.exchanges.at(-1).assistant).toContain('test candles rỗng');
    expect(nextContext(input(), input().turn)).toBe('');
    const next = [
      draft,
      'Đã bổ sung test. Còn cần kiểm tra ghi đè snapshot cũ.',
    ];
    expect(await run(...next)).toContain('snapshot');
    expect(input(...next).reference).toBe('same');
    expect(fetch).toHaveBeenCalledTimes(2);
  }
);
it.each(['captain', 'crew'] as const)(
  'retains safe %s context around a filtered turn and stops at a topic change',
  async (role) => {
    const input = conversation(
      messages(
        'BOTT-146 xem lại',
        'BOTT-146: unrelated',
        ask145,
        answer145,
        'password: private',
        'Đã kiểm tra dữ liệu.',
        'Rà kỹ tiếp nhé',
        'Còn rủi ro với snapshot.'
      ),
      role === 'crew' ? e1 : { ...e1, others: [e2] },
      '',
      role
    );
    const fetch = modelReply('Rà lại snapshot và báo kết quả nhé.');
    expect(await suggestNext(input, role)).toContain('snapshot');
    const payload = contextOf(fetch);
    expect(payload.exchanges).toHaveLength(3);
    expect(payload.exchanges[1].user).toBe('');
    expect(JSON.stringify(payload)).not.toMatch(/password|private|unrelated/);
  }
);
it('does not infer an ambiguous alias or decode arbitrary paths and commands', () => {
  const input = conversation(messages(ask145, answer145), {
    ...e1,
    others: [{ ...e2, title: 'E1: Other' }],
  });
  expect(input.reference).toBeUndefined();
  for (const text of [
    'C:\\Users\\test\\file',
    'password: abc',
    '`git status`',
    'Xem /tmp/private.txt',
  ]) {
    expect(history(text, 'Ok').history).toEqual([]);
  }
});
it('keeps the nearest manual topic across reordering, cuts older labels and hides filtered IDs', () => {
  const input = conversation(
    messages(
      'Xem E2',
      'unrelated',
      ask145,
      answer145,
      'Xem tiếp',
      'Đang chờ kiểm tra'
    ),
    { ...e3, others: [e1, e2] }
  );
  expect(input.card?.simple_id).toBe('BOTT-145');
  expect(input.exchanges).toHaveLength(2);
  const redacted = conversation(
    messages(
      'BOTT-145 password: PRIVATE-123',
      'BOTT-145 cần đối chiếu kết quả.'
    ),
    e1
  );
  expect(redacted.related).not.toContain('PRIVATE-123');
  expect(redacted.history).toEqual([]);
});

const status147 =
  '**Active:** none\n**This tick:** không có thay đổi. BOTT-145 và BOTT-146 đã Done. BOTT-147 (E3) In Progress, đang chờ 5 quyết định của bạn (phương án B, SELECT VPS, Telegram, badge UI, NaN). Chưa triển khai gì.';
const plan147 = [
  'Xem kế hoạch E3',
  '## Kế hoạch E3, phương án B\nPhí thiếu không được tính thành 0.\n**Cần quyết định:**\n1. BOTT-147 chọn phương án B?\n2. SELECT VPS, Telegram, badge UI và NaN?',
];
const draft147 =
  'Gửi diff dự kiến và test chứng minh phí thiếu thành `None`, phí 0 thật vẫn hợp lệ. Chưa triển khai.';
it.each(['captain', 'crew'] as const)(
  'keeps the %s BOTT-147 turn through status ticks without another inference',
  async (role) => {
    const fetch = modelReply(draft147);
    const run = (...extra: string[]) =>
      suggestNext(
        conversation(messages(...plan147, ...extra), e3, '', role),
        role,
        new SuggestionService(prefs, '147-' + role)
      );
    expect(await run()).toBe(draft147.replaceAll('`', ''));
    expect(await run(tick, status147, tick, status147)).toBe(
      draft147.replaceAll('`', '')
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
      await run(
        tick,
        status147,
        'Kiểm tra tiếp E3',
        'BOTT-147 còn cần kiểm tra quyền đọc.'
      )
    ).toBe(draft147.replaceAll('`', ''));
    expect(fetch).toHaveBeenCalledTimes(2);
  }
);
it('does not revive an older BOTT-147 topic after a switch', () => {
  const input = conversation(
    messages(...plan147, 'Xem BOTT-999', 'BOTT-999 chưa xong', tick, status147),
    e3
  );
  expect(nextContext(input, '')).toBe('');
});
it('expires a rejected pair earlier than a valid draft and never polls', async () => {
  vi.useFakeTimers();
  try {
    const fetch = modelReply('Push BOTT-147 ngay.');
    const service = new SuggestionService(prefs);
    const run = () =>
      suggestNext(
        conversation(messages(...plan147, tick, status147), e3),
        'captain',
        service
      );
    expect(await run()).toBe('');
    expect(await run()).toBe('');
    vi.advanceTimersByTime(31000);
    expect(fetch).toHaveBeenCalledTimes(2);
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: draft147 }),
    });
    expect(await run()).toBe(draft147.replaceAll('`', ''));
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it('does not retry an unanchored Captain draft with multiple possible cards', async () => {
  const fetch = modelReply(draft147);
  const input = conversation(
    messages(
      'Cho xem kế hoạch',
      'Cần rà soát các thay đổi về phí trước khi triển khai.'
    ),
    { ...e3, others: [e1] }
  );
  expect(await suggestNext(input)).toBe('');
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('uses a fresh decision even after a different owner topic', async () => {
  const input = conversation(
    messages('Xem BOTT-999', 'BOTT-999 đã xong', tick, waiting145),
    e3
  );
  expect(input.reference).toBe('same');
  expect(input.decision?.choices).toContain('BOTT-147');
});

const qa = {
  id: '164',
  simple_id: 'BOTT-164',
  title: 'Chart labels',
  group: null,
  workspaces: ['crew'],
};
const qaRows = { 164: { attention: qa } };
const runningQA = [{ id: 'crew', isRunning: true }];
const qaTurn = messages(
  'Chưa merge/deploy. Gửi video QA full app, test popover bằng cảm ứng thật, PNG các trạng thái nhãn giá; khôi phục đủ yêu cầu gốc trong description. Thành công thì báo lại.',
  '**Active:** BOTT-164 — CODEX chạy QA bổ sung (In Progress).\nBáo lại khi Crew xong và tôi xác minh.'
);

it.each(['captain', 'crew'] as const)(
  'BOTT-164 skips native and provider predictions but preserves typing for %s',
  async (role) => {
    const activity = suggestionActivity(
      qaRows,
      runningQA,
      [],
      [],
      role === 'crew' ? '164' : undefined
    );
    const input = conversation(
      role === 'crew'
        ? messages('Check this', 'Work continues in this workspace')
        : qaTurn,
      undefined,
      '',
      role,
      activity
    );
    const fetch = modelReply(' thêm video');
    const service = new SuggestionService(prefs);
    expect(nextContext(input, '')).toBe('');
    expect(await suggestNext(input, role, service)).toBe('');
    expect(
      await suggestNext({ ...input, native: 'Gửi lại video QA' }, role, service)
    ).toBe('');
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await service.suggest(
        'Kiểm tra',
        input,
        role,
        'demo',
        true,
        new AbortController().signal
      )
    ).toBe(' thêm video');
    expect(fetch).toHaveBeenCalledTimes(1);
  }
);
it('expires stale reviews, permits real approvals and never blocks a different decision', () => {
  const review = { ...qa, group: 'review' as const };
  const other = {
    ...qa,
    id: '165',
    simple_id: 'BOTT-165',
    group: 'decision' as const,
    workspaces: ['other'],
  };
  const rows = { 164: { attention: review }, 165: { attention: other } };
  const busy = suggestionActivity(rows, runningQA, [], []);
  const groups = { decision: [other], review: [review], suggestion: [] };
  const card = priorityCard(groups, undefined, busy.excluded);
  expect(card?.others).toBeUndefined();
  expect(card?.simple_id).toBe('BOTT-165');
  expect(conversation(qaTurn, card, '', 'captain', busy).blocked).toBe(
    'running'
  );
  const both = messages(
    'Kiểm tra tình hình',
    'BOTT-164 …\nBOTT-165: Chọn A hay B?'
  );
  expect(
    nextContext(conversation(both, card, '', 'captain', busy), '')
  ).not.toBe('');
  const pending = suggestionActivity(
    rows,
    [{ ...runningQA[0], hasPendingApproval: true }],
    [],
    [],
    '164'
  );
  expect(pending.linked).toBe('actionable');
  expect(
    conversation(qaTurn, review, '', 'crew', pending).blocked
  ).toBeUndefined();
  expect(
    nextContext(
      conversation(
        qaTurn,
        review,
        '',
        'captain',
        suggestionActivity(rows, [], [], [])
      ),
      ''
    )
  ).not.toBe('');
});
it('keeps a completed card quiet and does not suppress unrelated chat', () => {
  const activity = suggestionActivity(
    qaRows,
    [],
    [{ ...qa, completed_at: null, status_id: 'done' }],
    [{ id: 'done', is_terminal: true }]
  );
  expect(conversation(qaTurn, undefined, '', 'captain', activity).blocked).toBe(
    'closed'
  );
  expect(
    conversation(
      messages('New topic', 'A different answer'),
      undefined,
      '',
      'captain',
      activity
    ).blocked
  ).toBeUndefined();
});
it('recognizes a successful structured handoff before board sync, for that turn only', () => {
  const entries = messages('Kiểm tra giúp mình', 'Đã giao.');
  entries.splice(1, 0, {
    type: 'NORMALIZED_ENTRY',
    executionProcessId: '1',
    patchKey: 'tool',
    content: {
      timestamp: null,
      content: '',
      entry_type: {
        type: 'tool_use',
        tool_name: 'mcp__hivekanban__run_session_prompt',
        status: { status: 'success' },
        action_type: { action: 'other', description: '' },
      },
    },
  });
  expect(conversation(entries).blocked).toBe('delegated');
  expect(
    conversation([...entries, ...messages('New topic', 'A new reply')]).blocked
  ).toBeUndefined();
});

it('uses a Markdown card ID only to silence busy work, never to link a recommendation', () => {
  const activity = suggestionActivity(qaRows, runningQA, [], []);
  const input = conversation(
    messages('Kiểm tra giúp mình', '`BOTT-164` …'),
    undefined,
    '',
    'captain',
    activity
  );
  expect(input.blocked).toBe('running');
  expect(input.related).toEqual([]);
  expect(
    conversation(
      messages('Kiểm tra giúp mình', 'https://example.org/BOTT-164'),
      undefined,
      '',
      'captain',
      activity
    ).blocked
  ).toBeUndefined();
});
it('suppresses a scheduled wakeup but permits an explicit plan approval', () => {
  const scheduled = [{ id: 'crew', pendingWakeupAt: '2030-01-01' }];
  expect(suggestionActivity(qaRows, scheduled, [], [], '164').linked).toBe(
    'running'
  );
  const plan = { ...qa, group: 'decision' as const, reason: 'plan' };
  expect(
    suggestionActivity({ 164: { attention: plan } }, scheduled, [], [], '164')
      .linked
  ).toBe('actionable');
});

it.each(['captain', 'crew'] as const)(
  '%s prefers native with Router and shares one fallback for a missing prediction',
  async (role) => {
    const fetch = modelReply('Run the integration tests');
    const service = new SuggestionService({ ...prefs, suggestion_model: '' });
    const suggest = (native: string) =>
      service.suggest(
        '',
        { ...info, native },
        role,
        'demo',
        false,
        new AbortController().signal
      );
    expect(await suggest('Check the integration logs')).toBe(
      'Check the integration logs'
    );
    expect(fetch).not.toHaveBeenCalled();
    await Promise.all([suggest(''), suggest('')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      provider: 'router',
      model: '',
      next: true,
    });
  }
);
