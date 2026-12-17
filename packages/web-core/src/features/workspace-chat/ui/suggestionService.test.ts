import { recordFollowUp } from './ownerFollowUps';
import { afterEach, expect, it, vi } from 'vitest';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import {
  conversation,
  localPrompt,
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
  suggestion_ai_first: false,
};
afterEach(() => vi.unstubAllGlobals());
it('learns a prior follow-up for similar replies within this session', () => {
  const a = history(
    'test it',
    'Integration tests are pending',
    'show coverage',
    'here it is',
    'test again',
    'Integration tests are pending'
  );
  expect(localPrompt(a, false)).toBe('show coverage');
  expect(localPrompt(info, false)).not.toBe('show coverage');
  expect(
    localPrompt(
      history(
        'test it',
        'Integration tests are pending',
        'deploy now',
        'ready',
        'test it',
        'Integration tests are pending'
      ),
      false
    )
  ).not.toContain('deploy');
});
it('ignores ticks, secrets and unfinished turns', () => {
  expect(history('<!-- hivekanban:auto-tick -->', 'tests passed').reply).toBe(
    ''
  );
  expect(history('request', 'response', 'more').reply).toBe('');
  expect(history('password: hello', 'answer').history).toEqual([]);
});
it('uses local matching first and never contacts a model in local mode', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  expect(
    await new SuggestionService(prefs).suggest(
      'check',
      info,
      'captain',
      'demo',
      false,
      signal
    )
  ).toBe(' it');
  expect(
    await new SuggestionService({
      ...prefs,
      suggestion_provider: 'local',
    }).suggest('', info, 'crew', 'demo', true, signal)
  ).toMatch(/kiểm thử/);
  expect(fetch).not.toHaveBeenCalled();
});
it('requests once per turn and falls back on unsafe output', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: 'deploy now' }),
  });
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
    suggestion_ai_first: true,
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
  expect(await suggest()).toBe(localPrompt(info, false));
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
it('backs off after network errors and still completes locally', async () => {
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
    suggestion_ai_first: true,
  });
  const signal = new AbortController().signal;
  expect(
    await service.suggest('check', info, 'crew', 'demo', false, signal)
  ).toBe(' it');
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
  expect(localPrompt(md, true)).toBe('commit/push');
});

it('allows Vietnamese technical phrases like trình duyệt while blocking approval phrases', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: ' và API' }),
  });
  vi.stubGlobal('fetch', fetch);
  const service = new SuggestionService({
    ...prefs,
    suggestion_ai_first: true,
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
  expect(localPrompt(blocked, true)).not.toContain('Duyệt');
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
    expect(localPrompt(end, true)).toBe('');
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
  expect(localPrompt(captain, true)).toContain('ABC-1');
  expect(
    localPrompt({ ...tick, card: priorityCard(groups, 'b') }, false)
  ).toContain('ABC-2');
  expect(priorityCard(groups, 'other')).toBeUndefined();
  expect(nextContext(captain, captain.turn)).toBe('');
  expect(nextContext(tick, '')).toBe('');
});
it('reads an unresolved point after a status line and skips code blocks', () => {
  const last = history(
    'check',
    'Tests passed\n```\nPassword?\n```\nVẫn lỗi khi đăng nhập'
  );
  expect(nextContext(last, '')).toBe('Vẫn lỗi khi đăng nhập');
  expect(nextContext(last, last.turn)).toBe('');
  expect(localPrompt(last, true)).toMatch(/nguyên nhân/);
});

it('uses native or scoped attention without asking a second model', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const svc = new SuggestionService({ ...prefs, suggestion_ai_first: true });
  const input = { ...info, native: 'Review ABC-10', action: '' };
  const suggest = (ctx: typeof info) =>
    svc.suggest(
      '',
      ctx,
      'captain',
      'demo',
      false,
      new AbortController().signal
    );
  expect(await suggest(input)).toBe('Review ABC-10');
  expect(
    await suggest({
      ...input,
      card: { group: 'decision', simple_id: 'ABC-1', title: 'Review' },
    })
  ).toContain('decision');
  expect(await suggest({ ...input, turn: '' })).toBe('');
  expect(fetch).not.toHaveBeenCalled();
});
it('skips the extra Claude CLI spawn on a native session even if the CLI declines', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const svc = new SuggestionService({
    ...prefs,
    suggestion_provider: 'claude',
    suggestion_model: '',
  });
  expect(
    await svc.suggest(
      '',
      info,
      'crew',
      'demo',
      false,
      new AbortController().signal,
      true
    )
  ).toMatch(/tests/);
  expect(fetch).not.toHaveBeenCalled();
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
      suggestion_ai_first: true,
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

it('uses local actions first and shares paid results only within a session', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: 'Check integration tests again' }),
  });
  vi.stubGlobal('fetch', fetch);
  const ask = (session: string, aiFirst: boolean) =>
    new SuggestionService(
      { ...prefs, suggestion_ai_first: aiFirst },
      session
    ).suggest('', info, 'crew', 'demo', false, new AbortController().signal);
  expect(await ask('a', false)).toBe(localPrompt(info, false));
  expect(fetch).not.toHaveBeenCalled();
  expect(await ask('a', true)).toBe('Check integration tests again');
  expect(await ask('a', true)).toBe('Check integration tests again');
  expect(fetch).toHaveBeenCalledTimes(1);
  await ask('b', true);
  expect(fetch).toHaveBeenCalledTimes(2);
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

