import { CityVault } from './CityVault';
import { radioStatus, canReview } from '@/features/orbit/valley/studio';
import {
  CrewTranscript,
  RadioApprovalSlot,
} from '@/features/workspace-chat/ui/crewTranscript';
import { Hexagon, ChevronRight, ListChecks } from 'lucide-react';
import { CaretRightIcon } from '@phosphor-icons/react';
import { LoftHud } from './LoftHud';
import { tripLabel } from '@/features/orbit/valley/signals';
import {
  canRoute,
  orderForSession,
  type Order,
  type Mission,
} from '@/features/orbit/valley/commands';
import { Dispatch } from './OrbitDispatch';
import { CityEvents } from '@/features/orbit/CityEvents';
import type { Delivery } from '@/features/orbit/events';
import {
  isDoneStatus,
  isCancelledStatusName,
} from '@/features/kanban/model/useCollapsedStatuses';
import { useDesktopShell } from '@/shared/components/ui-new/containers/DesktopShellContext';
import {
  RadioChannels,
  RadioNav,
  type RadioPage,
} from '@/features/orbit/Radio';
import { CaptainWindow, RadioPosition } from '@/features/orbit/CaptainWindow';
import { CommandFrame, type Tool } from '@/features/orbit/CommandFrame';
import { useProjectsContext } from '@/shared/providers/ProjectProvider';
import { watchInput } from '@/features/orbit/graphics';
import { useRef, useState, useMemo, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useProjectContext } from '@/shared/hooks/useProjectContext';
import { ProjectProvider } from '@/shared/providers/remote/ProjectProvider';
import { OrbitScene } from '@/features/orbit/galaxy/OrbitScene';
import {
  useLivePlanRuns,
  attentionGroups,
  CaptainAttentionContext,
} from '@/shared/hooks/usePlanRuns';
import { getPlanWorkflowMeta } from '@/shared/lib/planWorkflow';
import { projectsApi, workspacesApi } from '@/shared/lib/api';
import { orchestratorStatusKey } from '@/shared/dialogs/orchestrator/SpawnOrchestratorDialog';
import { WorkspaceSessionPanel } from '@/pages/kanban/ProjectRightSidebarContainer';
import {
  RoomSelect,
  RoomSettings,
  type ChangeRule,
} from '@/features/orbit/RoomSettings';
import {
  readRules,
  keyFor,
  resolveRoom,
  rooms,
} from '@/features/orbit/departments';
import { Station } from '@/features/orbit/Station';
import { activity, labels, type Actor } from '@/features/orbit/activity';
import { Rehearsal } from '@/features/orbit/Rehearsal';
import '@/features/orbit/orbit.css';

