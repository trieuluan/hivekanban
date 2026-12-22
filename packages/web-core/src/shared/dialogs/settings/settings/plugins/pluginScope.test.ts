import { describe, it, expect } from 'vitest';
import { boardOptions, scopePatch, startDraft } from './pluginScope';

const crew = { enabled: true, roles: ['crew'], boards: [] };
const limited = { ...crew, roles: ['crew', 'captain'], boards: ['a', 'b'] };
describe('skill and MCP scope drafts', () => {
  it('opens legacy unrestricted scopes without changes', () => {
    const draft = startDraft(crew);
    expect(draft.custom).toBe(false);
    expect(scopePatch(crew, draft)).toEqual({});
  });
  it('blocks an empty selection even if the draft disables the resource', () => {
    expect(
      scopePatch(limited, {
        ...startDraft(limited),
        boards: [],
        enabled: false,
      })
    ).toBeNull();
    expect(scopePatch(crew, { ...startDraft(crew), custom: true })).toBeNull();
  });
  it('only clears restrictions when all boards is explicit', () => {
    const draft = { ...startDraft(limited), custom: false };
    expect(scopePatch(limited, draft)).toEqual({ boards: [] });
    expect(scopePatch(limited, { ...draft, custom: true })).toEqual({});
  });
  it('saves only changed properties and ignores ordering', () => {
    expect(
      scopePatch(limited, {
        ...startDraft(limited),
        enabled: false,
        boards: ['b', 'a'],
        roles: ['captain', 'crew'],
      })
    ).toEqual({ enabled: false });
    expect(
      scopePatch(crew, { ...startDraft(limited), enabled: false })
    ).toEqual({ ...limited, enabled: false });
  });
  it('keeps missing board IDs visible without duplicating current boards', () => {
    const project = { id: 'b', name: 'Project' };
    expect(boardOptions([project], limited.boards)).toEqual([
      project,
      { id: 'a', name: 'a' },
    ]);
  });
});
