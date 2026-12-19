import { ChevronDown, History, Moon } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
} from 'react';
import { useEntries } from '@/features/workspace-chat/model/contexts/EntriesContext';
import { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';
import {
  botInfo,
  observeBatch,
  collectBotFeed,
  type BotId,
  type Feed,
} from '@/features/orbit/valley/botActivity';
import type { LoftProps } from '@/features/orbit/valley/MissionHud';

import { activityResult } from '@/features/orbit/valley/studio';
const Evidence = createContext<Feed | null>(null);

export function BotFeed({
  engine,
  actor,
  children,
}: Pick<LoftProps, 'engine' | 'actor'> & { children: ReactNode }) {
  const { entries } = useEntries();
  const { executionProcessesByIdVisible, isConnected } =
    useExecutionProcessesContext();
  const [tick, refresh] = useState(0);
  const connected = isConnected && !!actor.signalsReady;
  const previous = useRef<Map<string, number>>();
  const observed = useMemo(
    () =>
      observeBatch(
        entries,
        connected ? previous.current : undefined,
        Date.now()
      ),
    [entries, connected]
  );
  useEffect(() => {
    previous.current = connected ? observed : undefined;
  }, [observed, connected]);
  const feed = useMemo(
    () =>
      collectBotFeed(
        entries,
        executionProcessesByIdVisible,
        connected,
        Math.max(tick, Date.now()),
        observed
      ),
    [entries, executionProcessesByIdVisible, connected, tick, observed]
  );
  const deadline = feed.expires;
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () => refresh(deadline),
      Math.max(0, deadline - Date.now() + 1)
    );
    return () => clearTimeout(timer);
  }, [deadline]);
  const { hero, design, qa, pack } = feed.work;
  useEffect(() => {
    engine.current?.setWork(actor.id, { hero, design, qa, pack });
  }, [actor.id, engine, hero, design, qa, pack]);
  useEffect(() => {
    const scene = engine.current;
    return () => scene?.setWork(actor.id, {});
  }, [actor.id, engine]);
  return <Evidence.Provider value={feed}>{children}</Evidence.Provider>;
}
function Portrait({ bot }: { bot: BotId }) {
  return (
    <svg
      className="hd-portrait"
      aria-hidden="true"
      viewBox="0 0 56 56"
      fill="none"
    >
      <path
        d="M28 1 52 14v28L28 55 4 42V14Z"
        fill="currentColor"
        fillOpacity=".10"
        stroke="currentColor"
        strokeOpacity=".32"
      />
      <path d="M28 17v-5" stroke="currentColor" strokeWidth="2" />
      {bot === 'captain' ? (
        <path d="m17 10 6 3 5-7 5 7 6-3-2 7H19Z" fill="currentColor" />
      ) : (
        <circle cx="28" cy="10" r="2.5" fill="currentColor" />
      )}
      <rect x="9" y="24" width="38" height="10" rx="4" fill="currentColor" />
      <rect
        x="13"
        y="17"
        width="30"
        height="22"
        rx="9"
        fill="#171a20"
        stroke="currentColor"
        strokeWidth="2"
      />
      <rect
        x="17"
        y="20"
        width="22"
        height="15"
        rx="6"
        fill="currentColor"
        fillOpacity=".10"
      />
      {bot === 'pack' ? (
        <path
          d="M21 28h14"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        />
      ) : (
        <g fill="currentColor">
          <rect x="21" y="25" width="4" height="6" rx="2" />
          <rect x="31" y="25" width="4" height="6" rx="2" />
        </g>
      )}
      <path
        d="m20 43 8 5 8-5"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}
const clock = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
export function BotDetails({
  bot,
  activity,
}: {
  bot: BotId;
  activity?: string;
}) {
  const feed = useContext(Evidence);
  const rows = feed?.history[bot] ?? [];
  return (
    <section className="hd-bot" data-bot={bot} aria-label={botInfo[bot].name}>
      <header>
        <Portrait bot={bot} />
        <div>
          <strong>{botInfo[bot].name}</strong>
          <small>{botInfo[bot].role}</small>
        </div>
        {activity && (
          <span data-rest={activity === 'Nghỉ'}>
            {activity === 'Nghỉ' ? <Moon size={13} /> : <i />}
            {activity}
          </span>
        )}
      </header>
      {bot !== 'captain' &&
        (rows.length ? (
          <ul>
            {rows.map((row) => {
              const stamp = Date.parse(row.time ?? '');
              return (
                <li key={row.key}>
                  <details className="hd-event">
                    <summary>
                      <History size={14} />
                      <span>{row.title}</span>
                      <small data-result={row.status}>
                        {row.live
                          ? 'Đang chạy'
                          : activityResult(row.status, row.action)}
                      </small>
                      {Number.isFinite(stamp) && (
                        <time
                          dateTime={row.time ?? undefined}
                          title={new Date(stamp).toLocaleString('vi-VN')}
                        >
                          {clock.format(stamp)}
                        </time>
                      )}
                      <ChevronDown size={13} />
                    </summary>
                    <code>{row.label}</code>
                  </details>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="hd-bot-empty">
            <History size={15} />
            Chưa có hoạt động gần đây của {botInfo[bot].name}.
          </div>
        ))}
    </section>
  );
}