export default function Orbit({
  projectId,
  demo,
}: {
  projectId?: string;
  demo: boolean;
}) {
  const shell = useDesktopShell();
  useEffect(watchInput, []);
  return (
    <div className="orbit-shell" data-mac-windowed={shell?.isMacWindowed}>
      {demo ? (
        <Rehearsal projectId={projectId} />
      ) : (
        <OrbitScene projectId={projectId}>
          {(id, onExit, radio) => (
            <ProjectProvider key={id} projectId={id}>
              <LiveStation onExit={onExit} radio={radio} />
            </ProjectProvider>
          )}
        </OrbitScene>
      )}
    </div>
  );
}
const priority = {
  waiting: 0,
  failed: 1,
  running: 2,
  planning: 2,
  review: 3,
  idle: 4,
  sleep: 5,
  closed: 6,
  offline: 7,
  unknown: 8,
};
function LiveStation({
  onExit,
  radio,
}: {
  onExit: () => void;
  radio?: string;
}) {
  const noCity = useRef(null);
  const {
    projectId,
    issues,
    tags,
    issueTags,
    statusesById,
    statuses,
    workspaces,
    isLoading,
    error,
  } = useProjectContext();
  const { activeWorkspaces } = useWorkspaceContext();
  const nav = useAppNavigation();
  const { getProject } = useProjectsContext();
  const [rules, setRules] = useState(() => readRules(projectId));
  const [warning, setWarning] = useState('');
  const change: ChangeRule = (kind, id, value) => {
    const group = { ...rules[kind] };
    if (value) group[id] = value;
    else delete group[id];
    const next = { ...rules, [kind]: group };
    setRules(next);
    try {
      localStorage.setItem(keyFor(projectId), JSON.stringify(next));
      setWarning('');
    } catch {
      setWarning('Không lưu được cấu hình trên máy');
    }
  };
  const roomName = (id: string) =>
    rules.names[id] ||
    rooms.find((r) => r.id === id)?.name ||
    'Chưa phân phòng';
  const tagIndex = useMemo(() => {
    const index = new Map<string, string[]>();
    for (const t of issueTags) {
      const list = index.get(t.issue_id) ?? [];
      list.push(t.tag_id);
      index.set(t.issue_id, list);
    }
    return index;
  }, [issueTags]);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [roomFilter, setRoomFilter] = useState('');
  const [picked, setPicked] = useState('');
  const [panel, setPanel] = useState<Tool | null>(
    radio ? (radio === 'captain' ? 'captain' : 'crew') : null
  );
  const position = useRef<{ x: number; y: number } | null>(null);
  const [capSlot, setCapSlot] = useState<HTMLDivElement | null>(null);
  const [capPage, setCapPage] = useState<RadioPage>('chat');
  const followTruck = useRef<((id: string) => void) | null>(null);
  const [classic, setClassic] = useState(false);
  const [workspace, setWorkspace] = useState(radio ?? '');
  const [place, setPlace] =
    useState<import('@/features/orbit/valley/studio').Place>('chat');
  const [dispatchVersion, bumpDispatch] = useState(0);
  const [draft, setDraft] = useState<Order>();
  const [source, setSource] = useState('');
  const [delivery, setDelivery] = useState<Delivery>();
  const [selectionVersion, setSelectionVersion] = useState(0);
  const [reveal, setReveal] = useState(0);
  const [search, setSearch] = useState('');
  const [chat, setChat] = useState(radio ?? '');
  const { data: runs, isError: stale } = useLivePlanRuns(projectId);
  const { data: captain, isError: unavailable } = useQuery({
    queryKey: orchestratorStatusKey(projectId),
    queryFn: () => workspacesApi.orchestratorStatus(projectId),
    refetchInterval: 10000,
  });
  const { data: repos } = useQuery({
    queryKey: ['projects', projectId, 'repos'],
    queryFn: () => projectsApi.listRepos(projectId),
    enabled: panel === 'captain' && !!chat,
  });
  const { cards, live, pending } = useMemo(() => {
    const live = new Map(activeWorkspaces.map((w) => [w.id, w]));
    const pending = new Set(
      activeWorkspaces.filter((w) => w.hasPendingApproval).map((w) => w.id)
    );
    const links = new Map<string, Set<string>>();
    for (const w of workspaces) {
      if (!w.issue_id || w.archived || !w.local_workspace_id) continue;
      const ids = links.get(w.issue_id) ?? new Set<string>();
      ids.add(w.local_workspace_id);
      links.set(w.issue_id, ids);
    }
    const designIds = new Set(
      tags
        .filter((tag) => tag.name.toLowerCase() === 'design')
        .map((tag) => tag.id)
    );
    const cards = issues
      .map((issue) => {
        const status = statusesById.get(issue.status_id);
        const plan = getPlanWorkflowMeta(issue.extension_metadata);
        const run = runs?.[issue.id];
        const ids = new Set([
          ...(links.get(issue.id) ?? []),
          ...(run?.attention?.workspaces ?? []),
        ]);
        const members = [...ids]
          .flatMap((id, index) => {
            const w = live.get(id);
            if (!w || w.kind === 'orchestrator' || id === captain?.workspace_id)
              return [];
            const state = activity(
              w,
              run,
              plan?.enabled && (!plan.workspace || plan.workspace === id)
                ? plan.status
                : undefined,
              status?.is_terminal
            );
            return [
              {
                id,
                name:
                  ids.size > 1
                    ? issue.simple_id + ' · ' + (index + 1)
                    : issue.simple_id,
                state,
                workspace: w.name,
                task: {
                  id: issue.id,
                  title: issue.title,
                  workspace: w.name,
                  branch: w.branch,
                  files: w.filesChanged,
                  added: w.linesAdded,
                  removed: w.linesRemoved,
                  pending: w.hasPendingApproval,
                  process: w.latestProcessStatus,
                  review: run?.review_summary,
                },
                workflow:
                  plan?.enabled && (!plan.workspace || plan.workspace === id)
                    ? plan
                    : undefined,
                queued: ids.size === 1 && run?.continuation === 'queued',
                design: tagIndex.get(issue.id)?.some((t) => designIds.has(t)),
                finished:
                  !!status &&
                  !isCancelledStatusName(status.name) &&
                  isDoneStatus(status) === true,
                signalsReady: !!runs && !stale,
                decisionTarget:
                  w.hasPendingApproval ||
                  (plan?.workspace ??
                    run?.attention?.plan_workspace ??
                    run?.attention?.workspaces[0] ??
                    ids.values().next().value) === id,
                completedAt:
                  w.latestProcessStatus === 'completed'
                    ? w.latestProcessCompletedAt
                    : undefined,
                visits: run?.visits?.filter((visit) => visit.workspace === id),
                ...resolveRoom(
                  state,
                  issue.id,
                  id,
                  issue.extension_metadata,
                  tagIndex.get(issue.id) ?? [],
                  rules,
                  issue.status_id
                ),
                issue,
              },
            ];
          })
          .sort((a, b) => priority[a.state] - priority[b.state]);
        const state =
          members[0]?.state ??
          activity(
            undefined,
            run,
            plan?.enabled ? plan.status : undefined,
            status?.is_terminal
          );
        const waiting = members.filter((m) => pending.has(m.id));
        const decision =
          !status?.is_terminal &&
          (state === 'waiting' ||
            run?.attention?.group === 'decision' ||
            run?.continuation === 'awaiting_owner' ||
            (plan?.enabled && plan.status === 'awaiting_approval'));
        const done =
          status && !isCancelledStatusName(status.name)
            ? isDoneStatus(status)
            : null;
        return {
          waiting,
          decision,
          done,
          assignable:
            done === false &&
            !waiting.length &&
            !decision &&
            !(plan?.enabled && plan.status !== 'approved' && plan.workspace),
          issue,
          status,
          members,
          state,
          roomId:
            members[0]?.roomId ??
            resolveRoom(
              state,
              issue.id,
              '',
              issue.extension_metadata,
              tagIndex.get(issue.id) ?? [],
              rules,
              issue.status_id
            ).roomId,
        };
      })
      .sort(
        (a, b) =>
          priority[a.state] - priority[b.state] ||
          b.issue.issue_number - a.issue.issue_number
      );
    return { cards, live, pending };
  }, [
    issues,
    rules,
    tagIndex,
    tags,
    statusesById,
    workspaces,
    activeWorkspaces,
    runs,
    stale,
    captain?.workspace_id,
  ]);
  const attention = useMemo(
    () => ({ ...attentionGroups(runs, pending), runs, projectId }),
    [runs, pending, projectId]
  );
  const counts = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const c of cards)
      for (const id of new Set([c.roomId, ...c.members.map((a) => a.roomId)]))
        if (id) totals[id] = (totals[id] ?? 0) + 1;
    return totals;
  }, [cards]);
  const missions = useMemo<Mission[]>(
    () =>
      cards
        .filter((c) => c.status && !c.status.is_terminal && c.done === false)
        .map((c) => ({
          id: c.issue.id,
          ref: c.issue.simple_id,
          title: c.issue.title,
          status: c.status!.name,
          ready: !!runs && !stale && c.assignable,
          members: c.members.map((m) => ({
            id: m.id,
            name: m.workspace || m.name,
            busy: !!live.get(m.id)?.isRunning || pending.has(m.id),
          })),
        })),
    [cards, live, pending, runs, stale]
  );
  const snapshots = useMemo(
    () =>
      cards.map((c) => ({
        id: c.issue.id,
        ref: c.issue.simple_id,
        done: c.done,
      })),
    [cards]
  );
  const selected =
    radio && !picked && workspace
      ? cards.find((c) => c.members.some((w) => w.id === workspace))
      : picked
        ? cards.find((c) => c.issue.id === picked)
        : cards[0];
  const captainId = captain?.workspace_id;
  const ws = captainId ? live.get(captainId) : undefined;
  const chief: Actor = {
    id: 'captain',
    name: 'Captain',
    captain: true,
    roomId: 'command',
    state:
      unavailable || !captain
        ? 'unknown'
        : ws?.hasPendingApproval || ws?.isRunning || captain.active
          ? activity(ws)
          : 'offline',
  };
  const crew = useMemo(
    () =>
      cards
        .flatMap((c) => c.members)
        .filter((a) => a.state !== 'closed')
        .sort((a, b) => priority[a.state] - priority[b.state]),
    [cards]
  );
  const channels = useMemo(
    () =>
      Array.from(
        new Map(
          crew.map((w) => [
            w.id,
            {
              id: w.id,
              name: w.name,
              title: w.task.title,
              workspace: w.workspace,
              state: w.state,
              status: radioStatus(w),
              unseen: !!live.get(w.id)?.hasUnseenActivity,
            },
          ])
        ).values()
      ),
    [crew, live]
  );

  const current =
    selected?.members.find((m) => m.id === workspace) ?? selected?.members[0];
  const focus = current?.id;
  const session =
    panel === 'captain'
      ? chat && captainId
      : panel === 'crew' && chat
        ? current?.id === chat
          ? chat
          : undefined
        : undefined;
  const floating = panel === 'captain' && !!session;
  const open = (p: typeof panel, id = '', workspace = '') => {
    if (radio && !p) {
      onExit();
      return;
    }
    if (p !== 'dispatch')
      setDraft((d) => (d?.target === 'new' ? undefined : d));
    setSource('');
    setReveal((i) => i + 1);
    setPanel(p);
    if (p === 'captain') setCapPage('chat');

    setSearch('');
    setRoomFilter('');
    if (p === 'crew') {
      const card = id ? cards.find((c) => c.issue.id === id) : selected;
      setPicked(card?.issue.id ?? '');
      setWorkspace(workspace);
      setPlace('chat');
      setChat(workspace);
    } else setChat('');
  };
  const captainChat = () => {
    open('captain');
    setChat(captainId ?? '');
  };
  const pick = (id: string, view: typeof place = 'chat') => {
    if (id === 'captain') captainChat();
    else {
      const member = crew.find((w) => w.id === id);
      if (member) {
        open('crew', member.issue.id, id);
        setPlace(view);
      }
    }
  };
  if (radio && (error || isLoading))
    return (
      <button className="g2-loading" onClick={onExit}>
        {error ? 'Không thể tải Radio' : 'Đang kết nối Radio…'} · Đóng
      </button>
    );
  if (error) return <p>Không thể tải trạm. Hãy quay lại Galaxy.</p>;
  if (isLoading) return <p>Đang đồng bộ trạm…</p>;
  const alerts = cards.flatMap<{
    label: string;
    memberId?: string;
    open: () => void;
  }>((c) => {
    if (c.waiting.length)
      return c.waiting.map((m) => ({
        label: m.name + ' · ' + radioStatus(m),
        memberId: m.id,
        open: () =>
          canReview(m) && !classic
            ? pick(m.id, 'core')
            : open('crew', c.issue.id, m.id),
      }));
    return c.decision
      ? [
          {
            label: c.issue.simple_id,
            open: () => {
              const target = c.members.find(
                (m) => m.decisionTarget && m.workflow?.enabled
              );
              if (target && !classic) pick(target.id, 'core');
              else nav.goToProjectIssue(projectId, c.issue.id);
            },
          },
        ]
      : [];
  });
  if (ws?.hasPendingApproval && captainId)
    alerts.unshift({
      label: 'Captain',
      open: () => {
        open('captain');
        setChat(captainId);
      },
    });
  const sessionOrder = orderForSession(
    draft,
    session || undefined,
    captainId ?? undefined,
    selected?.issue.id
  );
  const origin = selected?.members.find(
    (m) => m.id === (sessionOrder?.source || source)
  );
  const marker =
    origin && selected
      ? 'Bàn giao ' + selected.issue.simple_id + ' từ workspace ' + origin.id
      : '';
  const handoff =
    !stale &&
    runs &&
    selected?.assignable &&
    origin &&
    current &&
    !live.get(current.id)?.isRunning &&
    origin.id !== current.id &&
    panel === 'crew'
      ? {
          marker,
          text:
            marker +
            ' (' +
            (origin.workspace || origin.name) +
            ').\nNhánh nguồn: ' +
            (live.get(origin.id)?.branch || 'chưa xác định') +
            '\nKiểm tra kết quả trên nhánh nguồn trước khi tiếp tục theo phạm vi card. Giữ nguyên các yêu cầu phê duyệt.',
          sent: () => {
            setDelivery({
              from: origin.id,
              to: current.id,
              name: origin.name + ' → ' + current.name,
            });
            setSource('');
          },
        }
      : undefined;
  const canCaptain =
    !!captainId &&
    !unavailable &&
    !!ws &&
    !ws.isRunning &&
    !ws?.hasPendingApproval &&
    !!captain?.active;
  const activeMission = missions.find((m) => m.id === draft?.mission);

  const snippet =
    draft &&
    activeMission &&
    session &&
    sessionOrder &&
    canRoute(activeMission, draft.target, draft.source, canCaptain)
      ? {
          marker:
            handoff?.marker ?? activeMission.ref + ' · ' + activeMission.title,
          text: [
            activeMission.ref + ' · ' + activeMission.title,
            handoff?.text,
            draft.note ||
              'Tiếp tục theo yêu cầu của card và giữ nguyên các bước phê duyệt.',
          ]
            .filter(Boolean)
            .join('\n\n'),
          sent: () => {
            handoff?.sent();
            setDraft(undefined);
          },
        }
      : undefined;
  const running = crew.filter(
    (w) =>
      live.get(w.id)?.isRunning &&
      !w.task.pending &&
      w.workflow?.status !== 'captain_review' &&
      w.workflow?.status !== 'awaiting_approval'
  ).length;
  const summary = labels[chief.state] + ' · ' + running + ' Crew chạy';
  const activeCards = cards.filter(
    (c) => !c.status?.is_terminal && c.state !== 'closed'
  );
  const listed = new Set(alerts.map((a) => a.memberId));
  const otherChannels = channels.filter((c) => !listed.has(c.id));
  const crewRadio = !!session && panel === 'crew' && !classic;
  const overlay =
    floating || crewRadio || (!classic && panel === 'cards') ? null : panel;
  const radioTabs = (
    <RadioChannels
      ride={classic || radio ? undefined : (id) => followTruck.current?.(id)}
      items={channels}
      project={getProject(projectId)?.name ?? projectId}
      captain={floating}
      available={!!captainId}
      captainUnread={!!ws?.hasUnseenActivity}
      current={focus}
      select={(id, page = 'chat') => {
        const tab = floating ? capPage : page;
        pick(id, tab);
        if (id === 'captain') setCapPage(tab);
      }}
    />
  );
  const missionRow = (c: (typeof cards)[number]) => (
    <button
      className="command-mission"
      key={c.issue.id}
      data-state={c.waiting.length || c.decision ? 'waiting' : c.state}
      title={c.issue.title}
      onClick={() => open('crew', c.issue.id)}
    >
      <span className="command-meta">
        <strong>{c.issue.simple_id}</strong>
        <span>
          {c.waiting.length === 1 && c.waiting[0].workflow?.enabled
            ? radioStatus(c.waiting[0])
            : c.waiting.length || c.decision
              ? 'Cần duyệt'
              : c.members.length
                ? labels[c.state]
                : c.status?.name}
        </span>
      </span>
      <span className="command-name">{c.issue.title}</span>
      <CaretRightIcon size={15} />
    </button>
  );
  const conversation = (
    <>
      {snippet && (
        <div className="ob-strip">
          Nhấn “Chèn nhiệm vụ” để thêm {activeMission?.ref} vào bản nháp hiện
          tại.
        </div>
      )}
      {session && (
        <CaptainAttentionContext.Provider
          value={panel === 'captain' ? attention : null}
        >
          <WorkspaceSessionPanel
            key={session}
            workspaceId={session}
            hideHeader
            fallbackRepoIds={
              panel === 'captain' ? repos?.map((r) => r.id) : undefined
            }
            onClose={() => open(null)}
            handoff={sessionOrder ? snippet : handoff}
            disableSuggestions={!floating}
          />
        </CaptainAttentionContext.Provider>
      )}
    </>
  );
  const controls: import('@/features/orbit/valley/MissionHud').Controls = {
    Vault: CityVault,
    projectName: getProject(projectId)?.name ?? projectId,
    records: cards,
    followTruck,
    cards: missions,
    LoftHud,
    panelOpen: !!panel && !crewRadio,
    radio: crewRadio
      ? {
          id: session!,
          place,
          reveal,
          handoff: sessionOrder ? snippet : handoff,
        }
      : undefined,
    channels: radioTabs,
    board: panel === 'cards',
    toggleBoard: (show) => open(show ? 'cards' : null),
    choose: (id, member) => {
      setSelectionVersion((n) => n + 1);
      setPicked(id);
      setWorkspace(member ?? '');
      open(null);
    },
    picked: selected?.issue.id,
    selectedWorkspace: focus,
    selectionVersion,
    history: () =>
      cards.map((c) => ({
        id: c.issue.id,
        ref: c.issue.simple_id,
        title: c.issue.title,
        status: c.status?.name ?? labels[c.state],
        ready: false,
        members: [],
      })),
    inspectTask: (id) => {
      open('crew', id);
      if (id === selected?.issue.id) setWorkspace(focus ?? '');
    },
    switchStation: setClassic,
    view: pick,

    notice: warning || (stale ? 'Mất kết nối trạng thái plan' : ''),

    closePanel: () => open(null),
    captain: canCaptain,
    hasCaptainChannel: !!captainId,
    settings: () => open('settings'),
    status: () => open('roster'),
    review: alerts[0]?.open,
    detail: (id) => nav.goToProjectIssue(projectId, id),
    chat: (id) => {
      if (id === 'captain') {
        open('captain');
        if (captainId) setChat(captainId);
      } else pick(id);
    },
    submit: (order) => {
      const m = missions.find((m) => m.id === order.mission);
      if (!m || !canRoute(m, order.target, order.source, canCaptain)) return;
      setPicked(m.id);
      if (order.target === 'new') {
        bumpDispatch((v) => v + 1);
        open('dispatch');
      } else if (order.target === 'captain') {
        open('captain');
        setChat(captainId!);
      } else open('crew', m.id, order.target);
      setSource(order.source);
      setDraft(order);
    },
  };
  const captainWindow = floating && (
    <CaptainWindow
      channels={radioTabs}
      reveal={reveal}
      name={getProject(projectId)?.name ?? projectId}
      status={summary}
      pending={!!ws?.hasPendingApproval}
      onClose={() => open(null)}
    >
      <RadioNav page={capPage} onChange={setCapPage} />
      <div className="lf-session" data-tab={capPage}>
        <div hidden={capPage !== 'chat'} className="hd-cap-chat">
          <CrewTranscript.Provider value="Captain">
            <RadioApprovalSlot.Provider value={capSlot}>
              {conversation}
            </RadioApprovalSlot.Provider>
          </CrewTranscript.Provider>
        </div>
        {capPage !== 'chat' && (
          <section className="hd-summary" key={capPage}>
            {capPage === 'progress' ? (
              <>
                <div className="hd-progress">
                  <ListChecks size={18} />
                  <strong>Điều phối · {activeCards.length} nhiệm vụ mở</strong>
                  <b>{running} Crew chạy</b>
                </div>
                {activeCards.map((c) => (
                  <button
                    key={c.issue.id}
                    onClick={() => nav.goToProjectIssue(projectId, c.issue.id)}
                  >
                    <b>
                      {c.issue.simple_id} · {c.status?.name ?? labels[c.state]}
                    </b>
                    {c.issue.title}
                  </button>
                ))}
                {!activeCards.length && <p>Chưa có nhiệm vụ mở</p>}
                <strong>Tiến độ từng workspace</strong>
                {channels.map((c) => (
                  <button key={c.id} onClick={() => pick(c.id, 'progress')}>
                    <b>
                      {c.name} · {c.status}
                    </b>
                    {c.title}
                    <ChevronRight size={14} />
                  </button>
                ))}
              </>
            ) : (
              <>
                <div className="hd-progress">
                  <Hexagon size={18} />
                  <strong>Hộp yêu cầu</strong>
                  <b>{alerts.length} tín hiệu</b>
                </div>
                <div className="hd-permission" ref={setCapSlot} />
                {alerts.map((a, i) => (
                  <button key={a.label + i} onClick={a.open}>
                    {a.label} · Xem yêu cầu →
                  </button>
                ))}
                {!alerts.length && <p>Hiện không có yêu cầu chờ xử lý.</p>}
                {otherChannels.length > 0 && (
                  <strong>Workspace · {otherChannels.length}</strong>
                )}
                {otherChannels.map((c) => (
                  <button key={c.id} onClick={() => pick(c.id, 'core')}>
                    <b>
                      {c.name} · {c.status ?? labels[c.state]}
                    </b>
                    {c.title}
                  </button>
                ))}
              </>
            )}
          </section>
        )}
      </div>
    </CaptainWindow>
  );
  if (radio)
    return (
      <RadioPosition.Provider value={position}>
        <div className="app-shell inspector-collapsed vw-live g2-radio">
          {captainWindow ||
            (crewRadio && current?.task ? (
              <LoftHud
                key={current.id}
                actor={{ ...current, task: current.task }}
                engine={noCity}
                controls={controls}
              />
            ) : (
              <section className="g2-empty">
                {radioTabs}
                <button onClick={onExit}>
                  Chưa có phiên khả dụng · Đóng Radio
                </button>
              </section>
            ))}
        </div>
      </RadioPosition.Provider>
    );
  return (
    <RadioPosition.Provider value={position}>
      <CommandFrame
        name={getProject(projectId)?.name ?? projectId}
        projectId={projectId}
        onExit={onExit}
        crew={crew.length}
        cards={activeCards.length}
        status={summary}
        active={panel}
        open={open}
        dialog={overlay}
        alerts={alerts.length}
        chat={captainChat}
        content={
          <>
            {panel === 'alerts' ? (
              <div className="ob-list">
                {alerts.map((a, i) => (
                  <button key={a.label + i} onClick={a.open}>
                    {a.label} · Xem yêu cầu →
                  </button>
                ))}
                {!alerts.length && 'Đã xử lý hết yêu cầu.'}
                <h4>Hoạt động theo workspace</h4>
                {crew.map((a) => (
                  <button key={a.id} onClick={() => pick(a.id, 'progress')}>
                    <small>
                      {a.name} · {labels[a.state]}
                    </small>
                    {a.task?.title}
                  </button>
                ))}
                {warning && <p>{warning}</p>}
              </div>
            ) : panel === 'captain' ? (
              <div className="ob-detail">
                <b>Captain · {summary}</b>
                <p>{!captainId ? 'Chưa có phiên Captain.' : null}</p>
                <button onClick={() => open('roster')}>Đội ngũ</button>
                <button onClick={() => open('cards')}>Nhiệm vụ</button>
              </div>
            ) : panel === 'settings' ? (
              <>
                {selected && (
                  <button
                    className="vw-chief"
                    onClick={() => {
                      open('crew', selected.issue.id);
                      setWorkspace(focus ?? '');
                    }}
                  >
                    {selected.issue.simple_id} · Chọn phòng cho card và
                    workspace →
                  </button>
                )}
                <RoomSettings
                  statuses={statuses.filter((s) => !s.is_terminal)}
                  rules={rules}
                  tags={tags}
                  change={change}
                />
              </>
            ) : panel === 'roster' ? (
              <>
                <input
                  aria-label="Tìm Crew"
                  placeholder="Tìm Crew, phòng hoặc card…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button className="vw-chief" onClick={captainChat}>
                  Captain · {summary}
                </button>
                <div className="ob-list">
                  {crew
                    .filter((a) =>
                      [
                        a.name,
                        a.workspace,
                        a.issue.simple_id,
                        a.issue.title,
                        roomName(a.roomId),
                      ]
                        .join(' ')
                        .toLowerCase()
                        .includes(search.toLowerCase())
                    )
                    .map((a) => (
                      <button
                        draggable
                        onDragStart={(e) =>
                          e.dataTransfer.setData(
                            'application/x-orbit-crew',
                            a.id
                          )
                        }
                        key={a.id}
                        onClick={() => pick(a.id)}
                      >
                        <small>
                          {a.name} · {labels[a.state]}
                        </small>
                        {a.workspace} · {roomName(a.roomId)}
                      </button>
                    ))}
                  <p className="command-empty">
                    {crew.length
                      ? 'Không tìm thấy Crew.'
                      : 'Chưa có workspace hoạt động.'}
                  </p>
                </div>
              </>
            ) : panel === 'dispatch' ? (
              <>
                <div className="ob-detail">
                  <button onClick={() => open('crew', picked)}>
                    ‹ {selected?.issue.simple_id} · Quay lại
                  </button>
                </div>
                {selected?.assignable && !stale && runs ? (
                  <Dispatch
                    key={picked + ':' + dispatchVersion}
                    note={draft?.mission === picked ? draft.note : undefined}
                    issue={selected.issue}
                    onCreated={(id) => open('crew', picked, id)}
                  />
                ) : (
                  <p>
                    Chưa thể giao việc. Kiểm tra trạng thái card và phê duyệt.
                  </p>
                )}
              </>
            ) : panel === 'cards' || panel === 'assign' ? (
              <>
                {panel === 'assign' && (
                  <div className="ob-strip">
                    {cards.some((c) => c.assignable)
                      ? 'Chọn card để giao việc'
                      : 'Chưa có card có thể giao.'}
                  </div>
                )}
                {roomFilter && (
                  <div className="ob-strip">
                    <button onClick={() => setRoomFilter('')}>
                      {roomName(roomFilter)} ×
                    </button>
                  </div>
                )}
                {panel === 'cards' && (
                  <div className="command-actions">
                    <button
                      aria-pressed={!includeClosed}
                      onClick={() => setIncludeClosed(false)}
                    >
                      Đang mở ({activeCards.length})
                    </button>
                    <button
                      aria-pressed={includeClosed}
                      onClick={() => setIncludeClosed(true)}
                    >
                      Tất cả ({cards.length})
                    </button>
                  </div>
                )}
                <input
                  placeholder="Tìm card…"
                  aria-label="Tìm card"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div className="ob-list command-list">
                  {(panel === 'cards' && !includeClosed ? activeCards : cards)
                    .filter((c) => panel !== 'assign' || c.assignable)
                    .filter(
                      (c) =>
                        !roomFilter ||
                        roomFilter === c.roomId ||
                        c.members.some((a) => a.roomId === roomFilter)
                    )
                    .filter((c) =>
                      (c.issue.simple_id + ' ' + c.issue.title)
                        .toLowerCase()
                        .includes(search.toLowerCase())
                    )
                    .map(missionRow)}
                  <p className="command-empty">Không có card phù hợp.</p>
                </div>
              </>
            ) : (
              <>
                {panel === 'crew' && selected && (
                  <div className="ob-detail">
                    <b>
                      {selected.issue.simple_id} · {selected.issue.title}
                    </b>
                    {selected.assignable && (
                      <div>
                        <button
                          className="city-action"
                          disabled={stale || !runs}
                          onClick={() => {
                            setPicked(selected.issue.id);
                            open('dispatch');
                          }}
                        >
                          {selected.members.length
                            ? 'Tạo workspace riêng'
                            : 'Giao Crew mới'}
                        </button>
                        {chat &&
                          current &&
                          !live.get(current.id)?.isRunning &&
                          !stale &&
                          runs &&
                          selected.members.length > 1 && (
                            <select
                              aria-label="Bàn giao từ workspace"
                              value={origin?.id ?? ''}
                              onChange={(e) => {
                                setDraft(undefined);
                                setSource(e.target.value);
                              }}
                            >
                              <option value="">Bàn giao từ…</option>
                              {selected.members
                                .filter((m) => m.id !== current.id)
                                .map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name} · {m.workspace}
                                  </option>
                                ))}
                            </select>
                          )}
                        {handoff && (
                          <p>
                            {origin?.name} → {current?.name} · Chèn bàn giao vào
                            bản nháp, bổ sung kết quả rồi gửi. Không tự chuyển
                            file.
                          </p>
                        )}
                      </div>
                    )}
                    <p>
                      {roomName(current?.roomId ?? selected.roomId)} ·{' '}
                      {current?.source}
                    </p>
                    <label>
                      Card{' '}
                      <RoomSelect
                        label="Phòng của card"
                        names={rules.names}
                        value={rules.cards[selected.issue.id]}
                        onChange={(v) => change('cards', selected.issue.id, v)}
                      />
                    </label>
                    {current && (
                      <label>
                        Crew{' '}
                        <RoomSelect
                          label="Phòng của Crew"
                          names={rules.names}
                          value={rules.crew[current.id]}
                          onChange={(v) => change('crew', current.id, v)}
                        />
                      </label>
                    )}
                    <p>
                      {selected.status?.name} ·{' '}
                      {current
                        ? labels[current.state]
                        : 'Không có Crew hoạt động'}
                    </p>
                    {current && !chat && (
                      <button
                        onClick={() =>
                          current.state === 'closed'
                            ? nav.goToWorkspace(current.id)
                            : pick(current.id)
                        }
                      >
                        {current.state === 'closed'
                          ? 'Mở workspace ↗'
                          : 'Giao việc qua chat'}
                      </button>
                    )}
                    {selected.members.length > 1 && (
                      <select
                        aria-label="Workspace"
                        value={current?.id}
                        onChange={(e) => {
                          setDraft(undefined);
                          setSource('');
                          setWorkspace(e.target.value);
                          setChat(e.target.value);
                        }}
                      >
                        {selected.members.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.workspace} · {labels[w.state]}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      onClick={() =>
                        nav.goToProjectIssue(projectId, selected.issue.id)
                      }
                    >
                      Mở card ↗
                    </button>
                  </div>
                )}
                {session ? (
                  <>
                    {radioTabs}
                    {conversation}
                  </>
                ) : current && panel === 'crew' ? null : (
                  <p>Chưa có phiên chat khả dụng.</p>
                )}
              </>
            )}
          </>
        }
      >
        {captainWindow}
        <CityEvents cards={snapshots} alerts={[]} />
        <Station
          controls={controls}
          delivery={delivery}
          trips={
            stale
              ? []
              : cards.flatMap(({ issue, members }) =>
                  (runs?.[issue.id]?.deliveries ?? []).flatMap((trip) => {
                    const source = members.find((w) => w.id === trip.from);
                    const target = members.find((w) => w.id === trip.to);
                    return source && target
                      ? [
                          {
                            ...trip,
                            name: tripLabel(
                              issue.simple_id,
                              source.workspace || source.name,
                              target.workspace || target.name
                            ),
                          },
                        ]
                      : [];
                  })
                )
          }
          collapsed={!classic || !panel || floating}
          dock={
            <div className="demo-dock live-dock">
              <div className="demo-dock-top">
                <button className="demo-info" onClick={() => open('cards')}>
                  <span className="demo-badge">
                    {selected?.issue.simple_id ?? 'Card'}
                  </span>
                  <span className="demo-stage-text">
                    {warning ||
                      (stale
                        ? 'Mất kết nối trạng thái plan'
                        : selected?.issue.title)}
                  </span>
                </button>
                <button className="demo-btn" onClick={() => open('assign')}>
                  Giao việc
                </button>
                <button className="demo-btn" onClick={() => open('settings')}>
                  Phòng ban
                </button>
              </div>
            </div>
          }
          actors={[chief, ...crew]}
          terminalActors={cards.flatMap((c) =>
            c.members.filter((m) => m.state === 'closed' && m.finished)
          )}
          cardCounts={counts}
          inspect={(room) => {
            open('cards');
            setRoomFilter(room);
          }}
          selected={focus}
          pick={pick}
          names={rules.names}
          expand={
            Object.keys(rules.names).some((id) => id.startsWith('wing-')) ||
            Object.values(rules.statuses).some((id) =>
              id.startsWith('wing-')
            ) ||
            cards.some((c) => c.roomId.startsWith('wing-')) ||
            Object.values(rules.tags).some((id) => id.startsWith('wing-'))
          }
          assign={(id, to) => {
            change('crew', id, to);
            if (
              ['Trạng thái card', 'Trạng thái'].includes(
                crew.find((a) => a.id === id)?.source ?? ''
              ) &&
              !['idle', 'sleep', 'offline'].includes(
                crew.find((a) => a.id === id)?.state ?? ''
              )
            )
              setWarning('Trạng thái hiện tại được ưu tiên hơn phòng đã chọn.');
          }}
        />
      </CommandFrame>
    </RadioPosition.Provider>
  );
}
