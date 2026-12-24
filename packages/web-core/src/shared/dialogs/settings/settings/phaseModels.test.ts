import { expect, it } from 'vitest';
import { setPhaseModel } from './phaseModels';

it('retains independent choices across CLI and routing switches', () => {
  const native = setPhaseModel(
    undefined,
    'review',
    'CODEX',
    'native',
    'provider/a'
  );
  const router = setPhaseModel(native, 'review', 'CODEX', 'router', 'quality');
  const other = setPhaseModel(router, 'review', 'CLAUDE_CODE', 'native', 'b');
  expect(native.review.CODEX).toEqual({ native: 'provider/a' });
  expect(other.review.CODEX).toEqual({
    native: 'provider/a',
    router: 'quality',
  });
  expect(other.review.CLAUDE_CODE).toEqual({ native: 'b' });
  expect(other.implementation).toBeUndefined();
  expect(setPhaseModel(router, 'review', 'CODEX', 'router', '')).toEqual(
    native
  );
  expect(setPhaseModel(native, 'review', 'CODEX', 'native', '')).toEqual({});
});
