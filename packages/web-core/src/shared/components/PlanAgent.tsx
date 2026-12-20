import { useState } from 'react';
import { BaseCodingAgent, PermissionPolicy } from 'shared/types';
import type { PlanReviewResponse } from '@/shared/lib/api';

const labels: Partial<Record<BaseCodingAgent, string>> = {
  [BaseCodingAgent.ANTIGRAVITY]: 'Antigravity',
  [BaseCodingAgent.CODEX]: 'Codex',
  [BaseCodingAgent.CLAUDE_CODE]: 'Claude Code',
};

export function usePlanAgent(review?: PlanReviewResponse) {
  const [selection, setSelection] = useState<{
    key: string;
    agent: BaseCodingAgent;
  }>();
  const key = review?.snapshot.execution + '@' + review?.snapshot.revision;
  const planner = review?.planner;
  const agent = selection?.key === key ? selection.agent : planner;
  const [choice, setChoice] = useState<{
    key: string;
    policy?: PermissionPolicy;
  }>();
  const policyKey = key + '@' + agent;
  const policy = choice?.key === policyKey ? choice.policy : undefined;
  const label = agent && (labels[agent] ?? agent);
  const unsupported =
    agent === BaseCodingAgent.ANTIGRAVITY &&
    policy === PermissionPolicy.SUPERVISED;
  return {
    agent,
    label,
    unsupported,
    policy,
    policySelector: (vi: boolean, disabled = false) => (
      <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5">
        {(
          [
            [undefined, vi ? 'Theo profile' : 'Profile'],
            [PermissionPolicy.AUTO, 'Auto'],
            [PermissionPolicy.SUPERVISED, vi ? 'Hỏi quyền' : 'Supervised'],
          ] as const
        ).map(([value, title]) => (
          <button
            key={value ?? 'profile'}
            type="button"
            disabled={disabled}
            aria-pressed={policy === value}
            onClick={() => setChoice({ key: policyKey, policy: value })}
            className="rounded-md px-2 py-1 text-xs font-semibold text-low hover:text-high aria-pressed:bg-tertiary aria-pressed:text-high"
          >
            {title}
          </button>
        ))}
      </div>
    ),
    selector: (vi: boolean) =>
      planner && (
        <div>
          <label className="flex items-center justify-between gap-2 text-xs">
            {vi ? 'Agent triển khai' : 'Implementation agent'}
            <select
              className="rounded border border-border bg-secondary px-2 py-1 text-normal"
              value={agent ?? planner}
              onChange={(e) =>
                setSelection({ key, agent: e.target.value as BaseCodingAgent })
              }
            >
              {[
                ...new Set([
                  planner,
                  ...(Object.keys(labels) as BaseCodingAgent[]),
                ]),
              ].map((a) => (
                <option value={a} key={a}>
                  {labels[a] ?? a}
                  {' · DEFAULT'}
                  {a === planner ? (vi ? ' · đã lập plan' : ' · planner') : ''}
                </option>
              ))}
            </select>
          </label>
          {unsupported && (
            <p role="alert" className="text-error">
              {vi
                ? 'AGY không hỗ trợ hỏi quyền. Chọn agent khác hoặc Auto.'
                : 'AGY cannot request permissions. Select another agent or Auto.'}
            </p>
          )}
        </div>
      ),
  };
}
