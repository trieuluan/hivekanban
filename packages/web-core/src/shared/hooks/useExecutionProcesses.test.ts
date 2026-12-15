import { describe, expect, it } from 'vitest';
import type { ExecutionProcess } from 'shared/types';
import { isRunningAttempt } from './useExecutionProcesses';

describe('shared attempt status', () => {
  it.each(['codingagent', 'setupscript', 'archivescript', 'cleanupscript'])(
    'tracks visible %s until terminal or dropped',
    (run_reason) => {
      const p = {
        run_reason,
        dropped: false,
        status: 'running',
      } as ExecutionProcess;
      expect(isRunningAttempt(p)).toBe(true);
      expect(isRunningAttempt({ ...p, dropped: true })).toBe(false);
      expect(isRunningAttempt({ ...p, run_reason: 'devserver' })).toBe(false);
      for (const status of ['completed', 'killed', 'failed']) {
        expect(isRunningAttempt({ ...p, status } as ExecutionProcess)).toBe(
          false
        );
      }
    }
  );
});
