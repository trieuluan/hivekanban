import { useEffect, type ReactNode } from 'react';
import {
  BuildingsIcon,
  BellIcon,
  ChatCircleDotsIcon,
  CubeIcon,
  ListChecksIcon,
  PlanetIcon,
  UsersThreeIcon,
  XIcon,
  ArrowUpRightIcon,
  PlayIcon,
} from '@phosphor-icons/react';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
import { useOperationsNavigation } from '@/shared/hooks/useOperations';
import { GraphicsSelect } from './GraphicsSelect';
import './command.css';

export type Tool =
  | 'captain'
  | 'crew'
  | 'cards'
  | 'settings'
  | 'roster'
  | 'dispatch'
  | 'assign'
  | 'alerts';
const titles: Record<Tool, string> = {
  captain: 'Captain',
  crew: 'Chi tiết nhiệm vụ',
  cards: 'Nhiệm vụ',
  settings: 'Phòng ban',
  roster: 'Đội ngũ',
  dispatch: 'Giao việc',
  assign: 'Chọn nhiệm vụ',
  alerts: 'Thông báo',
};

export function CommandFrame({
  name,
  projectId,
  onExit,
  active,
  open,
  alerts,
  crew,
  cards,
  children,
  content,
  dialog,
  chat,
  status,
}: {
  name: string;
  projectId: string;
  onExit: () => void;
  active: Tool | null;
  open: (tool: Tool | null) => void;
  alerts: number;
  crew: number;
  cards: number;
  children: ReactNode;
  content: ReactNode;
  dialog: Tool | null;
  chat: () => void;
  status: string;
}) {
  const nav = useAppNavigation(),
    go = useOperationsNavigation();
  const toggle = (t: Tool) => open(active === t ? null : t);
  useEffect(() => {
    if (!active) return;
    const escape = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        document.querySelector(
          'dialog[open],[aria-modal=true],.hd-directory,.mh-confirm,.mh-shade'
        ) ||
        (e.target as Element)?.closest?.(
          'textarea,input,select,[contenteditable=true]'
        )
      )
        return;
      e.preventDefault();
      open(null);
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [active, open]);
  return (
    <div className="app-shell inspector-collapsed vw-live">
      <header className="vw-hud">
        <div>
          <button onClick={onExit} title="Galaxy · Chọn dự án">
            <CubeIcon size={18} weight="duotone" />
            <b>{name}</b>
            <PlanetIcon size={16} />
          </button>
          <button
            onClick={() => toggle('cards')}
            aria-pressed={active === 'cards'}
            title="Nhiệm vụ"
          >
            <ListChecksIcon size={17} />
            <span>Nhiệm vụ</span>
            <b>{cards}</b>
          </button>
        </div>
        {alerts > 0 && (
          <button className="vw-alert" onClick={() => toggle('alerts')}>
            <BellIcon size={16} weight="fill" />
            {alerts} cần xử lý
          </button>
        )}
        <div>
          <button
            aria-pressed={active === 'roster'}
            title="Đội ngũ"
            onClick={() => toggle('roster')}
          >
            <UsersThreeIcon size={17} />
            <span>Đội ngũ</span>
            <b>{crew}</b>
          </button>
          <button
            aria-pressed={active === 'settings'}
            title="Phòng ban"
            onClick={() => toggle('settings')}
          >
            <BuildingsIcon size={17} />
            <span>Phòng ban</span>
          </button>
          {!alerts && (
            <button
              title="Thông báo"
              aria-pressed={active === 'alerts'}
              onClick={() => toggle('alerts')}
            >
              <BellIcon size={17} />
            </button>
          )}
          <GraphicsSelect />
          <button
            title="Diễn thử"
            onClick={() => go('orbit', projectId, 'demo')}
          >
            <PlayIcon size={15} />
          </button>
          <button title="Classic" onClick={() => nav.goToProject(projectId)}>
            <span>Classic</span>
            <ArrowUpRightIcon size={15} />
          </button>
        </div>
      </header>
      {children}
      <button className="vw-radio" onClick={chat} title={status}>
        <ChatCircleDotsIcon size={18} /> Liên lạc
      </button>
      {dialog && (
        <section
          role="dialog"
          aria-label={titles[dialog]}
          className="vw-popup ob-side"
          data-view={dialog}
        >
          <div className="vw-title">
            <strong>{titles[dialog]}</strong>
            <button aria-label="Đóng" onClick={() => open(null)}>
              <XIcon size={16} />
            </button>
          </div>
          {content}
        </section>
      )}
    </div>
  );
}
