import type { NormalizedEntryType, ExecutionProcess } from 'shared/types';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import type { Actor } from '../activity';
import { activityTitle, type StudioPhase, type Place } from './studio';

export const botInfo = {
  hero: {
    name: 'Honey-01',
    role: 'Phân tích và lập kế hoạch',
    place: 'progress',
  },
  design: { name: 'Pixel-02', role: 'Thiết kế và xem trước', place: 'design' },
  qa: { name: 'Check-03', role: 'Kiểm thử và kiểm tra', place: 'test' },
  pack: { name: 'Forge-04', role: 'Lập trình và đóng gói', place: 'coding' },
  captain: { name: 'Captain', role: 'Điều phối và rà soát', place: 'captain' },
} as const satisfies Record<
  string,
  { name: string; role: string; place: Place }
>;
export type BotId = keyof typeof botInfo;
export const botIds = Object.keys(botInfo) as BotId[];
type Tool = Extract<NormalizedEntryType, { type: 'tool_use' }>;
type Job = 'docs' | 'plan' | 'design' | 'preview' | 'test' | 'code' | 'build';
const jobs = {
  docs: ['hero', 'docs', 'reading', 'Đọc tài liệu'],
  plan: ['hero', 'plan', 'gesturing', 'Lập kế hoạch'],
  design: ['design', 'design', 'drawing', 'Thiết kế'],
  preview: ['design', 'design', 'typing', 'Xem trước'],
  test: ['qa', 'qa', 'inspecting', 'Kiểm thử'],
  code: ['pack', 'code', 'typing', 'Viết mã'],
  build: ['pack', 'pack', 'inspecting', 'Đóng gói'],
} as const;
export type Work = Partial<Record<BotId, Job>>;
type Evidence = {
  key: string;
  label: string;
  status: Tool['status']['status'];
  action: Tool['action_type']['action'];
  title: string;
  time: string | null;
  job: Job;
  live: boolean;
};
export type Feed = {
  work: Work;
  history: Partial<Record<BotId, Evidence[]>>;
  expires: number;
};
const designFile = /\.(?:html?|css|scss|svg|fig|sketch)$/i;
function commandJob(raw: string): Job | undefined {
  // Inspect executable names, never arbitrary arguments, output or prompt text.
  let lookup = false;
  for (const part of raw.slice(0, 1024).split(/&&|\|\||[;\n]/)) {
    const cmd = part
      .trim()
      .replace(/^(?:\/?[\w.-]+\/)+/, '')
      .replace(
        /^(?:(?:pnpm|npm|yarn|bun)(?: run| exec)?|npx|python3? -m|uv run)\s+/,
        ''
      );
    if (/^(?:rg|grep|find|cat|ls|head|tail|nl)(?:\s|$)/.test(cmd))
      lookup = true;
    if (
      /^(?:pytest|node --test|tests?|vitest|jest|playwright|cypress|eslint|lint|tsc|check|cargo test|go test|unittest)(?:[:\s]|$)/.test(
        cmd
      )
    )
      return 'test';
    if (
      /^(?:build|bundle|pack|vite build|cargo build|docker build|make)(?:[:\s]|$)/.test(
        cmd
      )
    )
      return 'build';
  }
  return lookup ? 'docs' : undefined;
}
export function toolJob(tool: Tool): Job | undefined {
  const a = tool.action_type;
  switch (a.action) {
    case 'ask_user_question':
    case 'task_create':
      return undefined;
    case 'file_read':
    case 'search':
    case 'web_fetch':
      return 'docs';
    case 'file_edit':
      if (/(?:^|\/)(?:plan|mockup-notes)\.md$/i.test(a.path)) return 'plan';
      return designFile.test(a.path) ? 'design' : 'code';
    case 'plan_presentation':
    case 'todo_management':
      return 'plan';
    case 'command_run': {
      const parsed = commandJob(a.command);
      if (parsed) return parsed;
      if (
        a.category === 'read' ||
        a.category === 'search' ||
        a.category === 'fetch'
      )
        return 'docs';
      if (a.category === 'edit') return 'code';
      return undefined;
    }
    case 'tool':
    case 'other': {
      const name = a.action === 'tool' ? a.tool_name : tool.tool_name;
      if (/(?:^|:|__)preview_(?:qa|gesture|test|assert)$/.test(name))
        return 'test';
      if (
        /(?:^|:|__)preview_(?:open|screenshot|snapshot|navigate|inspect)$/.test(
          name
        )
      )
        return 'preview';
    }
  }
}
function description(tool: Tool) {
  const a = tool.action_type;
  if (a.action === 'file_read' || a.action === 'file_edit') return a.path;
  if (a.action === 'command_run') return a.command;
  return tool.tool_name;
}
export function collectBotFeed(
  entries: PatchTypeWithKey[],
  processes: Record<string, Pick<ExecutionProcess, 'status'>>,
  connected: boolean,
  now: number,
  observed?: ReadonlyMap<string, number>
): Feed {
  const feed: Feed = { work: {}, history: {}, expires: Infinity };
  const active = new Set<BotId>();
  // Bound streaming cost independently of the transcript length.
  for (
    let i = entries.length - 1;
    i >= Math.max(0, entries.length - 256);
    i--
  ) {
    const e = entries[i];
    if (e.type !== 'NORMALIZED_ENTRY') continue;
    const process = processes[e.executionProcessId];
    if (!process) continue;
    const tool = e.content.entry_type;
    if (tool.type !== 'tool_use') continue;
    const job = toolJob(tool);
    if (!job) continue;
    const id = jobs[job][0],
      status = tool.status.status,
      time = e.content.timestamp;
    const available = connected && process.status === 'running';
    const live = available && status === 'created';
    const until =
      (time ? Date.parse(time) : (observed?.get(e.patchKey) ?? 0)) + 5000;
    const recent =
      available && status === 'success' && until > now && until <= now + 5000;
    if (!active.has(id) && (live || (!feed.work[id] && recent))) {
      feed.work[id] = job;
      if (live) active.add(id);
      else feed.expires = Math.min(feed.expires, until);
    }
    const history = (feed.history[id] ??= []);
    if (history.length < 6 || (live && history.every((row) => !row.live))) {
      if (history.length === 6) history.pop();
      history.push({
        key: e.patchKey,
        action: tool.action_type.action,
        title:
          tool.action_type.action === 'file_read' ||
          tool.action_type.action === 'file_edit'
            ? activityTitle(tool.action_type, tool.tool_name) +
              ' · ' +
              tool.action_type.path.split(/[\\/]/).pop()
            : job === 'docs' || tool.action_type.action === 'plan_presentation'
              ? activityTitle(tool.action_type, tool.tool_name)
              : jobs[job][3],
        label: description(tool).slice(0, 200),
        status,
        time,
        job,
        live,
      });
    }
  }
  return feed;
}

