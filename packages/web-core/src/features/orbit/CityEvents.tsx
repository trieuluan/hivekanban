import { useEffect, useRef, useState } from 'react';
import { completed, type Snapshot } from './events';

export function CityEvents({
  cards,
  alerts,
}: {
  cards: Snapshot[];
  alerts: { label: string; open: () => void }[];
}) {
  const previous = useRef<Snapshot[]>([]);
  const [notice, setNotice] = useState<{ title: string } | null>(null);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const done = completed(previous.current, cards);
    previous.current = cards;
    if (done.length)
      setNotice({
        title: done.length === 1 ? done[0].ref : done.length + ' card',
      });
  }, [cards]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const alert = alerts.length ? alerts[index % alerts.length] : undefined;
  return (
    <div className="city-events" role="status" aria-live="polite">
      {alert && (
        <div className="city-alert">
          <button onClick={alert.open}>{alert.label} · Cần duyệt ↗</button>
          {alerts.length > 1 && (
            <button
              aria-label="Yêu cầu tiếp theo"
              onClick={() => setIndex((i) => i + 1)}
            >
              {(index % alerts.length) + 1}/{alerts.length} ›
            </button>
          )}
        </div>
      )}
      {notice && (
        <div className="city-done" key={notice.title}>
          ✓ {notice.title} đã hoàn thành
        </div>
      )}
    </div>
  );
}
