import { GraphicsSelect } from './GraphicsSelect';
import { useState, type ReactNode } from 'react';
import { useOperationsNavigation } from '@/shared/hooks/useOperations';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import {
  CubeIcon,
  SidebarIcon,
  PlanetIcon,
  HexagonIcon,
  ArrowUpRightIcon,
  RobotIcon,
  XIcon,
  ChatCircleDotsIcon,
} from '@phosphor-icons/react';

export type Tab = 'captain' | 'roster' | 'cards';
type Props = {
  reveal?: number;
  captainChat?: (() => void) | null;
  onWaiting?: () => void;
  projectId?: string;
  name: string;
  size?: number;
  resize?: (n: number) => void;
  crew: number;
  cards: number;
  waiting: number;
  tab?: Tab;
  open: (t: Tab | null) => void;
  onExit?: () => void;
  children: ReactNode;
  panel: ReactNode;
  status: string;
  running: boolean;
};
export function Frame({
  captainChat,
  reveal = 0,
  onWaiting,
  projectId,
  name,
  size,
  resize,
  crew,
  cards,
  waiting,
  tab,
  open,
  onExit,
  children,
  panel,
  status,
  running,
}: Props) {
  const go = useOperationsNavigation(),
    nav = useAppNavigation();
  const [hiddenAt, hide] = useState(0);
  const expanded = hiddenAt !== reveal;
  function show(t: Tab) {
    open(t);
    hide(-1);
  }
  return (
    <div className={'app-shell' + (!tab ? ' inspector-collapsed' : '')}>
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <div className="brand-mark">
              <CubeIcon size={17} />
            </div>
            <div className="brand-text">
              <span className="brand-name">ORBIT</span>
              <span className="brand-sub">HiveDeck</span>
            </div>
          </div>
          <div className="station-switcher">
            <button
              className="station-pill"
              title="Chọn dự án"
              onClick={onExit ?? (() => go('orbit'))}
            >
              <span className={'status-dot ' + (running ? 'running' : '')} />
              <span className="station-label">{name}</span>⌄
            </button>
          </div>
        </div>
        <div className="topbar-center">
          <nav className="view-switch">
            <button
              className="view-btn"
              onClick={onExit ?? (() => go('orbit'))}
            >
              <PlanetIcon size={14} />
              Galaxy
            </button>
            <button
              className="view-btn active"
              onClick={() => go('orbit', projectId)}
              title="Về trạm thật"
            >
              <HexagonIcon size={14} />
              Station
            </button>
          </nav>
          <div className="scenario-switch">
            {resize ? (
              <>
                <span className="scenario-prefix">Crew</span>
                {[4, 12, 30].map((n) => (
                  <button
                    key={n}
                    className={
                      'scenario-btn tnum' + (size === n ? ' active' : '')
                    }
                    onClick={() => resize(n)}
                  >
                    {n}
                  </button>
                ))}
              </>
            ) : (
              <button
                className="scenario-btn"
                onClick={() => go('orbit', projectId, 'demo')}
              >
                Diễn thử
              </button>
            )}
          </div>
        </div>
        <div className="topbar-right">
          <GraphicsSelect />
          <div className="hud-metrics">
            <button className="metric-chip" onClick={() => show('roster')}>
              <span className={'status-dot ' + (running ? 'running' : '')} />
              {crew} Crew + Captain
            </button>
            <button
              className={'metric-chip' + (waiting ? ' attention' : '')}
              onClick={onWaiting ?? (() => show('cards'))}
            >
              <span className="status-dot review" />
              {waiting} chờ duyệt
            </button>
          </div>
          <button
            className="classic-btn"
            aria-label="Classic"
            onClick={() =>
              projectId ? nav.goToProject(projectId) : nav.goToRoot()
            }
          >
            <span>Classic</span>
            <ArrowUpRightIcon size={14} />
          </button>
          <button
            className={'inspector-toggle-btn' + (tab ? ' active' : '')}
            aria-label="Ẩn hoặc hiện bảng"
            onClick={() => open(tab ? null : 'captain')}
          >
            <SidebarIcon size={16} />
          </button>
        </div>
      </header>
      {children}
      <aside
        aria-label="Điều phối trạm"
        data-live={captainChat !== undefined || undefined}
        data-view={tab}
        className={'inspector' + (expanded ? ' mobile-open' : '')}
      >
        <button
          className="sheet-handle-bar"
          aria-label="Mở hoặc thu gọn"
          onClick={() => hide(expanded ? reveal : -1)}
        >
          <span className="sheet-pill" />
        </button>
        <div className="inspector-tabs">
          {(['captain', 'roster', 'cards'] as const).map((t, i) => (
            <button
              className={'insp-tab' + (t === tab ? ' active' : '')}
              key={t}
              aria-pressed={t === tab}
              onClick={() => show(t)}
            >
              {['Captain', 'Crew', 'Card'][i]}
              {i > 0 && (
                <span className="tab-badge tnum">{i === 1 ? crew : cards}</span>
              )}
            </button>
          ))}
          {captainChat !== undefined && (
            <button
              className="insp-tab"
              aria-label="Đóng bảng điều phối"
              onClick={() => open(null)}
            >
              <XIcon size={16} />
            </button>
          )}
        </div>
        <div className="inspector-body">
          <div className="pane active ob-side">
            {tab === 'captain' && (
              <div className="captain-header">
                <div className="captain-id">
                  <div className="captain-avatar">
                    <RobotIcon size={20} />
                  </div>
                  <div>
                    <div className="captain-title">
                      Captain{size ? ' Orion' : ''} · {name}
                    </div>
                    <div className="captain-status">
                      <span
                        className={'status-dot ' + (running ? 'running' : '')}
                      />
                      {status}
                    </div>
                  </div>
                </div>
                {captainChat !== undefined ? (
                  <button
                    className="command-chat"
                    disabled={!captainChat}
                    onClick={captainChat ?? undefined}
                    aria-label="Mở chat Captain"
                  >
                    <ChatCircleDotsIcon size={17} />
                    {captainChat ? 'Nhắn tin' : 'Chưa có phiên'}
                  </button>
                ) : (
                  <button
                    className="mini-action-btn"
                    onClick={() => show('roster')}
                  >
                    Nhân sự
                  </button>
                )}
              </div>
            )}
            {tab && panel}
          </div>
        </div>
      </aside>
    </div>
  );
}
