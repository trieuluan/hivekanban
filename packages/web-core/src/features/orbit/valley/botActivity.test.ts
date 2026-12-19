import { describe, expect, it } from 'vitest';
import {
  ExecutionProcessStatus,
  type ActionType,
  type ToolStatus,
} from 'shared/types';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import { botPoses, collectBotFeed, observeBatch, botInfo } from './botActivity';
import type { Actor } from '../activity';
const actor: Actor = {
  id: 'ws',
  name: 'Crew',
  signalsReady: true,
  state: 'running',
  roomId: 'coding',
};
const live = { p: { status: ExecutionProcessStatus.running } };
const now = Date.now();
const entry = (
  key: string,
  action: ActionType,
  status: ToolStatus = { status: 'created' }
): PatchTypeWithKey => ({
  type: 'NORMALIZED_ENTRY',
  patchKey: key,
  executionProcessId: 'p',
  content: {
    timestamp: null,
    content: '',
    entry_type: {
      type: 'tool_use',
      action_type: action,
      tool_name: key,
      status,
    },
  },
});
const read: ActionType = { action: 'file_read', path: 'readme' };
const cmd = (command: string): ActionType => ({
  action: 'command_run',
  category: 'other',
  command,
  result: null,
});
const batch = [
  entry('read', read),
  entry('drawing', { action: 'file_edit', path: 'mockup.html', changes: [] }),
  entry('test', cmd('pnpm run test')),
  entry('compile', cmd('cargo build')),
];
describe('Foundry robot activity', () => {
  it('dispatches concurrent actions to separate desks', () => {
    const { work } = collectBotFeed(batch, live, true, now);
    expect(work).toEqual({
      hero: 'docs',
      design: 'design',
      qa: 'test',
      pack: 'build',
    });
    const poses = botPoses(actor, undefined, 'coding', work);
    expect(Object.values(poses).map((b) => b.station)).toEqual([
      'docs',
      'design',
      'qa',
      'pack',
      'review',
    ]);
    expect(
      botPoses(actor, undefined, 'coding', { pack: 'code' }).qa.action
    ).toBe('waiting');
  });
  it('does not invent active work on disconnect, replay, or another process', () => {
    expect(collectBotFeed(batch, live, false, now).work).toEqual({});
    expect(collectBotFeed(batch, {}, true, now).history).toEqual({});
    expect(
      collectBotFeed(
        batch,
        { p: { status: ExecutionProcessStatus.completed } },
        true,
        now
      ).work
    ).toEqual({});
    expect(
      botPoses({ ...actor, signalsReady: false }, undefined, 'coding', {
        pack: 'code',
      }).pack.action
    ).toBe('waiting');
  });
  it('keeps failed preview evidence separate from QA and ignores prose', () => {
    const preview = entry(
      'preview',
      {
        action: 'tool',
        tool_name: 'mcp:hivekanban-preview:preview_open',
        arguments: null,
        result: null,
      },
      { status: 'failed' }
    );
    const f = collectBotFeed(
      [preview, entry('echo', cmd('echo pytest'))],
      live,
      true,
      now
    );
    expect(f.work).toEqual({});
    expect(f.history.design?.[0].status).toBe('failed');
    expect(f.history.qa).toBeUndefined();
  });
  it('does not replay untimed history and retires quick activity', () => {
    const done = entry('read', read, { status: 'success' });
    const first = observeBatch([done], undefined, now);
    expect(collectBotFeed([done], live, true, now, first).work).toEqual({});
    const pending = observeBatch(batch, undefined, now);
    const current = observeBatch([done], pending, now);
    expect(collectBotFeed([done], live, true, now, current).work.hero).toBe(
      'docs'
    );
    expect(
      collectBotFeed([done], live, true, now + 5000, current).work
    ).toEqual({});
  });
  it('uses real workflow review and maps every bot to a detail view', () => {
    expect(
      botPoses(
        { ...actor, workflow: { enabled: true, status: 'captain_review' } },
        actor,
        'endorse',
        {}
      ).captain.action
    ).toBe('reading');
    expect(botPoses(actor, undefined, 'blocked', {}).hero.say).toBe(
      'Gặp trở ngại'
    );
    expect(Object.values(botInfo).map((b) => b.place)).toEqual([
      'progress',
      'design',
      'test',
      'coding',
      'captain',
    ]);
  });
  it('bounds evidence and avoids treating a search redirect as a code edit', () => {
    const entries = Array.from({ length: 1000 }, (_, i) =>
      entry(String(i), {
        action: 'command_run',
        category: 'edit',
        command: 'printf files; rg --files 2>/dev/null',
        result: null,
      })
    );
    const f = collectBotFeed(entries, live, true, now);
    expect(f.history.hero).toHaveLength(6);
    expect(f.work.pack).toBeUndefined();
  });
});

it('keeps robot activity titles compact and plan presentation distinct from file edits', () => {
  const rows = collectBotFeed(
    [
      entry('read', { action: 'file_read', path: 'docs/intro.md' }),
      entry(
        'plan',
        { action: 'plan_presentation', plan: 'example' },
        { status: 'pending_approval', approval_id: 'a' }
      ),
    ],
    live,
    true,
    now
  ).history.hero;
  expect(rows?.map((r) => r.title)).toEqual([
    'Trình kế hoạch',
    'Đọc tệp · intro.md',
  ]);
  expect(rows?.[0].action).toBe('plan_presentation');
});

it('separates reading test sources from running Node tests', () => {
  const { work } = collectBotFeed(
    [entry('read', cmd('nl -ba frontend/tests/mobile.test.mjs | head -85'))],
    live,
    true,
    now
  );
  expect(work.hero).toBe('docs');
  expect(work.qa).toBeUndefined();
  expect(
    collectBotFeed(
      [entry('test', cmd('node --test frontend/tests/mobile.test.mjs'))],
      live,
      true,
      now
    ).work.qa
  ).toBe('test');
});
