import { useRemediationActivity } from '@/features/workspace-chat/ui/useRemediationActivity';
import {
  ownerPaused,
  RemediationActivity,
} from '@/features/workspace-chat/ui/RemediationActivity';
import { useQuery } from '@tanstack/react-query';
import {
  contextStatus,
  historyEvent,
  type RemediationStatus,
} from '@/features/workspace-chat/ui/contextActions';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRightIcon,
  CaretDownIcon,
  CaretRightIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';
import { useEntries } from '@/features/workspace-chat/model/contexts/EntriesContext';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import { useLogsPanelActions } from '@/shared/hooks/useLogsPanel';
import { useWorkspacePanelState } from '@/shared/stores/useUiPreferencesStore';
import { openInWorkbench } from '@/shared/stores/useWorkbenchInspectorStore';
import {
  keepsPreviewAlive,
  useBrowserTabsStore,
} from '@/shared/stores/useBrowserTabsStore';
import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { useLogStream } from '@/shared/hooks/useLogStream';
import { usePreviewUrl } from '@/shared/hooks/usePreviewUrl';
import { useQaStore } from './QaWorkbench';
import {
  type Activity,
  processActivities,
  previewActivity,
  qaActivity,
  reconcileActivity,
} from './workspaceActivityModel';

type Props = {
  workspaceId: string;
  slot: HTMLDivElement | null;
  close: () => void;
};
const ActivitySink = createContext<
  ((entries: PatchTypeWithKey[]) => void) | null
>(null);

// Reuse the chat stream even when the Changes popover isn't mounted.
export function ActivityEntriesBridge() {
  const { entries } = useEntries();
  const sink = useContext(ActivitySink);
  useEffect(() => {
    sink?.(entries);
  }, [entries, sink]);
  useEffect(() => () => sink?.([]), [sink]);
  return null;
}

export function remediationWaitingKey(
  remediation?: RemediationStatus | null
): string {
  return (
    remediation?.items
      .filter((f) => !f.phase && !ownerPaused(f) && f.waiting)
      .map((f) => `${f.code}:${f.version}`)
      .join('|') ?? ''
  );
}

export function shouldAutoExpandActivity(
  prevSeenKey: string,
  nextWaitingKey: string
): { expand: boolean; nextSeen: string } {
  if (!nextWaitingKey) {
    return { expand: false, nextSeen: '' };
  }
  if (nextWaitingKey !== prevSeenKey) {
    return { expand: true, nextSeen: nextWaitingKey };
  }
  return { expand: false, nextSeen: prevSeenKey };
}

export function collapsedActivitySummary(
  remediation: RemediationStatus | null | undefined,
  rows: Activity[]
): { label: string; dotClass: string; textClass: string } | null {
  if (
    remediationWaitingKey(remediation) ||
    rows.some((r) => r.state === 'attention')
  ) {
    return {
      label: 'Chờ duyệt',
      dotClass: 'bg-brand',
      textClass: 'text-brand',
    };
  }
  if (rows.some((r) => r.state === 'failed')) {
    return { label: 'Lỗi', dotClass: 'bg-error', textClass: 'text-error' };
  }
  if (
    remediation?.items.some((f) =>
      Boolean(f.phase || f.captain_pending || f.grant_once)
    ) ||
    rows.some((r) => r.state === 'running')
  ) {
    return {
      label: 'Đang xử lý',
      dotClass: 'bg-success',
      textClass: 'text-success',
    };
  }
  if (
    remediation?.items.some((f) => ownerPaused(f)) ||
    rows.some((r) => r.state === 'paused')
  ) {
    return {
      label: 'Tạm dừng',
      dotClass: 'bg-warning',
      textClass: 'text-warning',
    };
  }
  return null;
}

export function WorkspaceActivityProvider({
  children,
  ...props
}: Props & { children: ReactNode }) {
  const [entries, setEntries] = useState<PatchTypeWithKey[]>([]);
  const { selectedSessionId } = useWorkspaceContext();
  return (
    <ActivitySink.Provider value={setEntries}>
      {children}
      <Tracker
        key={props.workspaceId + ':' + selectedSessionId}
        {...props}
        entries={entries}
        sessionId={selectedSessionId}
      />
    </ActivitySink.Provider>
  );
}

