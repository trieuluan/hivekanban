import { useRef, useMemo, useState } from 'react';
import { Package, ChevronRight } from 'lucide-react';
import type { Controls } from '@/features/orbit/valley/MissionHud';
import { collection } from '@/features/orbit/valley/collection';
import { useArtifacts } from '@/shared/hooks/useArtifacts';
import {
  ArtifactLightbox,
  fileUrl,
  size,
  previewKind,
  type Artifact,
} from '@/pages/kanban/IssueArtifacts';
const tabs = ['Gallery', 'Tất cả tệp', 'Phiên bản', 'Đã bàn giao'];
export function CityVault({ c, docs }: { c: Controls; docs: boolean }) {
  const query = useArtifacts();
  const [tab, setTab] = useState(docs ? 1 : 0);
  const [filter, setFilter] = useState('');
  const [limit, more] = useState(24);
  const [selected, select] = useState<Artifact | null>(null);
  const [issue, setIssue] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const rows = useMemo(
    () =>
      collection(c.records, (query.data ?? {}) as Record<string, Artifact[]>),
    [query.data, c.records]
  );
  const items = useMemo(
    () =>
      rows.filter(({ issue, file, delivered }) => {
        if (filter && issue.id !== filter) return false;
        const k = previewKind(file);
        if (docs)
          return (
            ['text', 'markdown', 'html'].includes(k) ||
            file.mime === 'application/pdf'
          );
        if (tab === 0)
          return (
            ['image', 'video', 'html'].includes(k) ||
            file.mime === 'application/pdf'
          );
        if (tab === 3) return delivered;
        return true;
      }),
    [rows, docs, filter, tab]
  );
  const options = useMemo(
    () => new Map(rows.map(({ issue }) => [issue.id, issue.simple_id])),
    [rows]
  );
  if (query.isLoading) return <p>Đang tải tệp…</p>;
  if (query.isError)
    return (
      <button onClick={() => void query.refetch()}>Tải lại danh sách</button>
    );
  return (
    <>
      <select
        aria-label="Lọc theo card"
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value);
          more(24);
        }}
      >
        <option value="">Tất cả card · {options.size}</option>
        {Array.from(options, ([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      {!docs && (
        <div className="vc-tabs">
          {tabs.map((t, i) => (
            <button
              key={t}
              aria-pressed={tab === i}
              onClick={() => {
                setTab(i);
                more(24);
              }}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      <small>
        {tab === 2
          ? 'Theo lần chạy · chỉ các bản còn lưu'
          : items.length + ' tệp'}
      </small>
      {items.slice(0, limit).map(({ file, issue, member }) => (
        <button
          key={issue.id + file.path}
          className="vc-row"
          onClick={(e) => {
            trigger.current = e.currentTarget;
            setIssue(issue.id);
            select(file);
          }}
        >
          {tab === 0 &&
          previewKind(file) === 'image' &&
          file.size <= 2097152 ? (
            <img loading="lazy" alt="" src={fileUrl(issue.id, file.path)} />
          ) : (
            <Package />
          )}
          <span>
            {file.name}
            <small>
              {member?.name ?? issue.simple_id} · {size(file.size)}
              {tab === 2
                ? ' · ' +
                  new Date(file.created_at).toLocaleString('vi-VN') +
                  ' · ' +
                  file.execution_id.slice(0, 8)
                : ''}
            </small>
          </span>
          <ChevronRight />
        </button>
      ))}
      {!items.length && (
        <p>
          {docs
            ? 'Chưa có tài liệu trong dự án.'
            : tab === 0
              ? 'Chưa có ảnh, video, HTML hoặc PDF.'
              : tab === 3
                ? 'Chưa có tệp gắn với workspace đã bàn giao.'
                : 'Chưa có tệp phù hợp.'}
        </p>
      )}
      {limit < items.length && (
        <button onClick={() => more(limit + 24)}>Xem thêm</button>
      )}
      {selected && (
        <ArtifactLightbox
          issueId={issue}
          selected={selected}
          setSelected={select}
          navigableFiles={items
            .filter((x) => x.issue.id === issue)
            .map((x) => x.file)}
          returnFocus={trigger}
        />
      )}
    </>
  );
}