it('follows the recommendation and the investigation separately without a paid call', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const captain = decision(
    asked,
    'BOTT-141 xong. Cần bạn 3 quyết định.\nLựa chọn thực tế: **A+C** (đề xuất), A+B+C hoặc F.'
  );
  const crew = decision('review', 'Ưu tiên điều tra gap H4, nhu cầu feed 1m.');
  expect(await suggestNext({ ...captain, native: asked })).toContain('A+C');
  expect(await suggestNext(crew, 'crew')).toContain('gap H4');
  expect(
    await suggestNext({ ...captain, native: 'So sánh chi phí từng phương án?' })
  ).toBe('So sánh chi phí từng phương án?');
  expect(await suggestNext(decision(asked, 'OTHER-12: B+C (đề xuất)'))).toBe(
    ''
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('skips ticks and asks the model once when the local suggestion repeats', async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: 'So sánh hai phương án nhé' }),
  });
  vi.stubGlobal('fetch', fetch);
  const tick = decision(
    '<!-- hivekanban:auto-tick -->',
    'BOTT-141: A+C (đề xuất)'
  );
  expect(
    await suggestNext({
      ...tick,
      history: [asked.toUpperCase().replace('?', '  ')],
    })
  ).toBe('');
  expect(fetch).not.toHaveBeenCalled();
  const response = 'BOTT-141: A+C (đề xuất)';
  const question = await suggestNext(decision(asked, response));
  expect(await suggestNext(decision(question, response))).toBe(
    'So sánh hai phương án nhé'
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects a repeated model question and keeps a single paid request across card changes', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ data: asked }) });
  vi.stubGlobal('fetch', fetch);
  const svc = () =>
    new SuggestionService(
      { ...prefs, suggestion_ai_first: true },
      'attention-test'
    );
  const input = decision(asked, 'BOTT-141: A+C (đề xuất)');
  expect(await suggestNext(input, 'captain', svc())).toContain('A+C');
  const other = conversation(messages('review', 'BOTT-142: B+D (đề xuất)'), {
    ...card,
    simple_id: 'BOTT-142',
  });
  expect(await suggestNext(other, 'captain', svc())).toContain('BOTT-142');
  expect(fetch).toHaveBeenCalledTimes(1);
});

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
  expect(context.next_focus).toContain('plan and acceptance criteria');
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
  expect(await suggestNext(input)).toContain('Lập kế hoạch A+C');
  expect(fetch).not.toHaveBeenCalled();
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
  expect(fetch).toHaveBeenCalledTimes(1);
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
  expect(
    await suggestNext({ ...input, native: 'Kiểm tra BOTT-141 và FAKE-1?' })
  ).toBe(asked);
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
  expect(await suggestNext(input)).toContain('Lập kế hoạch A+C');
});

it('asks for a plan when a revised proposal has no acceptance criteria', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const input = conversation(
    messages(
      asked,
      'BOTT-141: A+C (đề xuất)',
      'Kế hoạch BOTT-141',
      'Liên quan BOTT-67\n| Phương án | Rủi ro |\n**Đề xuất:** A+B+C. Làm B trước.'
    ),
    card
  );
  expect(await suggestNext(input)).toContain('Lập kế hoạch A+B+C');
  expect(fetch).not.toHaveBeenCalled();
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
it('advances BOTT-141 from comparison to scoped draft for both roles locally', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const entries = messages(
    asked,
    'A+C (đề xuất)',
    'Lập kế hoạch cho BOTT-141',
    plan141
  );
  const captain = await suggestNext(conversation(entries, card));
  expect(captain).toContain('tạo card');
  expect(captain).toContain('A+B+C, giữ B chỉ đọc');
  const crew = await suggestNext(
    conversation(entries, card, '', 'crew'),
    'crew'
  );
  expect(crew).toContain('Triển khai A+B+C');
  expect(crew).toContain('giữ B chỉ đọc');
  expect(crew).not.toContain('tạo card');
  expect(fetch).not.toHaveBeenCalled();
});
it('uses the matching owner habit even when a decision is pending', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k),
    setItem: (k: string, v: string) => store.set(k, v),
  });
  const entries = messages(asked, plan141);
  const scope = 'captain:demo';
  for (let i = 0; i < 2; i++)
    recordFollowUp(
      scope,
      conversation(entries, card, scope).stage,
      'review lại đi'
    );
  expect(await suggestNext(conversation(entries, card, scope))).toBe(
    'review lại đi'
  );
  expect(conversation(entries, card, 'crew:demo', 'crew').habit).toBe('');
  expect(
    conversation(messages('Chỉ đọc BOTT-141', plan141), card, scope).stage
  ).toBeUndefined();
  expect(
    conversation(
      messages('<!-- hivekanban:auto-tick -->', plan141),
      card,
      scope
    ).habit
  ).toBe('');
});
it('retains prior owner limits when the next turn reports passing tests', () => {
  const scoped = history(
    'Sửa cache, không push',
    'Đã sửa cache',
    'test lại nhé',
    'Tests passed'
  );
  expect(scoped.progress).toBe('restricted');
  expect(localPrompt(scoped, true)).not.toContain('commit');
});