function Tracker({
  workspaceId,
  slot,
  close,
  entries,
  sessionId,
}: Props & { entries: PatchTypeWithKey[]; sessionId?: string }) {
  const { executionProcessesVisible } = useExecutionProcessesContext();
  const live = useQaStore((s) => s.live);
  const tasks = useMemo(
    () => processActivities(executionProcessesVisible, entries, sessionId),
    [executionProcessesVisible, entries, sessionId]
  );
  const browserTabs = useBrowserTabsStore(
    (s) => s.tabsByWorkspace[workspaceId]
  );
  const snapshot = useMemo(
    () => [
      ...(browserTabs ?? []).filter(keepsPreviewAlive).map(previewActivity),
      ...live.filter((q) => q.workspaceId === workspaceId).map(qaActivity),
      ...tasks,
    ],
    [browserTabs, live, workspaceId, tasks]
  );
  const [rows, setRows] = useState<Activity[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const now = Date.now();
    setRows((prev) => reconcileActivity(prev, snapshot, now));
  }, [snapshot]);
  const expiry = Math.min(...rows.map((row) => row.expires ?? Infinity));
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(
      () => {
        const now = Date.now();
        setRows((prev) => prev.filter((r) => !r.expires || r.expires > now));
      },
      Math.max(0, expiry - Date.now()) + 10
    );
    return () => window.clearTimeout(timer);
  }, [expiry]);
  const { openAuxiliaryTab } = useWorkspacePanelState(workspaceId);
  const { viewProcessInPanel } = useLogsPanelActions();
  function open(target: Activity['target'], url?: string) {
    close();
    switch (target.type) {
      case 'preview':
        useBrowserTabsStore.getState().setActiveTab(workspaceId, target.id);
        openAuxiliaryTab('preview');
        break;
      case 'qa':
        useQaStore.setState({ selectedId: target.id });
        openAuxiliaryTab('qa');
        break;
      case 'server':
      case 'logs':
        if (url) {
          const tabs = useBrowserTabsStore.getState();
          const existing = tabs.tabsByWorkspace[workspaceId]?.find(
            (t) => t.url === url
          );
          if (existing) tabs.setActiveTab(workspaceId, existing.id);
          else tabs.createTab(workspaceId, url, { activate: true });
          openAuxiliaryTab('preview');
        } else {
          openAuxiliaryTab('logs');
          viewProcessInPanel(target.id);
        }
        break;
      default:
        openInWorkbench(workspaceId, target);
    }
  }
  const { data: context } = useQuery(contextStatus(sessionId ?? ''));
  const liveRemediation = useRemediationActivity(slot ? (sessionId ?? '') : '');
  const remediation =
    liveRemediation === undefined ? context?.remediation : liveRemediation;
  const seenWaitingKeyRef = useRef('');
  const waitingKey = remediationWaitingKey(remediation);
  useEffect(() => {
    const next = shouldAutoExpandActivity(
      seenWaitingKeyRef.current,
      waitingKey
    );
    seenWaitingKeyRef.current = next.nextSeen;
    if (next.expand) {
      setCollapsed(false);
    }
  }, [waitingKey]);
  const collapsedSummary = collapsed
    ? collapsedActivitySummary(remediation, rows)
    : null;
  const latest = context?.checkpoints[0];
  const note = context?.restore_request
    ? 'Captain yêu cầu khôi phục'
    : context?.deferred
      ? 'Chờ nén khi kết thúc lượt'
      : latest &&
          (latest.state === 'running' ||
            latest.state === 'staged' ||
            Date.now() - Date.parse(latest.created_at.replace(' ', 'T') + 'Z') <
              60000)
        ? [latest.kind, latest.executor, latest.engine, latest.state].join(
            ' · '
          )
        : null;
  if (!slot || (!rows.length && !note && !remediation)) return null;
  return createPortal(
    <section aria-label="Activity">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-1.5 py-1 font-medium text-low hover:text-high"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((prev) => !prev)}
      >
        Activity{' '}
        <span className="mr-auto">
          {rows.length + (note ? 1 : 0) + (remediation ? 1 : 0)}
        </span>
        {collapsed && collapsedSummary && (
          <span
            className={
              'inline-flex shrink-0 items-center gap-1 text-2xs font-medium ' +
              collapsedSummary.textClass
            }
          >
            <span
              className={
                'size-1.5 shrink-0 rounded-full ' + collapsedSummary.dotClass
              }
            />
            {collapsedSummary.label}
          </span>
        )}
        {collapsed ? <CaretRightIcon /> : <CaretDownIcon />}
      </button>
      {!collapsed && (
        <>
          {remediation && sessionId && (
            <RemediationActivity
              key={sessionId}
              id={sessionId}
              state={remediation}
            />
          )}
          {note && (
            <button
              type="button"
              className="block w-full rounded-lg px-2 py-1.5 text-left text-xs text-normal hover:bg-panel"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent(historyEvent, { detail: sessionId })
                )
              }
            >
              <span className="block text-brand">Context ↗</span>
              {note}
            </button>
          )}
          {(all ? rows : rows.slice(0, 3)).map((row) => (
            <div className="flex items-center" key={row.id}>
              {row.target.type === 'server' ? (
                <ServerRow row={row} open={open} />
              ) : (
                <Row row={row} open={open} />
              )}
              {row.state === 'failed' && (
                <button
                  type="button"
                  aria-label={'Ẩn lỗi ' + row.title}
                  className="p-1 text-low hover:text-high"
                  onClick={() =>
                    setRows((prev) => prev.filter((r) => r.id !== row.id))
                  }
                >
                  <XIcon />
                </button>
              )}
            </div>
          ))}
          {rows.length > 3 && (
            <button
              type="button"
              className="px-1.5 pt-1 text-low hover:text-high"
              onClick={() => setAll(!all)}
            >
              {all ? 'Thu gọn' : 'Xem tất cả (' + rows.length + ')'}
            </button>
          )}
        </>
      )}
      <div className="my-2.5 h-px bg-border/70" />
    </section>,
    slot
  );
}

