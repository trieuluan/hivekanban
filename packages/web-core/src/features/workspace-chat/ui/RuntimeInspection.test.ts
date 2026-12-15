import { expect, it } from 'vitest';
import { inspectionLabel, inspectionRequest } from './RuntimeInspection';
import type { Finding } from '@/shared/lib/captainDecision';

const f: Finding = {
  code: 'local',
  grant_once: true,
  can_inspect: true,
  version: 11,
  kind: 'EXTERNAL_LIMIT',
  baseline: '',
  evidence: '',
  decision: 'resume: local',
  attempts: 0,
  limit: 0,
  waiting: false,
  paused: false,
};
it('only sends a decision on the proposed version', () => {
  expect(inspectionRequest(f, 'once')).toBeNull();
  const proposed: Finding = {
    ...f,
    inspection_plan: { type: 'container', container: 'a'.repeat(64) },
  };
  expect(inspectionRequest(proposed, 'once')).toEqual({
    code: f.code,
    version: 11,
    action: 'inspect',
    remember: 'once',
  });
  expect(inspectionLabel(proposed, true)).toContain('Chờ duyệt');
  for (const patch of [
    { paused: true },
    { can_inspect: false },
    { grant_once: false },
    { phase: 'running' as const },
  ])
    expect(inspectionRequest({ ...proposed, ...patch }, 'once')).toBeNull();
});
it('shows a missed transition after bounded notices and separates inspection from execution', () => {
  expect(inspectionLabel({ ...f, action_missing: true }, true)).toContain(
    'Chưa có kết quả'
  );
  expect(
    inspectionLabel(
      { ...f, inspection: { id: '1', started: 1, state: 'observed' } },
      true
    )
  ).toContain('Chờ xác minh');
});

it('distinguishes discovery from a successful probe or an approval', () => {
  const row = {
    ...f,
    runtime_profile: { state: 'identified', observed_at: 1, service: 'runner' },
  };
  expect(inspectionLabel(row, true)).toContain('Chờ xác minh');
  expect(inspectionRequest(row, 'once')).toBeNull();
  expect(
    inspectionLabel(
      {
        ...row,
        runtime_profile: { state: 'docker_unavailable', observed_at: 2 },
      },
      false
    )
  ).toContain('Docker unavailable');
});

it('distinguishes old receipts from a new approval', () => {
  const row: Finding = {
    ...f,
    inspection: { id: '1', started: 1, state: 'observed' },
    inspection_reason: 'EVIDENCE_EXPIRED',
    can_propose_inspection: true,
  };
  expect(inspectionLabel(row, false)).toBe('Observation expired');
  expect(
    inspectionLabel({ ...row, inspection_reason: 'TARGET_CHANGED' }, false)
  ).toBe('Runtime changed');
  expect(inspectionRequest(row, 'once')).toBeNull();
});

it('keeps a scoped schema request actionable even after a missed notice', () => {
  const row: Finding = {
    ...f,
    action_missing: true,
    inspection_plan: { type: 'catalog', tables: ['example'] },
  };
  expect(inspectionLabel(row, true)).toContain('Chờ duyệt');
  expect(inspectionRequest(row, 'issue')).toEqual({
    code: f.code,
    version: 11,
    action: 'inspect',
    remember: 'issue',
  });
  expect(inspectionRequest({ ...row, paused: true }, 'issue')).toBeNull();
});
