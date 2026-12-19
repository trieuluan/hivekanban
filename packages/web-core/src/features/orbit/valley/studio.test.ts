import { describe, it, expect, vi } from 'vitest';
import type { Actor } from '../activity';
import {
  planSteps,
  activityTitle,
  activityResult,
  radioStatus,
  ownerReview,
  studioPhase,
  type StudioPhase,
} from './studio';
import { createLoft } from './foundry';

const a: Actor = {
  id: 'crew-1',
  name: 'BOTT-172',
  roomId: 'engineering',
  state: 'running',
  signalsReady: true,
};
const chief = { ...a, id: 'chief', captain: true };
const visit = (facility: 'library' | 'archive' | 'qa', workspace = a.id) => ({
  facility,
  workspace,
  id: facility,
});
const stages: [Partial<Actor>, StudioPhase][] = [
  [{ state: 'idle', queued: true }, 'assign'],
  [{ state: 'idle' }, 'idle'],
  [{ visits: [visit('library')] }, 'docs'],
  [{ state: 'planning' }, 'plan'],
  [{ state: 'planning', design: true }, 'design'],
  [
    {
      state: 'planning',
      workflow: {
        enabled: true,
        status: 'planning',
        captain_note_kind: 'revision_requested',
      },
    },
    'review_changes',
  ],
  [{ roomId: 'wing-qa' }, 'qa'],
  [
    { state: 'review', workflow: { enabled: true, status: 'captain_review' } },
    'endorse',
  ],
  [{ state: 'waiting', visits: [visit('archive')] }, 'owner_wait'],
  [{}, 'coding'],
  [{ visits: [visit('qa')] }, 'test'],
  [{ visits: [visit('archive')] }, 'deliver'],
  [{ state: 'closed', finished: true }, 'done'],
  [{ state: 'closed' }, 'offline'],
  [{ state: 'failed' }, 'blocked'],
  [{ state: 'sleep' }, 'sleep'],
  [{ state: 'unknown' }, 'unknown'],
];
describe('Foundry Loft', () => {
  it.each(stages)('maps %o to %s', (patch, id) =>
    expect(studioPhase({ ...a, ...patch })).toBe(id)
  );
  it('ignores old visits and visits from other workspaces', () => {
    expect(
      studioPhase({ ...a, signalsReady: false, visits: [visit('qa')] })
    ).toBe('coding');
    expect(
      studioPhase({
        ...a,
        visits: [visit('library'), visit('archive', 'another')],
      })
    ).toBe('docs');
  });
  it('keeps one canvas and camera through live updates without auto-approval', () => {
    const gradient = { addColorStop() {} };
    const ctx = new Proxy(
      {
        measureText: () => ({ width: 72 }),
        createLinearGradient: () => gradient,
        createRadialGradient: () => gradient,
      },
      { get: (t, k) => Reflect.get(t, k) ?? (() => {}) }
    );
    const canvas = {
      getContext: vi.fn(() => ctx),
      addEventListener: vi.fn(),
      classList: { remove() {} },
      style: {},
    };
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('innerHeight', 900);
    vi.stubGlobal('window', globalThis);
    try {
      const scene = createLoft(
        canvas,
        () => 1440,
        () => {}
      );
      scene.action('bot-hero');
      for (const [patch, phase] of stages) {
        const actor = { ...a, ...patch };
        scene.project(actor, chief);
        for (let n = 0; n < 6; n++) scene.draw(0.05, 1, false, false);
        scene.project({ ...actor }, chief);
        expect(scene.view).toMatchObject({
          phase,
          following: true,
          selected: 'hero',
        });
        if (phase === 'owner_wait') {
          for (let n = 0; n < 65; n++) scene.draw(0.06, 4, false, false);
          expect(scene.view.phase).toBe('owner_wait');
        }
      }
      scene.project(a, chief);
      const work = { hero: 'docs', design: 'design', qa: 'test', pack: 'code' };
      expect(scene.setWork(a, chief, work)).toBe(true);
      expect(scene.setWork(a, chief, { ...work })).toBe(false);
      for (let i = 0; i < 90; i++) scene.draw(0.05, 1, false, false);
      expect(scene.view.activity).toMatchObject({
        design: 'Thiết kế',
        qa: 'Kiểm thử',
        pack: 'Viết mã',
      });
      scene.setWork(a, chief, { ...work, qa: undefined });
      expect(scene.view).toMatchObject({
        following: true,
        selected: 'hero',
        activity: { qa: 'Nghỉ', pack: 'Viết mã' },
      });
      expect(scene.setWork({ ...a, id: 'other' }, chief, {})).toBe(false);
      scene.action('close');
      scene.draw(0.05, 1, false, false);
      expect(scene.view.close).toBe(true);
      scene.destroy();
      expect(canvas.getContext).toHaveBeenCalledTimes(1);
      expect(
        canvas.addEventListener.mock.calls.every(
          (call) => call[2].signal.aborted
        )
      ).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Radio · workspace plan gate', () => {
  const a: Actor = {
    id: 'ws',
    name: 'Crew',
    roomId: 'ux',
    state: 'waiting',
    signalsReady: true,
    task: {
      id: 'card',
      title: 'UX',
      branch: 'dev',
      workspace: 'ws',
      pending: true,
    },
    workflow: {
      workspace: 'ws',
      status: 'captain_review',
      revision: 'r1',
      enabled: true,
    },
  };
  it('keeps a simultaneous tool request distinct from owner approval', () => {
    expect(studioPhase(a)).toBe('endorse');
    expect(radioStatus(a)).toBe('Captain đang rà soát');
    expect(ownerReview(a)).toBe(false);
    expect(radioStatus({ ...a, workflow: undefined })).toBe(
      'Có yêu cầu trong chat'
    );
  });
  it.each(['watchdog_fallback', 'max_rounds_reached'] as const)(
    'keeps %s read only across Radio',
    (captain_note_kind) => {
      const workflow = {
        ...a.workflow!,
        status: 'awaiting_approval' as const,
        captain_note_kind,
      };
      expect(studioPhase({ ...a, workflow })).toBe('endorse');
      expect(planSteps(workflow)).toContain('Chỉ đọc');
      expect(radioStatus({ ...a, workflow })).not.toContain('bạn duyệt');
    }
  );
  it('requires the current workspace, fresh signals and a revision', () => {
    const workflow = { ...a.workflow!, status: 'awaiting_approval' as const };
    expect(ownerReview({ ...a, workflow })).toBe(true);
    for (const patch of [
      { workspace: 'other' },
      { enabled: false },
      { revision: '' },
      { captain_note_kind: 'watchdog_fallback' as const },
      { captain_note_kind: 'max_rounds_reached' as const },
    ])
      expect(ownerReview({ ...a, workflow: { ...workflow, ...patch } })).toBe(
        false
      );
    expect(ownerReview({ ...a, workflow, signalsReady: false })).toBe(false);
    expect(ownerReview({ ...a, workflow, state: 'closed' })).toBe(false);
    expect(
      ownerReview({ ...a, workflow: { ...workflow, status: 'approved' } })
    ).toBe(false);
  });
});

describe('Radio activity', () => {
  it('keeps raw commands out of the collapsed activity title', () => {
    expect(
      activityTitle(
        {
          action: 'command_run',
          command: 'sample --private',
          category: 'search',
          result: null,
        },
        'shell'
      )
    ).toBe('Tìm kiếm');
  });
  it('separates presenting a plan from approving one', () => {
    expect(
      activityTitle({ action: 'plan_presentation', plan: 'draft' }, 'Plan')
    ).toBe('Trình kế hoạch');
    expect(activityResult('pending_approval')).toBe('Chờ duyệt');
    expect(activityResult('pending_approval', 'plan_presentation')).toBe(
      'Chờ phản hồi'
    );
    expect(activityResult('denied')).toBe('Bị từ chối');
  });
});
