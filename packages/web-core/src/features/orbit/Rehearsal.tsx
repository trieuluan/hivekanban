import { PaperPlaneTiltIcon } from '@phosphor-icons/react';
import { CityEvents } from './CityEvents';
import { useEffect, useState, useMemo } from 'react';
import { Station } from './Station';
import roster from './roster.json';
import { Frame, type Tab } from './Frame';
import type { Actor, Activity } from './activity';

const stages: [string, string, Activity, number][] = [
  ['Lập kế hoạch', 'planning', 'planning', 1],
  ['Dựng mockup', 'design', 'running', 1],
  ['Chờ duyệt', 'review', 'waiting', 1],
  ['AGY → Codex', 'engineering', 'running', 2],
  ['Kiểm thử', 'qa', 'running', 3],
  ['QA phát hiện lỗi', 'incident', 'failed', 3],
  ['Sửa lỗi', 'engineering', 'running', 2],
  ['Nghiệm thu', 'review', 'review', 4],
  ['Phát hành', 'launch', 'running', 4],
  ['Lưu trữ', 'archive', 'closed', 3],
  ['Nghỉ', 'lounge', 'idle', 1],
];
export function Rehearsal({ projectId }: { projectId?: string }) {
  const [tab, open] = useState<Tab | null>('captain');
  const [size, setSize] = useState(12);
  const [index, setIndex] = useState(0);
  const [question, setQuestion] = useState('');
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(true);
  const [picked, setPicked] = useState('');
  const [title, roomId, state, lead] = stages[index];
  useEffect(() => {
    if (!playing) return;
    const next = setTimeout(
      () => setIndex((i) => (i + 1) % stages.length),
      6200
    );
    return () => clearTimeout(next);
  }, [index, playing]);
  const delivery = useMemo(
    () =>
      index === 3
        ? { from: '1', to: '2', name: 'BOTT-164 · AGY → Codex' }
        : undefined,
    [index]
  );
  const actors: Actor[] = Array.from({ length: size + 1 }, (_, i) => ({
    id: String(i),
    name: roster[i].name + ' · ' + roster[i].provider,
    captain: i === 0,
    state: i === lead ? state : i % 4 === 0 ? 'idle' : 'running',
    roomId:
      i === lead ? roomId : size === 30 ? roster[i].wing : roster[i].homeRoom,
  }));
  const cards = [
    ...new Set(
      roster
        .slice(0, size + 1)
        .map((a) => a.cardId)
        .filter(Boolean)
    ),
  ];
  const pick = (id: string) => {
    setPicked(id);
    open('roster');
  };
  const step = (n: number) => {
    setPlaying(false);
    setIndex(n);
    setPicked('');
  };
  return (
    <Frame
      projectId={projectId}
      name="bot-trading"
      size={size}
      resize={(n) => {
        setSize(n);
        setPicked('');
      }}
      crew={size}
      cards={cards.length}
      waiting={state === 'waiting' ? 1 : 0}
      tab={tab ?? undefined}
      open={open}
      running
      status={size + ' Crew · ' + (size === 30 ? 17 : 11) + ' phòng · Mô phỏng'}
      panel={
        tab === 'captain' ? (
          <>
            <div className="room-context-card">
              <div className="room-context-title">Đài Chỉ Huy</div>
              <div className="room-context-desc">
                Trung tâm điều phối toàn trạm, bàn chiếu 3D hologram và trực
                tiếp nhận chỉ thị từ Captain.
              </div>
            </div>
            <div className="chat-messages">
              <div className="chat-msg captain">
                <div className="chat-bubble">
                  Chào chỉ huy! Trạm <b>bot-trading</b> đang mô phỏng {size}{' '}
                  Crew. Chọn 4, 12 hoặc 30 Crew trên thanh trên cùng để thay đổi
                  quy mô.
                </div>
              </div>
              <div className="chat-msg captain">
                <div className="chat-bubble">
                  Vòng đời <b>BOTT-164</b> đang ở bước {index + 1}/
                  {stages.length}. {title} · {roster[lead].name}.<br />
                  {roster[lead].stepText}
                </div>
              </div>
              {message && (
                <>
                  <div className="chat-msg user">
                    <div className="chat-bubble">{message}</div>
                  </div>
                  <div className="chat-msg captain">
                    <div className="chat-bubble">
                      Bản diễn thử chỉ báo trạng thái tại trạm. {size} Crew ·
                      BOTT-164 · {title}. Không gửi tin đến agent.
                    </div>
                  </div>
                </>
              )}
            </div>
            <div className="chat-quick-chips">
              <button
                className="quick-chip"
                onClick={() => setPlaying(!playing)}
              >
                {playing ? 'Tạm dừng' : 'Tiếp tục'} diễn thử
              </button>
              <button className="quick-chip" onClick={() => open('cards')}>
                Tiến độ BOTT-164
              </button>
              <button className="quick-chip" onClick={() => step(3)}>
                Handoff AGY → Codex
              </button>
              <button className="quick-chip" onClick={() => open('roster')}>
                Quân số
              </button>
            </div>
            <form
              className="chat-composer"
              onSubmit={(e) => {
                e.preventDefault();
                if (question.trim()) {
                  setMessage(question.trim());
                  setQuestion('');
                }
              }}
            >
              <input
                className="chat-input"
                placeholder="Nhắn lệnh cho Captain (mô phỏng)…"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={200}
              />
              <button className="chat-send" aria-label="Gửi mô phỏng">
                <PaperPlaneTiltIcon size={16} />
              </button>
            </form>{' '}
          </>
        ) : (
          <div className="ob-list">
            {tab === 'roster'
              ? actors.map((a, i) => (
                  <button key={a.id} onClick={() => pick(a.id)}>
                    <small>{a.name}</small>
                    {i === lead ? title : roster[i].stepText}
                  </button>
                ))
              : cards.map((id) => (
                  <button
                    key={id}
                    onClick={() =>
                      pick(
                        String(
                          roster.findIndex((a, i) => a.cardId === id && i > 0)
                        )
                      )
                    }
                  >
                    {id} ·{' '}
                    {id === 'BOTT-164'
                      ? title
                      : roster.find((a) => a.cardId === id)?.stepText}
                  </button>
                ))}
          </div>
        )
      }
    >
      <CityEvents
        cards={[{ id: '164', ref: 'BOTT-164', done: state === 'closed' }]}
        alerts={
          state === 'waiting'
            ? [{ label: 'BOTT-164', open: () => open('cards') }]
            : []
        }
      />
      <Station
        delivery={delivery}
        demoPlaying={playing}
        key={size}
        actors={actors}
        selected={picked || String(lead)}
        pick={pick}
        collapsed={!tab}
        compact={size === 4}
        dock={
          <div className="demo-dock">
            <div className="demo-dock-top">
              <button className="demo-info" onClick={() => open('cards')}>
                <span className="demo-badge">BOTT-164 · {index + 1}/11</span>
                <span className="demo-stage-text">
                  {title} · {roster[lead].stepText}
                </span>
              </button>
              <div className="demo-controls">
                <button
                  className={'demo-btn' + (playing ? ' playing' : '')}
                  onClick={() => setPlaying(!playing)}
                >
                  {playing ? 'Ⅱ Tạm dừng' : '▷ Tiếp tục'}
                </button>
                <button
                  className="demo-btn"
                  onClick={() => step((index + 1) % stages.length)}
                >
                  » Bước
                </button>
                <button
                  className="demo-btn"
                  onClick={() => {
                    step(0);
                    setPlaying(true);
                  }}
                >
                  ↻ Lại
                </button>
              </div>
            </div>
            <div className="demo-steps-bar">
              {stages.map(([name], i) => (
                <button
                  key={name}
                  title={name}
                  className={
                    'demo-step-dot ' +
                    (i === index ? 'active' : i < index ? 'done' : '')
                  }
                  onClick={() => step(i)}
                />
              ))}
            </div>
          </div>
        }
      />
    </Frame>
  );
}
