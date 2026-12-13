import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type {
  Finding,
  RemediationStatus,
} from '@/features/workspace-chat/ui/contextActions';

const kinds: Record<string, [string, string]> = {
  EXTERNAL_LIMIT: ['Giới hạn bên ngoài', 'External limit'],
  DESIGN_DECISION: ['Cần chốt thiết kế', 'Design decision'],
  FIXABLE_BUG: ['Lỗi có thể sửa', 'Fixable bug'],
  EVIDENCE_GAP: ['Thiếu bằng chứng', 'Evidence gap'],
};
function useCopy() {
  const { i18n } = useTranslation();
  const vi = i18n.language?.startsWith('vi');
  return (vn: string, en: string) => (vi ? vn : en);
}

export function RemediationActivity({
  id,
  state,
}: {
  id: string;
  state: RemediationStatus;
}) {
  const t = useCopy();
  const [current, select] = useState<Finding>();
  const metrics = [
    [t('Lượt sửa', 'Attempts'), state.runs],
    [t('Đã đo', 'Measured'), state.measured + '/' + state.runs],
    [t('Token vào', 'Input tokens'), state.input?.toLocaleString() ?? '—'],
    [
      t('Chi phí', 'Cost'),
      state.cost == null ? '—' : '$' + state.cost.toFixed(4),
    ],
  ];
  return (
    <section className="my-2 space-y-2 rounded-lg border border-border bg-secondary p-2 text-xs text-normal">
      <div className="flex items-center justify-between gap-1 font-medium">
        {t('Lượt sửa trên thẻ', 'Card remediation')}
        {state.items.some((f) => f.waiting) && (
          <span className="text-brand">{t('Chờ duyệt', 'Owner needed')}</span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-1">
        {metrics.map(([name, value]) => (
          <div
            key={name}
            className="min-w-0 rounded-md bg-primary p-2 text-low"
          >
            {name}
            <span className="block truncate font-mono text-sm text-high">
              {value}
            </span>
          </div>
        ))}
      </div>
      {state.items.map((f) => (
        <button
          key={f.code}
          type="button"
          onClick={() => select(f)}
          className="block w-full rounded-md border border-border p-2 text-left hover:bg-panel"
        >
          <span className="flex justify-between gap-1">
            <span className={f.waiting ? 'text-brand' : 'text-normal'}>
              {t(...kinds[f.kind])}
            </span>
            <span className="shrink-0 font-mono">
              {f.attempts} {t('lượt', 'runs')} ·{' '}
              {t('Tự động tối đa', 'Auto limit')} {f.limit}
            </span>
          </span>
          <span className="block truncate text-low">{f.code}</span>
          <span className="text-brand">
            {f.grant_once
              ? t('Đã cấp 1 lượt', 'One turn granted')
              : f.waiting
                ? t('Xem và quyết định →', 'Review decision →')
                : t('Xem bằng chứng →', 'View evidence →')}
          </span>
        </button>
      ))}
      {state.history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-low">
            {t('Lịch sử gần đây', 'Recent activity')}
          </summary>
          {state.history.map(([code, kind, date, fresh], i) => (
            <div
              key={date + code + i}
              className="mt-2 break-words border-t border-border pt-1"
            >
              {code} · {t(...kinds[kind])}
              <div className="text-low">
                {date.slice(0, 16)} UTC{' '}
                {fresh && t('· Ngữ cảnh mới', '· Fresh context')}
              </div>
            </div>
          ))}
        </details>
      )}
      {current && (
        <Decision id={id} f={current} close={() => select(undefined)} />
      )}
    </section>
  );
}

function Decision({
  id,
  f,
  close,
}: {
  id: string;
  f: Finding;
  close: () => void;
}) {
  const t = useCopy();
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const [choice, choose] = useState('');
  const [note, setNote] = useState('');
  const [remember, setRemember] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const options = [
    [
      'pause',
      t(
        'Tạm dừng đến khi có thông tin mới',
        'Pause until new information arrives'
      ),
    ],
    [
      'design',
      t(
        'Cho phép một lượt đề xuất thiết kế, chỉ đọc',
        'Allow one read-only design proposal'
      ),
    ],
    [
      'resume',
      t(
        'Cho phép một lượt theo phạm vi ghi bên dưới',
        'Allow one attempt within the scope below'
      ),
    ],
  ];
  async function save() {
    if (!choice || saving) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(
        '/api/sessions/' + encodeURIComponent(id) + '/remediation',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: f.code,
            version: f.version,
            action: choice,
            note,
            remember,
          }),
        }
      );
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message);
      close();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t('Không lưu được', 'Could not save')
      );
      setSaving(false);
    } finally {
      void client.invalidateQueries({ queryKey: ['session-context'] });
    }
  }
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) close();
      }}
      aria-label={t('Quyết định của Owner', 'Owner decision')}
      className="m-auto max-h-[88vh] w-[min(550px,92vw)] overflow-auto rounded-xl border border-border bg-primary p-0 text-sm text-normal backdrop:bg-black/60"
    >
      <div className="space-y-4 p-5">
        <h2 className="text-lg font-semibold text-high">
          {t('Quyết định của Owner', 'Owner decision')}
        </h2>
        <div className="rounded-lg border border-brand/40 bg-brand/5 p-3">
          <div className="font-semibold text-brand">
            {t(...kinds[f.kind])} · {f.attempts} {t('lượt', 'runs')} ·{' '}
            {t('Tự động tối đa', 'Auto limit')} {f.limit}
          </div>
          <div className="break-all text-xs">
            {f.code} {f.baseline && ' · ' + f.baseline.slice(0, 10)}
          </div>
        </div>
        <h3 className="font-medium">{t('Bằng chứng', 'Evidence')}</h3>
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md bg-secondary p-3 text-xs">
          {f.evidence}
        </pre>
        {f.decision && (
          <p className="break-words text-low">
            {t('Quyết định trước', 'Last decision')} · {f.decision}
          </p>
        )}
        <fieldset disabled={saving} className="space-y-2">
          <legend className="mb-2 font-medium">
            {t('Chọn hướng xử lý', 'Choose next step')}
          </legend>
          {options.map(([key, label]) => (
            <label
              key={key}
              className={
                'flex cursor-pointer gap-3 rounded-lg border p-3 ' +
                (choice === key ? 'border-brand bg-brand/5' : 'border-border')
              }
            >
              <input
                type="radio"
                className="accent-brand"
                name="decision"
                value={key}
                checked={choice === key}
                onChange={() => choose(key)}
              />
              {label}
            </label>
          ))}
          <textarea
            value={note}
            maxLength={1800}
            onChange={(e) => setNote(e.target.value)}
            className="w-full rounded-md border border-border bg-secondary p-3"
            rows={3}
            placeholder={t(
              'Quyết định, phạm vi và điều kiện áp dụng…',
              'Decision, scope and conditions…'
            )}
          />
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={remember}
              className="accent-brand"
              onChange={(e) => setRemember(e.target.checked)}
            />
            {t('Lưu ghi chú vào bộ nhớ dự án', 'Save note to project memory')}
          </label>
        </fieldset>
        <p className="text-xs text-low">
          {t(
            'Cấp lượt cho lần chạy tiếp theo. Không tự chạy, duyệt code hay triển khai.',
            'Applies to the next turn. No automatic launch, code approval or deployment.'
          )}
        </p>
        {error && (
          <p role="alert" className="text-error">
            {error}
          </p>
        )}
      </div>
      <footer className="sticky bottom-0 flex justify-end gap-4 border-t border-border bg-primary p-4">
        <button type="button" disabled={saving} onClick={close}>
          {t('Để sau', 'Later')}
        </button>
        <button
          type="button"
          disabled={
            saving ||
            !choice ||
            ((remember || choice === 'resume') && !note.trim())
          }
          onClick={() => void save()}
          className="rounded-md bg-brand px-4 py-2 text-on-brand disabled:opacity-50"
        >
          {t('Xác nhận quyết định', 'Confirm decision')}
        </button>
      </footer>
    </dialog>
  );
}
