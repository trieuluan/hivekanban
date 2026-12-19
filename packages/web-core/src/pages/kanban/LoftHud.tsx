import { RadioChannelPage, RadioNav } from '@/features/orbit/Radio';
import { KanbanDiffDialog } from '@/shared/dialogs/kanban/KanbanDiffDialog';
import { BotFeed, BotDetails } from './LoftBotFeed';
import { toolJob, type BotId } from '@/features/orbit/valley/botActivity';
import {
  startTransition,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  MessageCircle,
  Terminal,
  GitBranch,
  Image as ImageIcon,
  FolderOpen,
  ChevronDown,
  Search,
  FilePenLine,
  LockKeyhole,
  ArrowUpRight,
  Crown,
  ListChecks,
  Hexagon,
  Bot,
  Library,
  Palette,
  CodeXml,
  FlaskConical,
  Package,
  EyeOff,
  FileText,
  PanelsTopLeft,
  ChevronRight,
  CircleCheck,
  Circle,
  Clock,
} from 'lucide-react';
import {
  CrewPlanBanner,
  CrewTranscript,
  RadioPlanWorkspace,
  RadioApprovalSlot,
} from '@/features/workspace-chat/ui/crewTranscript';
import { useQuery } from '@tanstack/react-query';
import { WorkspaceSessionPanel } from '@/pages/kanban/ProjectRightSidebarContainer';
import {
  ArtifactLightbox,
  type Artifact,
  size,
} from '@/pages/kanban/IssueArtifacts';
import { artifactKey } from '@/shared/hooks/useArtifacts';
import { useEntries } from '@/features/workspace-chat/model/contexts/EntriesContext';
import { useTodos } from '@/features/workspace-chat/model/hooks/useTodos';
import { PlanReview } from '@/shared/components/PlanReview';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { CaptainWindow } from '@/features/orbit/CaptainWindow';
import type { Actor } from '@/features/orbit/activity';
import type { LoftProps } from '@/features/orbit/valley/MissionHud';

import {
  activityTitle,
  activityResult,
  canReview,
  places,
  radioStatus,
  ownerReview,
  todoSummary,
  todoState,
  workspaceFiles,
  type Place,
} from '@/features/orbit/valley/studio';
import '@/features/orbit/valley/loft.css';

