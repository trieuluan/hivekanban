import { useState } from 'react';
import { useSnapshot, type Measurement } from '@/shared/hooks/useOperations';
import { summarize } from './metrics';
import { Stats, Panel, Loading, Empty, mono, line, muted } from './Elements';
const num = (v: number | null) => v?.toLocaleString() ?? '—';
export function Models() {
  const { data, error, dataUpdatedAt } = useSnapshot<Measurement[]>('models');
  const [source, setSource] = useState('*'),
    [hour, setHour] = useState<number>();
  if (error || !data) return <Loading error={error} />;
  const sources = [...new Set(data.map((r) => r.source ?? ''))];
  const selected = sources.includes(source) ? source : '*';
  const { rows, hours, runs, measured, priced, known } = summarize(
    data.filter((r) => selected === '*' || (r.source ?? '') === selected)
  );
  const max = Math.max(1, ...hours.map((h) => h.input + h.output));
  const clock = (h: number) =>
    new Date(dataUpdatedAt - h * 3600000).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const picked = hours.find((h) => h.hour === hour);
  return (
    <>
      <div className={line}>
        <span>Máy này · 24 giờ qua · Captain và Crew</span>
        <select
          className="rounded-md bg-secondary border p-2"
          aria-label="Nguồn"
          value={selected}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value="*">Tất cả nguồn</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {s || 'Không có nguồn'}
            </option>
          ))}
        </select>
      </div>
      <Stats
        items={[
          ['Lượt thực thi', runs],
          ['Có số liệu token', measured],
          ['Có model hoặc alias', known],
          ['Có chi phí', priced],
        ]}
      />
      <Panel
        title="Token theo giờ"
        tools={
          <div className="flex gap-3">
            <span className="text-brand">■ Đầu vào</span>
            <span className="text-[hsl(var(--info))]">■ Đầu ra</span>
          </div>
        }
      >
        <div className="p-4">
          <div className="flex gap-1">
            {hours.map((h) => (
              <button
                type="button"
                key={h.hour}
                onClick={() => setHour(h.hour)}
                aria-pressed={hour === h.hour}
                title={
                  clock(h.hour + 1) +
                  ' – ' +
                  clock(h.hour) +
                  ' · ' +
                  (h.measured ? num(h.input + h.output) : '—')
                }
                className="flex min-w-0 flex-1 flex-col items-center justify-end rounded hover:bg-secondary aria-pressed:bg-secondary h-40"
              >
                <span
                  className="w-3/4 bg-[hsl(var(--info))]"
                  style={{ height: (120 * h.output) / max }}
                />
                <span
                  className="w-3/4 bg-brand"
                  style={{ height: (120 * h.input) / max }}
                />
                <small className="text-low mt-1">
                  {h.hour % 3 === 0 ? h.hour + 'h' : ''}
                </small>
              </button>
            ))}
          </div>
          <p className={muted}>
            {picked
              ? clock(picked.hour + 1) +
                ' – ' +
                clock(picked.hour) +
                ' · ' +
                (picked.measured
                  ? num(picked.input) + ' vào · ' + num(picked.output) + ' ra'
                  : 'Chưa có số liệu')
              : 'Số giờ trước hiện tại · Chọn cột để xem từng giờ. Biểu đồ không gồm cache.'}
          </p>
        </div>
      </Panel>
      <Panel title="Model và nguồn đo">
        {!rows.length ? (
          <Empty>Chưa có lượt trong 24 giờ qua.</Empty>
        ) : (
          <div className="overflow-auto">
            <table className="w-full whitespace-nowrap text-left [&_td]:p-3 [&_th]:p-3">
              <thead className={muted}>
                <tr>
                  {[
                    'Model / alias',
                    'Nguồn',
                    'Lượt',
                    'Đầu vào',
                    'Đầu ra',
                    'Ghi cache',
                    'Có giá',
                    'USD đã ghi nhận',
                  ].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody className={mono}>
                {rows.map((r) => (
                  <tr
                    className="border-t"
                    key={JSON.stringify([r.model, r.source])}
                  >
                    <td>{r.model || 'Chưa xác định'}</td>
                    <td>{r.source ?? '—'}</td>
                    <td>{r.runs}</td>
                    <td>{num(r.input)}</td>
                    <td>{num(r.output)}</td>
                    <td>{num(r.cache_write)}</td>
                    <td>
                      {r.priced}/{r.runs}
                    </td>
                    <td>
                      {r.cost?.toLocaleString(undefined, {
                        maximumFractionDigits: 6,
                      }) ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <p className={muted}>
        Thiếu chi phí ở {runs - priced} lượt. Chi phí chỉ cộng các lượt có giá.
      </p>
    </>
  );
}