// Some executors omit timestamps. Only animate newly appended completions
// or observed status transitions, never the first snapshot or a history prepend.
export function observeBatch(
  entries: PatchTypeWithKey[],
  previous: Map<string, number> | undefined,
  now: number
) {
  const next = new Map<string, number>();
  let overlap = false;
  for (let i = Math.max(0, entries.length - 256); i < entries.length; i++) {
    const e = entries[i];
    const before = previous?.get(e.patchKey);
    const tool = e.type === 'NORMALIZED_ENTRY' ? e.content.entry_type : null;
    const complete =
      tool?.type === 'tool_use' && tool.status.status === 'success';
    const stamp = complete
      ? before === -1 || (before === undefined && overlap)
        ? now
        : (before ?? 0)
      : -1;
    next.set(e.patchKey, stamp);
    if (before !== undefined) overlap = true;
  }
  return next;
}

type Pose = {
  station: string;
  slot: number;
  action: string;
  say?: string;
  holo?: boolean;
  holoTint?: string;
};
export function botPoses(
  actor: Actor,
  chief: Actor | undefined,
  phase: StudioPhase,
  work: Work
) {
  const pose = (
    station: string,
    slot = 0,
    action = 'waiting',
    say?: string
  ): Pose => ({ station, slot, action, say });
  const bots = {
    hero: pose('lounge'),
    design: pose('lounge', 1),
    qa: pose('docs', 1),
    pack: pose('test', 1),
    captain: pose('review', 1),
  };
  const ready =
    actor.signalsReady &&
    !['closed', 'offline', 'unknown'].includes(actor.state);
  const captain =
    chief && !['offline', 'unknown', 'closed'].includes(chief.state);
  if (phase === 'done') {
    for (const [slot, id] of (
      ['hero', 'design', 'qa', 'pack'] as const
    ).entries())
      bots[id] = pose('core', slot, 'celebrating');
    bots.hero.say = 'Hoàn thành';
    return bots;
  }
  if (!ready) return bots;
  if (phase === 'blocked')
    bots.hero = pose('core', 0, 'waiting', 'Gặp trở ngại');
  if (phase === 'owner_wait')
    bots.hero = pose('core', 0, 'waiting', 'Chờ bạn duyệt');
  if (phase === 'assign') bots.hero = pose('core', 0, 'waiting', 'Nhận việc');
  if (phase === 'deliver' && !work.hero && !work.pack) {
    bots.hero = pose('pack', 1, 'carrying', 'Bàn giao');
    bots.pack = pose('pack', 0, 'carrying', 'Chuyển gói');
  }
  if (captain) {
    if (actor.workflow?.status === 'captain_review')
      bots.captain = pose('review', 0, 'reading', 'Rà soát Plan');
    else if (
      phase === 'owner_wait' &&
      actor.workflow?.captain_note_kind === 'endorsed'
    )
      bots.captain = {
        ...pose('core', 3, 'waiting', 'Đã rà soát'),
        holo: true,
        holoTint: '#ffb84d',
      };
    else if (phase === 'review_changes')
      bots.captain = pose('review', 0, 'gesturing', 'Yêu cầu sửa');
    else if (phase === 'assign')
      bots.captain = pose('core', 3, 'gesturing', 'Điều phối');
  }
  for (const job of Object.values(work)) {
    if (!job) continue;
    const [id, station, action, say] = jobs[job];
    bots[id] = pose(station, 0, action, say);
  }
  return bots;
}