const icons = {
  chat: MessageCircle,
  progress: ListChecks,
  core: Hexagon,
  captain: Bot,
  docs: Library,
  design: Palette,
  coding: CodeXml,
  test: FlaskConical,
  deliver: Package,
};
type Member = Actor & { task: NonNullable<Actor['task']> };
function Files({ actor, place }: { actor: Member; place: Place }) {
  const { id } = actor.task;
  const root = useRef<HTMLDivElement>(null);
  const [selected, select] = useState<Artifact | null>(null);
  const query = useQuery({
    queryKey: [...artifactKey, id],
    queryFn: async ({ signal }): Promise<Artifact[]> => {
      const response = await fetch('/api/issues/' + id + '/artifacts', {
        signal,
      });
      if (!response.ok) throw Error();
      const body = await response.json();
      if (!body.success) throw Error();
      return body.data;
    },
    staleTime: 5000,
    refetchInterval:
      actor.state === 'running' || actor.state === 'planning' ? 5000 : false,
  });
  const files = workspaceFiles(query.data ?? [], actor.id);
  const design = place === 'design';
  const deliver = place === 'deliver';
  const visual = (f: Artifact) =>
    /^(image\/|text\/html|application\/pdf)/i.test(f.mime);
  const visible = design ? files.filter(visual) : files;
  const fileRow = (f: Artifact) => (
    <button className="lf-file" key={f.path} onClick={() => select(f)}>
      {f.mime.startsWith('text/html') ? (
        <PanelsTopLeft size={18} />
      ) : f.mime.startsWith('image/') ? (
        <ImageIcon size={18} />
      ) : (
        <FileText size={18} />
      )}
      <span>
        {f.name}
        <small>
          {f.mime.startsWith('text/html')
            ? 'Bản tương tác'
            : f.name.split('.').pop()?.toUpperCase()}{' '}
          · {size(f.size)}
        </small>
      </span>
      <ChevronRight size={16} />
    </button>
  );
  const Icon = design ? ImageIcon : deliver ? Package : FolderOpen;
  return (
    <div ref={root} className="lf-files">
      {query.isLoading ? (
        'Đang tải…'
      ) : query.isError ? (
        <button onClick={() => void query.refetch()}>Tải lại danh sách</button>
      ) : place === 'core' ? (
        <>
          <h4>Tệp workspace · {files.length}</h4>
          {files.length ? files.map(fileRow) : 'Chưa có tệp bàn giao.'}
        </>
      ) : (
        <>
          <div className="hd-manifest">
            <div className="hd-station-head">
              <Icon size={21} />
              <div>
                <strong>
                  {design
                    ? 'Bản xem trước'
                    : deliver
                      ? 'Tệp chuẩn bị bàn giao'
                      : 'Tệp trong workspace'}
                </strong>
                <small>
                  {design && !visible.length
                    ? 'Chưa có ảnh, PDF hoặc bản HTML trong workspace.'
                    : visible.length
                      ? visible.length +
                        ' tệp · ' +
                        size(visible.reduce((sum, f) => sum + f.size, 0))
                      : 'Workspace chưa có tệp.'}
                </small>
              </div>
            </div>
            {visible.map(fileRow)}
          </div>
          {design && visible.length < files.length && (
            <section className="hd-feed">
              <h4>
                Tệp tham khảo <span>{files.length - visible.length}</span>
              </h4>
              {files.filter((f) => !visual(f)).map(fileRow)}
            </section>
          )}
        </>
      )}
      {selected && (
        <ArtifactLightbox
          issueId={id}
          selected={selected}
          setSelected={select}
          navigableFiles={files}
          returnFocus={root}
        />
      )}
    </div>
  );
}
const activityTime = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const emptyEntries: never[] = [];
function SessionDetails({ actor, place }: { actor: Member; place: Place }) {
  const { entries } = useEntries();
  const { todos, lastUpdated } = useTodos(
    place === 'progress' ? entries : emptyEntries
  );
  const { activity, other } = useMemo(() => {
    const tools: React.ReactElement[] = [];
    const other: React.ReactElement[] = [];
    for (
      let i = entries.length - 1;
      i >= 0 && tools.length + other.length < 18;
      i--
    ) {
      const entry = entries[i];
      if (entry.type !== 'NORMALIZED_ENTRY') continue;
      const tool = entry.content.entry_type;
      if (tool.type !== 'tool_use') continue;
      const a = tool.action_type;
      if (place === 'test' && a.action !== 'command_run') continue;
      if (place === 'coding' && a.action !== 'file_edit') continue;
      if (place === 'docs' && toolJob(tool) !== 'docs') continue;
      const label =
        a.action === 'command_run'
          ? a.command
          : a.action === 'file_edit' || a.action === 'file_read'
            ? a.path
            : tool.tool_name;

      const Icon =
        a.action === 'file_edit'
          ? FilePenLine
          : a.action === 'command_run'
            ? Terminal
            : a.action === 'search'
              ? Search
              : FileText;
      const stamp = Date.parse(entry.content.timestamp ?? '');
      const title =
        place === 'progress'
          ? activityTitle(a, tool.tool_name)
          : a.action === 'command_run'
            ? a.command
                .trim()
                .replace(/^['"]?(?:nl -ba |cat )/, 'Đọc ')
                .replace(/^['"]?for (\w+) in /, 'Duyệt ')
                .replace(/^rg --files -g /, 'Tìm ')
                .split(/[;|\n]/, 1)[0]
                .slice(0, 90) || 'Chạy lệnh'
            : label;
      const detail =
        place !== 'progress'
          ? label
          : label === title
            ? ''
            : label.slice(0, 240);
      const result = tool.status.status;
      const list = place === 'test' && toolJob(tool) !== 'test' ? other : tools;
      list.push(
        <li key={entry.patchKey}>
          <details className="hd-event">
            <summary>
              <Icon size={15} />
              <span>{title}</span>
              <small data-result={result}>
                {activityResult(result, a.action)}
              </small>
              {Number.isFinite(stamp) && (
                <time title={new Date(stamp).toLocaleString('vi-VN')}>
                  {activityTime.format(stamp)}
                </time>
              )}
              <ChevronDown size={13} />
            </summary>
            <code>
              {detail || tool.tool_name}
              {place === 'progress' && detail && label.length > 240 ? '…' : ''}
            </code>
          </details>
        </li>
      );
    }
    return { activity: tools, other };
  }, [entries, place]);
  const plan = actor.workflow;
  const t = actor.task;
  return (
    <>
      {place === 'progress' && (
        <>
          {plan?.enabled &&
            actor.signalsReady &&
            plan.workspace === actor.id &&
            actor.state !== 'closed' && (
              <div className="hd-review">
                <ReviewPath actor={actor} />
                <div className="hd-revision">
                  <FileText size={15} />
                  {plan.revision ? 'Phiên bản kế hoạch' : 'Chưa có phiên bản'}
                  {plan.revision && (
                    <code title={plan.revision}>
                      {plan.revision.slice(0, 10)}
                    </code>
                  )}
                </div>
              </div>
            )}
          {todos.length > 0 && (
            <section className="hd-tasks">
              <div className="hd-progress">
                <strong>Công việc Crew</strong>
                <span>{todoSummary(todos)}</span>
                <b>
                  {Math.round(
                    (100 *
                      todos.filter((t) => todoState(t.status) === 'done')
                        .length) /
                      todos.length
                  )}
                  %
                </b>
              </div>
              <div className="lf-meter">
                {todos.map((todo, i) => (
                  <i key={i} data-state={todoState(todo.status)} />
                ))}
              </div>
              <ol className="lf-timeline">
                {todos.map((todo, i) => {
                  const state = todoState(todo.status);
                  const Icon =
                    state === 'done'
                      ? CircleCheck
                      : state === 'active'
                        ? Clock
                        : Circle;
                  return (
                    <li key={i} data-state={state}>
                      <Icon size={20} />
                      <div>
                        {todo.content}
                        <small>
                          {state === 'done'
                            ? 'Hoàn tất'
                            : state === 'active'
                              ? 'Đang làm'
                              : todo.status === 'pending'
                                ? 'Chưa bắt đầu'
                                : todo.status}
                        </small>
                      </div>
                    </li>
                  );
                })}
              </ol>
              {lastUpdated && (
                <small>
                  Cập nhật {new Date(lastUpdated).toLocaleString('vi-VN')}
                </small>
              )}
            </section>
          )}
        </>
      )}
      {place === 'coding' && (
        <div className="hd-manifest">
          <div className="hd-station-head">
            <GitBranch size={20} />
            <div>
              <small>Nhánh Git</small>
              <code>{t.branch || 'Chưa có thông tin'}</code>
            </div>
          </div>
          <div className="hd-diff-count">
            <span>{t.files ?? '—'} tệp thay đổi</span>
            <b>+{t.added ?? '—'}</b>
            <b>−{t.removed ?? '—'}</b>
          </div>
        </div>
      )}
      <section className="hd-feed">
        <h4>
          {place === 'test'
            ? 'Lệnh kiểm tra gần đây'
            : place === 'docs'
              ? 'Đọc và tìm kiếm'
              : place === 'coding'
                ? 'Lịch sử chỉnh sửa'
                : 'Hoạt động gần đây'}{' '}
          <span>{activity.length}</span>
        </h4>
        {activity.length ? (
          <ul>{activity.slice(0, 3)}</ul>
        ) : (
          <p className="hd-no-events">
            {place === 'test'
              ? 'Chưa thấy lệnh chạy test hoặc kiểm tra mã.'
              : place === 'docs'
                ? 'Chưa ghi nhận lượt đọc hoặc tìm kiếm trong phiên.'
                : place === 'coding'
                  ? 'Chưa ghi nhận thao tác sửa tệp trong phiên.'
                  : 'Chưa có hoạt động trong phiên này.'}
          </p>
        )}
        {activity.length > 3 && (
          <details className="hd-more">
            <summary>
              <ChevronDown size={14} />
              <span>Xem thêm {activity.length - 3} hoạt động</span>
              <span>Thu gọn</span>
            </summary>
            <ul>{activity.slice(3)}</ul>
          </details>
        )}
        {other.length > 0 && (
          <details className="hd-support">
            <summary>
              <Terminal size={15} />
              Lệnh khác ({other.length})<ChevronDown size={14} />
            </summary>
            <ul>{other}</ul>
          </details>
        )}
      </section>
    </>
  );
}
function ReviewPath({ actor }: { actor: Actor }) {
  const plan = actor.workflow;
  if (
    !plan?.enabled ||
    !actor.signalsReady ||
    plan.workspace !== actor.id ||
    actor.state === 'closed'
  )
    return null;
  const reviewing =
    plan.status === 'captain_review' ||
    (plan.status === 'awaiting_approval' && !ownerReview(actor));
  const stages = ['Lập kế hoạch', 'Captain rà soát', 'Bạn duyệt'];
  if (
    !reviewing &&
    !plan.captain_review_started_at &&
    !plan.captain_note_kind &&
    !plan.captain_rounds
  )
    stages.splice(1, 1);
  const current =
    plan.status === 'approved'
      ? stages.length
      : plan.status === 'planning'
        ? 0
        : reviewing
          ? 1
          : stages.length - 1;
  return (
    <ol className="hd-path" aria-label="Quy trình duyệt">
      {stages.map((label, i) => {
        const Icon =
          i < current ? CircleCheck : i === current ? Clock : LockKeyhole;
        return (
          <li
            key={label}
            data-done={i < current}
            aria-current={i === current ? 'step' : undefined}
          >
            <Icon size={15} />
            {label}
          </li>
        );
      })}
    </ol>
  );
}

export function LoftHud({
  actor,
  controls,
  engine,
  request,
  activity,
}: LoftProps) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [diff, openDiff] = useState(false);
  const [bot, selectBot] = useState<BotId>();
  const [place, setPlace] = useState<Place>('chat');
  const [mini, fold] = useState(false);
  const [reveal, bump] = useState(0);
  const [clean, hide] = useState(false);
  const [review, setReview] = useState<'approve' | 'replan' | null>(null);
  const nav = useAppNavigation();
  const radio = controls.radio?.id === actor.id ? controls.radio : undefined;
  const radioPlace = radio?.place,
    radioReveal = radio?.reveal,
    inRoom = !!activity;
  // Let the first Office frame and its controls paint before mounting the
  // conversation providers. An already open Radio never loses its session.
  const [sessionReady, setSessionReady] = useState(!inRoom);
  useEffect(() => {
    if (sessionReady) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() =>
        startTransition(() => setSessionReady(true))
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [sessionReady]);
  const status = radioStatus(actor);
  const owner = ownerReview(actor);
  const plan = actor.workflow;
  const endorsed = plan?.captain_note_kind === 'endorsed';

  const t = actor.task;
  const PlaceIcon = icons[place];
  const station = place !== 'chat' && place !== 'progress' && place !== 'core';
  const minimized = mini || !!controls.panelOpen;
  useEffect(() => {
    if (!radioPlace) return;
    selectBot(undefined);
    setPlace(radioPlace);
    fold(false);
    bump((n) => n + 1);
  }, [radioReveal, radioPlace]);
  useEffect(() => {
    if (controls.panelOpen) fold(false);
  }, [controls.panelOpen]);
  function show(p: Place) {
    if (controls.panelOpen) controls.closePanel?.();
    selectBot(undefined);
    setPlace(p);
    fold(false);
    bump((n) => n + 1);
  }
  useEffect(() => {
    if (request?.id === actor.id) {
      selectBot(request.bot);
      setPlace(request.place);
      fold(false);
      bump((n) => n + 1);
    }
  }, [request, actor.id]);
  useLayoutEffect(() => {
    const scene = engine.current;
    function layout() {
      if (!inRoom) return;
      scene?.layout(
        clean || minimized || innerWidth < 850
          ? 0
          : Math.min(480, innerWidth - 60),
        clean
      );
    }
    layout();
    window.addEventListener('resize', layout);
    return () => window.removeEventListener('resize', layout);
  }, [engine, clean, minimized, inRoom]);
  useLayoutEffect(() => {
    const scene = engine.current;
    return () => scene?.layout(0, false);
  }, [engine]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!inRoom) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented)
        return;
      if (document.querySelector('dialog[open],[aria-modal=true]')) return;
      if (
        (e.target as HTMLElement).closest(
          'input,textarea,select,[contenteditable=true]'
        )
      )
        return;
      if (e.code === 'KeyH' || (clean && e.key === 'Escape')) {
        e.preventDefault();
        hide((v) => !v);
      }
    }
    const restore = () => {
      if (clean) hide(false);
    };
    window.addEventListener('dblclick', restore);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('dblclick', restore);
      window.removeEventListener('keydown', key, true);
    };
  }, [clean, inRoom]);
  const ready = canReview(actor);
  useEffect(() => {
    setReview(null);
  }, [actor.id, plan?.revision, plan?.status]);
  const entry = (
    <button className="lf-cta" onClick={() => show('core')}>
      <Hexagon size={12} aria-hidden /> Hive Core · {status}
    </button>
  );
  return (
    <div
      className="lf-host"
      data-city={!activity}
      data-clean={clean}
      data-mini={minimized}
    >
      <div className="lf-rail">
        {(Object.keys(places) as Place[]).map((p) => {
          const Icon = icons[p];
          return (
            <button
              key={p}
              title={places[p]}
              aria-label={places[p]}
              aria-pressed={!minimized && place === p}
              onClick={() => show(p)}
            >
              <Icon size={19} />
            </button>
          );
        })}
        <button
          title="Ẩn HUD · H, Esc hoặc nhấp đúp để hiện lại"
          aria-label="Ẩn HUD"
          onClick={() => hide(true)}
        >
          <EyeOff size={19} />
        </button>
      </div>
      <div className="lf-dock">{entry}</div>
      {!controls.panelOpen && (
        <div>
          <CaptainWindow
            channels={
              <RadioChannelPage.Provider
                value={
                  place === 'progress' || place === 'core' ? place : 'chat'
                }
              >
                {controls.channels}
              </RadioChannelPage.Provider>
            }
            roleName="Crew"
            state={actor.state}
            closable={!activity}
            name={actor.name}
            status={status}
            pending={!!t.pending}
            reveal={reveal}
            onClose={() =>
              radio && !activity ? controls.closePanel?.() : fold(true)
            }
            onFold={fold}
          >
            <RadioNav page={place} onChange={show} />
            <div className="lf-session" data-tab={place}>
              <CrewTranscript.Provider value="Crew">
                <RadioApprovalSlot.Provider value={slot}>
                  <RadioPlanWorkspace.Provider
                    value={plan?.enabled ? actor.id : null}
                  >
                    <CrewPlanBanner.Provider
                      value={
                        plan?.enabled ? (
                          <div className="lf-banner">
                            <button
                              className="hd-strip"
                              onClick={() => show('core')}
                            >
                              <Hexagon size={15} />
                              <span>
                                {owner
                                  ? 'Kế hoạch · Cần quyết định'
                                  : 'Kế hoạch · Chỉ đọc'}
                              </span>
                              <strong>Hive Core</strong>
                              <ChevronRight size={15} />
                            </button>
                          </div>
                        ) : null
                      }
                    >
                      {!sessionReady ? (
                        <div className="lf-loading" role="status">
                          Đang mở hội thoại…
                        </div>
                      ) : (
                        <WorkspaceSessionPanel
                          selectCachedOnMount
                          workspaceId={actor.id}
                          handoff={radio?.handoff}
                          hideHeader
                          onClose={() => fold(true)}
                          sessionOverlay={
                            <BotFeed actor={actor} engine={engine}>
                              {place !== 'chat' && (
                                <section
                                  className="lf-detail"
                                  data-overview={
                                    (station && !bot && place !== 'captain') ||
                                    undefined
                                  }
                                  data-place={place}
                                  key={bot ?? place}
                                >
                                  <div className="lf-scroll">
                                    {station && (
                                      <div className="hd-section">
                                        <span>
                                          <PlaceIcon size={16} />
                                          {places[place]}
                                        </span>
                                        {bot && (
                                          <button onClick={() => show(place)}>
                                            Xem cả khu{' '}
                                            <ChevronRight size={14} />
                                          </button>
                                        )}
                                      </div>
                                    )}
                                    <h3>{t.title}</h3>
                                    {place === 'core' && (
                                      <div
                                        className="hd-permission"
                                        ref={setSlot}
                                      />
                                    )}
                                    {bot && (
                                      <BotDetails
                                        bot={bot}
                                        activity={activity?.activity[bot]}
                                      />
                                    )}
                                    {(place === 'core' ||
                                      place === 'captain') && (
                                      <>
                                        <div className="hd-review">
                                          {place === 'core' && (
                                            <ReviewPath actor={actor} />
                                          )}
                                          <div className="hd-review-note">
                                            <strong data-endorsed={endorsed}>
                                              {endorsed ? (
                                                <CircleCheck size={16} />
                                              ) : (
                                                <Bot size={16} />
                                              )}
                                              {place === 'captain' && plan
                                                ? status
                                                : plan?.captain_note_kind ===
                                                    'review_delayed'
                                                  ? 'Chưa có kết luận'
                                                  : plan?.captain_note
                                                    ? 'Nhận xét của Captain'
                                                    : 'Điều phối'}
                                            </strong>
                                            <p>
                                              {plan?.captain_note ||
                                                (ready
                                                  ? owner
                                                    ? 'Kiểm tra phạm vi và phiên bản trước khi duyệt.'
                                                    : 'Kế hoạch chỉ đọc. Chưa thể triển khai.'
                                                  : t.review ||
                                                    'Chưa có nhận xét.')}
                                            </p>
                                          </div>
                                          {plan && (
                                            <button
                                              className="hd-plan-link"
                                              onClick={() =>
                                                setReview('approve')
                                              }
                                              disabled={
                                                !actor.signalsReady ||
                                                plan.workspace !== actor.id ||
                                                !plan.revision ||
                                                actor.state === 'closed'
                                              }
                                            >
                                              <FileText size={19} />
                                              <span>
                                                Xem kế hoạch
                                                <small title={plan.revision}>
                                                  {plan.revision
                                                    ? 'Phiên bản ' +
                                                      plan.revision.slice(0, 10)
                                                    : 'Chưa có phiên bản'}
                                                </small>
                                              </span>
                                              {!owner && (
                                                <em>
                                                  <LockKeyhole size={12} />
                                                  {plan.status === 'approved'
                                                    ? 'Đã duyệt'
                                                    : 'Chỉ đọc'}
                                                </em>
                                              )}
                                              <ChevronRight size={15} />
                                            </button>
                                          )}
                                        </div>
                                        {t.pending && place === 'captain' && (
                                          <button
                                            className="lf-cta"
                                            onClick={() => show('chat')}
                                          >
                                            Xem hội thoại liên quan
                                          </button>
                                        )}
                                        {place === 'captain' && (
                                          <button
                                            className="lf-cta"
                                            onClick={() =>
                                              controls.chat('captain')
                                            }
                                          >
                                            Chat với Captain
                                          </button>
                                        )}
                                      </>
                                    )}
                                    {[
                                      'core',
                                      'design',
                                      'deliver',
                                      'docs',
                                    ].includes(place) && (
                                      <Files actor={actor} place={place} />
                                    )}
                                    {!(bot === 'qa' || bot === 'pack') &&
                                      [
                                        'progress',
                                        'test',
                                        'coding',
                                        'docs',
                                      ].includes(place) && (
                                        <SessionDetails
                                          actor={actor}
                                          place={place}
                                        />
                                      )}
                                    {place === 'deliver' && (
                                      <button
                                        className="hd-handoff"
                                        onClick={() => show('core')}
                                      >
                                        <Hexagon size={17} />
                                        <span>
                                          Hive Core<small>{status}</small>
                                        </span>
                                        <ChevronRight size={15} />
                                      </button>
                                    )}
                                    {bot === 'pack' && (
                                      <p>
                                        {t.branch} · {t.files ?? '—'} tệp · +
                                        {t.added ?? '—'} / −{t.removed ?? '—'}
                                      </p>
                                    )}
                                    <div className="lf-links">
                                      {place === 'coding' && (
                                        <button
                                          className="lf-diff"
                                          onClick={() => openDiff(true)}
                                        >
                                          Xem Git diff
                                        </button>
                                      )}
                                      {bot === 'hero' && (
                                        <button onClick={() => show('docs')}>
                                          Tài liệu
                                        </button>
                                      )}
                                      {bot && !station && (
                                        <button onClick={() => show(place)}>
                                          Tất cả · {places[place]}
                                        </button>
                                      )}
                                      <button
                                        onClick={() => controls.detail(t.id)}
                                      >
                                        Mở card <ArrowUpRight size={14} />
                                      </button>
                                      <button
                                        onClick={() =>
                                          nav.goToWorkspace(actor.id)
                                        }
                                      >
                                        Mở workspace <ArrowUpRight size={14} />
                                      </button>
                                    </div>
                                  </div>
                                  {station &&
                                    !(place === 'captain' && ready) && (
                                      <div className="lf-decision">
                                        <button onClick={() => show('chat')}>
                                          <MessageCircle size={16} />
                                          Nhắn Crew
                                        </button>
                                        <button
                                          className="lf-primary"
                                          onClick={() => show('progress')}
                                        >
                                          <ListChecks size={16} />
                                          Xem tiến độ
                                        </button>
                                      </div>
                                    )}
                                  {['core', 'progress'].includes(place) &&
                                    (!ready ||
                                      (place === 'core' && !owner)) && (
                                      <div className="lf-decision">
                                        <button onClick={() => show('chat')}>
                                          <MessageCircle size={16} />
                                          Nhắn Crew
                                        </button>
                                        {place === 'core' &&
                                        controls.hasCaptainChannel ? (
                                          <button
                                            className="lf-primary"
                                            onClick={() =>
                                              controls.chat('captain')
                                            }
                                          >
                                            <Crown size={16} />
                                            Nhắn Captain
                                          </button>
                                        ) : (
                                          <button
                                            className="lf-primary"
                                            onClick={() =>
                                              show(
                                                place === 'core'
                                                  ? 'progress'
                                                  : 'core'
                                              )
                                            }
                                          >
                                            {place === 'core'
                                              ? 'Tiến độ'
                                              : 'Hive Core'}
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  {ready &&
                                    (place !== 'core' || owner) &&
                                    ['core', 'captain', 'progress'].includes(
                                      place
                                    ) && (
                                      <div className="lf-decision">
                                        {place === 'core' ? (
                                          <>
                                            <button
                                              className="lf-primary"
                                              onClick={() =>
                                                setReview('approve')
                                              }
                                            >
                                              Xem và duyệt Plan
                                            </button>
                                            <button
                                              onClick={() =>
                                                setReview('replan')
                                              }
                                            >
                                              Yêu cầu chỉnh sửa
                                            </button>
                                          </>
                                        ) : (
                                          <button
                                            className="lf-primary"
                                            onClick={() => show('core')}
                                          >
                                            {place === 'progress'
                                              ? 'Mở Hive Core'
                                              : 'Xem kế hoạch'}{' '}
                                            <ChevronRight size={16} />
                                          </button>
                                        )}
                                      </div>
                                    )}
                                </section>
                              )}
                            </BotFeed>
                          }
                        />
                      )}
                    </CrewPlanBanner.Provider>
                  </RadioPlanWorkspace.Provider>
                </RadioApprovalSlot.Provider>
              </CrewTranscript.Provider>
            </div>
          </CaptainWindow>
        </div>
      )}
      {diff && (
        <KanbanDiffDialog
          target={{
            issueId: t.id,
            issueKey: actor.name,
            issueTitle: t.title,
            workspaceId: actor.id,
            workspaceName: t.branch,
          }}
          onOpenChange={openDiff}
          onOpenWorkspace={(_, id) => {
            openDiff(false);
            nav.goToWorkspace(id);
          }}
        />
      )}
      {review && (
        <PlanReview
          issue={t.id}
          workspaceId={actor.id}
          label={actor.name}
          title={t.title}
          revision={plan?.revision}
          variant="modal_only"
          vi
          radioViewOnly={!owner}
          initialFocus={review}
          openInitially
          onClose={() => setReview(null)}
        />
      )}
    </div>
  );
}
