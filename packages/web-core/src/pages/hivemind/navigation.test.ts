import { describe, it, expect, vi } from 'vitest';
import {
  areaFor,
  areas,
  changesOn,
  projectView,
  type Area,
} from './navigation';
import type { Proposal, Snapshot } from './model';
import { useMind } from './useMind';
const i18n = vi.hoisted(() => ({ resolvedLanguage: 'vi' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n }) }));
const change: Proposal = {
  id: '1',
  project: 'A',
  kind: 'overlay',
  target: 'skill',
  content: 'test',
  base: '',
  state: 'pending',
  time: '',
};
describe('HiveMind workspace', () => {
  it('preserves the active section for all subpages', () => {
    for (const section of Object.keys(areas) as Area[]) {
      expect(areaFor(section)).toBe(section);
      for (const tab of areas[section]) expect(areaFor(tab)).toBe(section);
    }
  });
  it('keeps the inbox, history and editable library distinct', () => {
    const script = { ...change, id: '2', kind: 'cleanup', state: 'reverted' };
    const prompt = { ...change, id: '3', kind: 'prompt', state: 'active' };
    const list = [change, script, prompt];
    expect(changesOn('Inbox', list)).toEqual([change]);
    expect(changesOn('Skills', list)).toEqual([change]);
    expect(changesOn('Commands', list)).toEqual([script]);
    expect(changesOn('Prompts', list)).toEqual([prompt]);
    expect(changesOn('Changes', list)).toEqual([script, prompt]);
  });
  it('isolates project activity, permissions and budget, retaining global skills', () => {
    const data = {
      changes: [change, { ...change, id: '2', project: 'B' }],
      history: [{ id: '2' }, { id: '1' }],
      notes: [{ project: 'B' }],
      runs: [{ project: 'B' }],
      projects: [{ id: 'A', enabled: true }],
      automation: {
        results: [
          { id: '1', last: 'running', reason: null },
          { id: '2', last: 'tie', reason: null },
        ],
        settings: [{ project: 'B', used: 4 }],
      },
      skills: [{ boards: [] }, { boards: ['B'] }, { boards: ['A'] }],
    } as unknown as Snapshot;
    const a = projectView(data, 'A');
    expect([...a.evaluating]).toEqual(['1']);
    expect(a.pending).toEqual([change]);
    expect(a.activities.map((h) => h.id)).toEqual(['1']);
    expect(a.skills).toHaveLength(2);
    expect(a.notes).toEqual([]);
    expect(a.runs).toEqual([]);
    expect(a.auto).toBeUndefined();
    expect(projectView(data, 'B').auto?.used).toBe(4);
    expect(projectView(data, '').changes).toHaveLength(2);
  });
  it('follows the resolved app language and keeps unknown data unchanged', () => {
    const viText = useMind();
    for (const [section, tabs] of Object.entries(areas))
      for (const key of [section, ...tabs]) expect(viText(key)).not.toBe(key);
    expect(viText.status('Arm B · request 17')).toContain('B · yêu cầu 17');
    expect(viText.status('Turn 8')).toBe('Lượt 8');
    expect(viText.status('pending')).toBe('Chờ duyệt');
    expect(viText.status('YTCL-57')).toBe('YTCL-57');
    i18n.resolvedLanguage = 'en';
    expect(useMind()('Tests')).toBe('Tests');
    expect(useMind().status('pending')).toBe('Pending');
  });
});
