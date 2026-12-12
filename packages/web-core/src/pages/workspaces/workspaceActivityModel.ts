import type { ExecutionProcess } from 'shared/types';
import type { QaLive } from '@vibe/ui/lib/platform';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import type { WorkbenchOpenAction } from '@/shared/stores/useWorkbenchInspectorStore';
import { extractBackgroundTaskGroups } from '@/shared/lib/backgroundTasks';
import { extractLiveBackgroundWaitMessage } from '@/features/workspace-chat/model/deriveConversationTimeline';
import { parseBackgroundWait } from '@vibe/ui/lib/backgroundWait';
import { formatProcessDisplayInfo } from '@/shared/lib/processDisplayLabel';

import type { BrowserTabItem } from '@/shared/stores/useBrowserTabsStore';
export type Activity = {
  id: string;
  title: string;
  detail: string;
  started: number;
  state: 'running' | 'paused' | 'attention' | 'done' | 'failed' | 'stopped';
  expires?: number;
  progress?: { done: number; total: number };
  target:
    | { type: 'qa'; id: string }
    | { type: 'preview'; id: string }
    | { type: 'logs' | 'server'; id: string }
    | Extract<WorkbenchOpenAction, { type: 'subagent' | 'bg_task' }>;
};

export function previewActivity(tab: BrowserTabItem): Activity {
  let host = '';
  try {
    host = new URL(tab.url).host;
  } catch {
    /* tab is mounting */
  }
  const message = tab.awaitingSignIn
    ? 'Cần đăng nhập'
    : tab.userTookOver
      ? 'Bạn đang điều khiển'
      : '';
  return {
    id: 'preview:' + tab.id,
    title: 'Preview',
    detail: [message, host].filter(Boolean).join(' · ') || 'Đang mở trang',
    started: tab.previewStarted ?? 0,
    state: tab.awaitingSignIn || tab.userTookOver ? 'attention' : 'running',
    target: { type: 'preview', id: tab.id },
  };
}

export function qaActivity(q: QaLive): Activity {
  const total = q.plan.length;
  const done = Math.min(total, q.timeline.length);
  return {
    id: 'qa:' + q.id,
    title: 'QA Browser',
    detail: q.name,
    started: q.started,
    state: q.result
      ? q.result === 'PASS'
        ? 'done'
        : 'failed'
      : q.phase === 'owner'
        ? 'attention'
        : q.phase === 'paused' || q.phase === 'pending'
          ? 'paused'
          : 'running',
    target: { type: 'qa', id: q.id },
    progress: total ? { done, total } : undefined,
    ...(q.result
      ? { detail: q.result + ' · ' + q.name }
      : q.phase === 'owner'
        ? { detail: 'Bạn điều khiển · ' + q.name }
        : {}),
  };
}

function commandTitle(command: string) {
  if (
    /(?:^|\s)(test|vitest|jest|pytest|playwright|nextest)(?=[:\s]|$)/i.test(
      command
    )
  )
    return 'Test';
  if (/(?:^|\s)(build|compile|tsc|check|lint)(?=[:\s]|$)/i.test(command))
    return 'Build';
  return null;
}

