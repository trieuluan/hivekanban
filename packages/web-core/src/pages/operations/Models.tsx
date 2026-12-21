import { useState } from 'react';
import { useSnapshot, type Measurement } from '@/shared/hooks/useOperations';
import { cn } from '@/shared/lib/utils';
import { summarize, modelKey } from './metrics';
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

const num = (v: number | null | undefined) => v?.toLocaleString('vi-VN') ?? '—';

const labels: Record<string, string> = {
  unknown: 'Chưa rõ',
  custom: 'Tùy chỉnh',
  router: 'HiveRouter',
  direct: 'Trực tiếp',
  cli: 'CLI',
  proxy: 'Proxy',
  legacy: 'Dữ liệu cũ',
  reported: 'CLI / SDK báo',
  credits: 'Credits',
  synced: 'Bảng giá HiveRouter',
  catalog: 'Bảng giá',
  override: 'Giá tùy chỉnh',
  session_delta: 'Chênh lệch phiên',
  partial: 'Chưa đủ dữ liệu',
  historical: 'Ước tính lịch sử',
  api: 'API',
  subscription: 'Thuê bao',
  local: 'Cục bộ',
};
const usd = (v?: number | null) =>
  v == null
    ? '—'
    : '$' +
      v.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      });
const fields = {
  project: 'Dự án',
  issue: 'Thẻ',
  role: 'Vai trò',
  executor: 'Executor',
  route: 'Kết nối',
  provider: 'Provider',
  model: 'Model',
  source: 'Nguồn đo',
  billing: 'Thanh toán',
};
type Field = keyof typeof fields;
const dimensions = Object.keys(fields) as Field[];
const selectStyle =
  'rounded-lg border border-border bg-secondary px-2 py-1.5 text-xs text-high max-w-48';
export function Models() {
  const { data, error, dataUpdatedAt } = useSnapshot<Measurement[]>('models');
  const [filters, setFilters] = useState<Partial<Record<Field, string>>>({});
  const [duration, setDuration] = useState(24);
  const [hour, setHour] = useState<number>();
  if (error || !data) return <Loading error={error} />;
  const filtered = data.filter(
    (r) =>
      r.hour < duration &&
      dimensions.every((k) => filters[k] == null || (r[k] ?? '') === filters[k])
  );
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
    totalCacheRead,
    totalCost,
    billed,
    savings,
    requests,
    pricedRequests,
  } = summarize(filtered, duration);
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
        <div className="flex flex-wrap gap-2">
          <select
            className={selectStyle}
            aria-label="Khoảng thời gian"
            value={duration}
            onChange={(e) => {
              setDuration(Number(e.target.value));
              setHour(undefined);
            }}
          >
            {[1, 6, 12, 24].map((n) => (
              <option key={n} value={n}>
                {n} giờ qua
              </option>
            ))}
          </select>
          {dimensions.map((k) => (
            <select
              key={k}
              aria-label={fields[k]}
              className={selectStyle}
              value={filters[k] ?? '*'}
              onChange={(e) =>
                setFilters({
                  ...filters,
                  [k]: e.target.value === '*' ? undefined : e.target.value,
                })
              }
            >
              <option value="*">{fields[k]}</option>
              {[...new Set(data.map((r) => r[k] ?? ''))].sort().map((v) => (
                <option key={v} value={v}>
                  {(k === 'route' || k === 'source' || k === 'billing'
                    ? labels[v]
                    : null) ||
                    v ||
                    'Chưa rõ'}
                </option>
              ))}
            </select>
          ))}
        </div>
        <button
          type="button"
          className="text-xs text-brand"
          onClick={() => {
            setFilters({});
            setDuration(24);
            setHour(undefined);
          }}
        >
          Đặt lại
        </button>
      </div>
      <Stats
        items={[
          [
            'Token vào và ra',
            num(totalInput + totalOutput),
            `Vào ${num(totalInput)} · Ra ${num(totalOutput)}`,
          ],
          [
            'Cache đọc và ghi',
            num(totalCacheRead + totalCacheWrite),
            `Đọc ${num(totalCacheRead)} · Ghi ${num(totalCacheWrite)}`,
          ],
          [
            'Giá quy đổi',
            usd(totalCost),
            `${priced}/${runs} lượt đủ giá · ${pricedRequests}/${requests} request proxy có giá`,
          ],
          [
            'Phí thực thu được báo',
            usd(billed),
            billed == null
              ? 'Chưa có số liệu thanh toán'
              : 'Chỉ gồm khoản được báo phí',
          ],
        ]}
      />
      <p className={muted}>
        {runs} lượt · {measured} có token · {known} rõ model · Tiết kiệm ước
        tính khi đọc cache {usd(savings)}. Giá quy đổi chỉ để tham khảo, có thể
        bao gồm lượt dùng gói thuê bao.
      </p>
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
                  : h.hour % Math.max(1, duration / 4) === 0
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
            {priced}/{runs} lượt đủ giá
          </Badge>
        }
      >
        {!rows.length ? (
          <Empty>Chưa có lượt thực thi nào phù hợp.</Empty>
        ) : (
          <div className="overflow-auto">
            <table className="w-full border-collapse whitespace-nowrap text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-secondary/50 text-low">
                  {[
                    'Model / alias',
                    'Executor · Kết nối',
                    'Nguồn',
                    'Lượt',
                    'Đầu vào',
                    'Đầu ra',
                    'Đọc cache',
                    'Ghi cache',
                    'Có giá',
                    'Quy đổi',
                    'Báo phí',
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
                    key={modelKey(r)}
                  >
                    <td className="px-4 py-3 font-semibold text-high">
                      {r.model || 'Chưa xác định'}
                    </td>
                    <td className="px-4 py-3">
                      {r.executor ?? '—'} · {labels[r.route ?? 'unknown']}
                      <div className={muted}>
                        {r.provider}{' '}
                        {r.billing !== 'unknown' &&
                          labels[r.billing ?? 'unknown']}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone="neutral">
                        {labels[r.source ?? 'unknown']}
                      </Badge>
                      <div className={muted}>
                        {labels[r.basis ?? 'unknown']}
                      </div>
                    </td>
                    <td className="px-4 py-3">{r.runs}</td>
                    <td className="px-4 py-3">{num(r.input)}</td>
                    <td className="px-4 py-3">{num(r.output)}</td>
                    <td className="px-4 py-3 text-sky-300">
                      {num(r.cache_read)}
                    </td>
                    <td className="px-4 py-3">{num(r.cache_write)}</td>
                    <td className="px-4 py-3">
                      {r.priced}/{r.runs}
                    </td>
                    <td className="px-4 py-3 font-semibold text-brand">
                      {usd(r.cost)}
                    </td>
                    <td className="px-4 py-3">{usd(r.billed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <p className={muted}>
        {runs - priced > 0
          ? `Chưa đủ dữ liệu tính giá cho ${runs - priced} lượt (chỉ cộng các lượt đã có đơn giá).`
          : 'Mỗi lượt chỉ tính một lần trong tổng, dù có nhiều model.'}
      </p>
    </div>
  );
}
