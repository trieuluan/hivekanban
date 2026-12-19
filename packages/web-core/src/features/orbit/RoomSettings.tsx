import { rooms, type Rules } from './departments';
export function RoomSelect({
  value,
  onChange,
  names,
  label,
}: {
  value?: string;
  onChange: (id: string) => void;
  names: Rules['names'];
  label: string;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Tự động</option>
      {rooms
        .filter((r) => r.id !== 'command')
        .map((r) => (
          <option key={r.id} value={r.id}>
            {names[r.id] || r.name}
          </option>
        ))}
    </select>
  );
}
export type ChangeRule = (
  kind: keyof Rules,
  key: string,
  value: string
) => void;
export function RoomSettings({
  rules,
  change,
  tags,
  statuses,
}: {
  rules: Rules;
  change: ChangeRule;
  statuses: readonly { id: string; name: string }[];
  tags: readonly { id: string; name: string }[];
}) {
  return (
    <div className="ob-settings">
      <p>
        Lưu trên thiết bị này cho riêng project. Chỉ đổi cách hiển thị. Trạng
        thái chờ duyệt, lỗi, lập kế hoạch và đã đóng luôn ưu tiên.
      </p>
      <h3>Trạng thái card → phòng</h3>
      <p>
        Quy tắc trạng thái ưu tiên hơn ghim thủ công. Tiếp theo là bàn giao của
        Captain, rồi tag theo thứ tự ID.
      </p>
      {statuses.map((t) => (
        <label key={t.id}>
          {t.name}
          <RoomSelect
            label={'Trạng thái ' + t.name}
            names={rules.names}
            value={rules.statuses[t.id]}
            onChange={(v) => change('statuses', t.id, v)}
          />
        </label>
      ))}
      <h3>Tag → phòng</h3>
      {tags.length === 0 && <p>Project chưa có tag.</p>}
      {tags.map((t) => (
        <label key={t.id}>
          {t.name}
          <RoomSelect
            label={t.name}
            names={rules.names}
            value={rules.tags[t.id]}
            onChange={(v) => change('tags', t.id, v)}
          />
        </label>
      ))}
      <h3>Phòng và cánh mở rộng</h3>
      <p>
        Đặt tên riêng cho từng module. Để trống để dùng tên gốc. Gán tag hoặc
        Crew vào cánh phụ để mở rộng trạm.
      </p>
      {rooms.map((r) => (
        <label key={r.id}>
          <span>
            {r.name}
            <small>{r.id}</small>
          </span>
          <input
            maxLength={40}
            placeholder={r.name}
            value={rules.names[r.id] || ''}
            onChange={(e) => change('names', r.id, e.target.value)}
          />
        </label>
      ))}
    </div>
  );
}