type RowProps = {
  row: Activity;
  open: (target: Activity['target'], url?: string) => void;
};
function ServerRow(props: RowProps) {
  const { logs } = useLogStream(props.row.id);
  const { previewProxyPort } = useUserSystem();
  const info = usePreviewUrl(logs, previewProxyPort ?? undefined);
  let url: URL | undefined;
  if (info && URL.canParse(info.url)) {
    const parsed = new URL(info.url);
    if (
      ['http:', 'https:'].includes(parsed.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    )
      url = parsed;
  }
  return <Row {...props} url={url} />;
}

const labels = {
  running: 'Đang chạy',
  attention: 'Cần bạn',
  paused: 'Tạm dừng',
  failed: 'Lỗi',
  done: 'Xong',
  stopped: 'Đã dừng',
};
function Row({ row, open, url }: RowProps & { url?: URL }) {
  const { state, progress } = row;
  const detail = url?.host ?? row.detail;
  const color =
    state === 'failed'
      ? 'bg-error'
      : state === 'attention' || state === 'paused'
        ? 'bg-warning'
        : state === 'stopped'
          ? 'bg-low'
          : 'bg-success';
  return (
    <button
      type="button"
      title={detail}
      onClick={() => open(row.target, url?.href)}
      className="min-w-0 flex-1 rounded-lg px-1.5 py-1.5 text-left hover:bg-panel"
    >
      <span className="flex items-center gap-1.5">
        <span className={'size-1.5 shrink-0 rounded-full ' + color} />
        <span className="mr-auto truncate font-medium text-high">
          {row.title}
        </span>
        {progress && (
          <span className="tabular-nums">
            {progress.done}/{progress.total}
          </span>
        )}
        <span className="shrink-0 text-low">
          {state === 'running' && Number.isFinite(row.started) ? (
            <Elapsed started={row.started} />
          ) : (
            labels[state]
          )}
        </span>
        <ArrowUpRightIcon className="shrink-0 text-low" />
      </span>
      <span className="block truncate pl-3 text-low">{detail}</span>
      {progress && (
        <span
          role="progressbar"
          aria-label={row.title}
          aria-valuenow={progress.done}
          aria-valuemax={progress.total}
          className="mt-1 block h-1 overflow-hidden rounded-full bg-border"
        >
          <span
            className={'block h-full ' + color}
            style={{ width: (100 * progress.done) / progress.total + '%' }}
          />
        </span>
      )}
    </button>
  );
}

function Elapsed({ started }: { started: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return (
    <span className="tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}
