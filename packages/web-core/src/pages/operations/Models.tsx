import { useState } from 'react';
import { useSnapshot, type Measurement } from '@/shared/hooks/useOperations';
import { cn } from '@/shared/lib/utils';
import { summarize } from './metrics';
import {
  Badge,
  Empty,
  line,
  Loading,
  mono,
  muted,
  Panel,
  Stats,
} from './Elements';

const num = (v: number | null) => v?.toLocaleString('vi-VN') ?? '—';

export function Models() {
  const { data, error, dataUpdatedAt } = useSnapshot<Measurement[]>('models');
  const [source, setSource] = useState('*');
  const [hour, setHour] = useState<number>();

  if (error || !data) return <Loading error={error} />;

  const sources = [...new Set(data.map((r) => r.source ?? ''))];
  const selected = sources.includes(source) ? source : '*';
  const {
    rows,
    hours,
    runs,
    measured,
    priced,
    known,
    totalInput,
    totalOutput,
    totalCacheWrite,
    totalCost,
  } = summarize(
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
    <div className="space-y-5">
      <div className={line}>
        <span className="text-xs text-low">
          Phạm vi: Máy này · 24 giờ trượt gần nhất · Captain và Crew
        </span>
        <label className="flex items-center gap-2 text-xs">
          <span className="text-low">Nguồn đo:</span>
          <select
            className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs text-high outline-none focus:border-brand"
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
        </label>
      </div>

      <Stats
        items={[
          [
            'Tổng Token 24h',
            num(totalInput + totalOutput),
            `Vào ${num(totalInput)} · Ra ${num(totalOutput)}`,
          ],
          [
            'Chi phí ghi nhận',
            totalCost !== null
              ? '$' +
                totalCost.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 4,
                })
              : '—',
            `${priced}/${runs} lượt có báo giá`,
          ],
          [
            'Lượt thực thi',
            runs,
            `${measured} lượt có token · ${known} rõ model`,
          ],
          [
            'Token ghi Cache',
            num(totalCacheWrite),
            'Tách riêng khỏi biểu đồ In/Out',
          ],
        ]}
      />

      <Panel
        title="Tiêu thụ theo từng giờ"
        subtitle={
          picked
            ? `Khung ${clock(picked.hour + 1)} – ${clock(picked.hour)}: ${
                picked.measured
                  ? `${num(picked.input)} token vào · ${num(picked.output)} token ra`
                  : 'Chưa có số liệu'
              }`
            : 'Nhấp vào cột để xem chi tiết khung giờ · Không tính token đọc cache'
        }
        tools={
          <div className="flex items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 text-high">
              <span className="size-2.5 rounded-sm bg-brand" />
              Đầu vào
            </span>
            <span className="inline-flex items-center gap-1.5 text-high">
              <span className="size-2.5 rounded-sm bg-[hsl(var(--info))]" />
              Đầu ra
            </span>
          </div>
        }
      >
        <div className="space-y-2 p-4">
          <div className="flex h-44 items-end gap-1 border-b border-border pb-1">
            {hours.map((h) => {
              const isPicked = hour === h.hour;
              const outH = Math.round((124 * h.output) / max);
              const inH = Math.round((124 * h.input) / max);
              return (
                <button
                  type="button"
                  key={h.hour}
                  onClick={() => setHour(isPicked ? undefined : h.hour)}
                  aria-pressed={isPicked}
                  title={`${clock(h.hour + 1)} – ${clock(h.hour)} · ${
                    h.measured ? num(h.input + h.output) : '—'
                  }`}
                  className={cn(
                    'flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-lg px-0.5 py-1 transition-colors',
                    isPicked ? 'bg-brand/15' : 'hover:bg-secondary/70'
                  )}
                >
                  <span
                    className="w-3/4 rounded-t-sm bg-[hsl(var(--info))]"
                    style={{ height: outH }}
                  />
                  <span
                    className="w-3/4 rounded-b-sm bg-brand"
                    style={{ height: inH }}
                  />
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-between font-ibm-plex-mono text-xs text-low">
            {hours.map((h) => (
              <span key={h.hour} className="flex-1 text-center truncate">
                {h.hour === 0
                  ? 'Hiện tại'
                  : h.hour % 6 === 0
                    ? clock(h.hour)
                    : ''}
              </span>
            ))}
          </div>
        </div>
      </Panel>

      <Panel
        title="Model và nguồn đo"
        tools={
          <Badge tone={priced === runs ? 'success' : 'info'}>
            {priced}/{runs} lượt có giá USD
          </Badge>
        }
      >
        {!rows.length ? (
          <Empty>Chưa có lượt thực thi nào trong 24 giờ qua.</Empty>
        ) : (
          <div className="overflow-auto">
            <table className="w-full border-collapse whitespace-nowrap text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-secondary/50 text-low">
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
                    <th key={k} className="px-4 py-2.5 font-semibold">
                      {k}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className={mono}>
                {rows.map((r) => (
                  <tr
                    className="border-t border-border/70 hover:bg-secondary/35"
                    key={JSON.stringify([r.model, r.source])}
                  >
                    <td className="px-4 py-3 font-semibold text-high">
                      {r.model || 'Chưa xác định'}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone="neutral">{r.source ?? '—'}</Badge>
                    </td>
                    <td className="px-4 py-3">{r.runs}</td>
                    <td className="px-4 py-3">{num(r.input)}</td>
                    <td className="px-4 py-3">{num(r.output)}</td>
                    <td className="px-4 py-3 text-sky-300">
                      {num(r.cache_write)}
                    </td>
                    <td className="px-4 py-3">
                      {r.priced}/{r.runs}
                    </td>
                    <td className="px-4 py-3 font-semibold text-brand">
                      {r.cost != null
                        ? '$' +
                          r.cost.toLocaleString(undefined, {
                            maximumFractionDigits: 6,
                          })
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <p className={muted}>
        {runs - priced > 0
          ? `Thiếu chi phí ở ${runs - priced} lượt (chỉ cộng các lượt đã có đơn giá).`
          : 'Tất cả lượt thực thi đều đã ghi nhận chi phí.'}
      </p>
    </div>
  );
}
