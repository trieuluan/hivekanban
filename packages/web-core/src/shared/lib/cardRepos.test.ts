import { describe, expect, it } from 'vitest';
import { cardRepoProblem, cardSelection, readCardRepos } from './cardRepos';

describe('card repo selection', () => {
  it('falls back to the primary only when never chosen', () => {
    expect(cardSelection(readCardRepos({}), ['web', 'api'])).toEqual([
      { repo_id: 'web', target_branch: '' },
    ]);
    expect(cardSelection(readCardRepos({ repos: [] }), ['web'])).toEqual([]);
  });

  it('blocks a cleared or removed choice', () => {
    expect(cardRepoProblem(null, ['web'])).toBeNull();
    expect(cardRepoProblem([], ['web'])).toBe('empty');
    expect(
      cardRepoProblem([{ repo_id: 'old', target_branch: '' }], ['web'])
    ).toBe('removed');
  });
});