export function processActivities(
  processes: ExecutionProcess[],
  entries: PatchTypeWithKey[],
  sessionId: string | undefined
): Activity[] {
  const items: Activity[] = [];
  for (const p of processes) {
    if (!sessionId || p.session_id !== sessionId || p.dropped) continue;
    const started = Date.parse(p.started_at);
    const state =
      p.status === 'running'
        ? 'running'
        : p.status === 'killed'
          ? 'stopped'
          : p.status === 'failed' ||
              (p.exit_code != null && Number(p.exit_code) !== 0)
            ? 'failed'
            : 'done';
    const logs = { type: 'logs' as const, id: p.id };
    if (p.run_reason !== 'codingagent') {
      const server = p.run_reason === 'devserver';
      const info = formatProcessDisplayInfo(p);
      items.push({
        id: p.id,
        started,
        state,
        title: server ? 'Dev server' : (commandTitle(info.title) ?? 'Script'),
        detail: server ? 'Xem log máy chủ' : 'Xem log thực thi',
        target:
          server && state === 'running' ? { type: 'server', id: p.id } : logs,
      });
      continue;
    }
    // Only inspect the current run. A stale "running" task in a past
    // transcript must never keep a workspace active.
    if (state !== 'running') continue;
    const turn = entries.filter((e) => e.executionProcessId === p.id);
    const background = extractBackgroundTaskGroups(turn);
    let hasBackground = false;
    for (const group of background.values()) {
      if (!group.shortId) continue;
      const running = group.latestState === 'running';
      if (running) hasBackground = true;
      items.push({
        id: p.id + ':bg:' + group.taskKey,
        started,
        title: group.targetKind === 'subagent' ? 'Subagent' : 'Tác vụ nền',
        detail: group.sourceTool + ' · #' + group.shortId,
        state: group.latestState === 'killed' ? 'stopped' : group.latestState,
        target: { type: 'bg_task', payload: group, sessionId },
      });
    }
    for (const e of turn) {
      if (
        e.type !== 'NORMALIZED_ENTRY' ||
        e.content.entry_type.type !== 'tool_use'
      )
        continue;
      const { action_type: a, status } = e.content.entry_type;
      if (a.action !== 'task_create' && a.action !== 'command_run') continue;
      const itemState =
        status.status === 'created'
          ? 'running'
          : status.status === 'pending_approval'
            ? 'attention'
            : status.status === 'success'
              ? 'done'
              : 'failed';
      const base = {
        id: p.id + ':' + e.patchKey,
        started: e.content.timestamp
          ? Date.parse(e.content.timestamp)
          : started,
      };
      if (a.action === 'task_create') {
        items.push({
          ...base,
          state: itemState,
          title: a.subagent_type || 'Subagent',
          detail: a.description,
          target: {
            type: 'subagent',
            payload: {
              expansionKey: e.patchKey,
              description: a.description,
              subagentType: a.subagent_type,
              steps: a.steps,
              sessionId,
              status:
                itemState === 'done'
                  ? 'success'
                  : status.status === 'timed_out'
                    ? 'timed_out'
                    : itemState === 'failed'
                      ? 'failed'
                      : 'running',
              resultContent:
                typeof a.result?.value === 'string'
                  ? a.result.value
                  : (JSON.stringify(a.result?.value) ?? null),
            },
          },
        });
      } else {
        const title = commandTitle(a.command);
        if (title)
          items.push({
            ...base,
            state: itemState,
            title,
            detail: 'Xem log thực thi',
            target: logs,
          });
      }
    }
    const wait = parseBackgroundWait(extractLiveBackgroundWaitMessage(turn));
    if (wait && !hasBackground)
      items.push({
        id: p.id + ':wait',
        started,
        state: 'running',
        title: 'Tác vụ nền',
        detail: 'Đang chờ ' + wait.count + ' tác vụ' + wait.suffix,
        target: logs,
      });
  }
  return items;
}

// Only retain terminal events we saw running, never replay old failures.
export function reconcileActivity(
  previous: Activity[],
  snapshot: Activity[],
  now: number
) {
  const prior = new Map(previous.map((row) => [row.id, row]));
  const next: Activity[] = [];
  for (const item of snapshot) {
    const old = prior.get(item.id);
    prior.delete(item.id);
    if (
      item.state === 'done' ||
      item.state === 'failed' ||
      item.state === 'stopped'
    ) {
      if (!old) continue;
      if (item.state === 'failed') next.push(item);
      else {
        const expires = old.expires ?? now + 4000;
        if (now < expires) next.push({ ...item, expires });
      }
    } else next.push(item);
  }
  for (const row of prior.values()) {
    if (row.target.type === 'qa') continue;
    if (row.state === 'failed' || (row.expires && row.expires > now))
      next.push(row);
  }
  return next;
}
