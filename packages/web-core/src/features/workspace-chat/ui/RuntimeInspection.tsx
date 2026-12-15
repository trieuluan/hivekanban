import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Finding } from '@/shared/lib/captainDecision';

export function inspectionRequest(f: Finding, remember: string) {
  if (
    !f.inspection_plan ||
    !f.can_inspect ||
    !f.grant_once ||
    f.paused ||
    f.phase ||
    f.retry_at
  )
    return null;
  return { code: f.code, version: f.version, action: 'inspect', remember };
}

export function inspectionLabel(f: Finding, vi: boolean) {
  const t = (v: string, e: string) => (vi ? v : e);
  if (f.inspection_plan?.type === 'catalog')
    return t(
      'Đọc cấu trúc PostgreSQL · Chờ duyệt',
      'Read PostgreSQL schema · Awaiting approval'
    );
  if (f.action_missing)
    return t(
      'Đã nhắc hai lần · Chưa có kết quả',
      'Two notices · No recorded action'
    );
  if (f.inspection_plan)
    return t(
      'Captain đã đề xuất kiểm tra · Chờ duyệt',
      'Inspection proposed · Awaiting approval'
    );
  switch (f.inspection?.state) {
    case 'running':
      return t('Đang kiểm tra môi trường', 'Inspecting runtime');
    case 'interrupted':
      return t('Kiểm tra bị gián đoạn', 'Inspection interrupted');
    case 'observed':
      if (f.inspection_reason === 'TARGET_CHANGED')
        return t('Môi trường đã thay đổi', 'Runtime changed');
      if (f.inspection_reason === 'EVIDENCE_EXPIRED')
        return t('Kết quả đã hết hạn', 'Observation expired');
      return t(
        'Đã có số liệu · Chờ xác minh',
        'Observations ready · Awaiting verification'
      );
    case 'failed':
      return t(
        'Kiểm tra không đạt · Xem chi tiết',
        'Inspection failed · See details'
      );
    default:
      if (f.runtime_profile?.state === 'identified')
        return t(
          'Đã nhận diện dịch vụ · Chờ xác minh',
          'Service identified · Verification pending'
        );
      if (f.runtime_profile?.state === 'docker_unavailable')
        return t('Chưa truy cập được Docker local', 'Local Docker unavailable');
      if (f.runtime_profile?.state.startsWith('ambiguous'))
        return t(
          'Chưa xác định được môi trường duy nhất',
          'Multiple or missing targets'
        );
      return null;
  }
}

export function RuntimeInspection({
  id,
  f,
  vi,
  stale,
  close,
  manage,
}: {
  id: string;
  f: Finding;
  vi: boolean;
  stale: boolean;
  close: () => void;
  manage: () => void;
}) {
  const t = (vn: string, en: string) => (vi ? vn : en);
  const [remember, save] = useState('once');
  const [busy, spin] = useState(false);
  const [error, fail] = useState('');
  const client = useQueryClient();
  const request = inspectionRequest(f, remember);
  const style =
    'block mt-1 w-full rounded-md border border-border bg-primary p-2 text-normal';
  async function submit(remind = false) {
    if ((!request && !remind) || busy || stale || id !== f.grant_session)
      return;
    spin(true);
    fail('');
    try {
      const response = await fetch(
        '/api/sessions/' +
          encodeURIComponent(id) +
          '/remediation/' +
          (remind ? 'remind' : 'owner-inspection'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            remind ? { code: f.code, version: f.version } : request
          ),
        }
      );
      const result = await response.json();
      if (!response.ok || !result.success)
        throw new Error(
          result.message || t('Cần làm mới trạng thái', 'Refresh required')
        );
      close();
    } catch (e) {
      fail(
        e instanceof Error
          ? e.message
          : t('Kiểm tra lại trạng thái', 'Refresh status')
      );
    } finally {
      spin(false);
      for (const key of [
        'remediation-activity',
        'captain-decisions',
        'session-context',
      ])
        void client.invalidateQueries({ queryKey: [key] });
    }
  }
  return (
    <div className="min-h-0 space-y-3 overflow-y-auto px-5 py-4 text-xs">
      <p className="break-words rounded-md border border-border p-3">
        {f.decision}
      </p>
      {f.runtime_profile && (
        <div className="space-y-1 break-words rounded-md bg-secondary p-3">
          <strong>
            {f.runtime_profile.service ??
              t('Môi trường local', 'Local environment')}
          </strong>
          {' · '}
          {new Date(f.runtime_profile.observed_at * 1000).toLocaleString()}
          {f.runtime_profile.runtime_revision && (
            <p>
              Runtime{' '}
              <code>{f.runtime_profile.runtime_revision.slice(0, 8)}</code> ·
              Checkout{' '}
              <code>{f.runtime_profile.checkout_revision?.slice(0, 8)}</code>
            </p>
          )}
          {f.runtime_profile.database && (
            <p className="text-warning">
              {f.runtime_profile.database.service ?? 'PostgreSQL'} ·{' '}
              {t('Ứng viên từ Docker', 'Docker candidate')}
            </p>
          )}
          {f.runtime_profile.related?.map((link) => (
            <p key={link.card}>
              {link.card} ·{' '}
              {link.observed_image
                ? t('Trùng image đã kiểm tra', 'Matching inspected image')
                : link.terminal
                  ? t('Đã kết thúc', 'Closed')
                  : t('Thẻ liên quan', 'Related card')}
            </p>
          ))}
        </div>
      )}
      {f.inspection_history?.map((entry) => (
        <details key={entry.id} className="break-words text-sm">
          <summary className="cursor-pointer">
            {entry.recipe?.type ??
              t('Kiểm tra trước đây', 'Previous inspection')}{' '}
            ·{' '}
            {entry.reason === 'TARGET_CHANGED'
              ? t('Mục tiêu đã đổi', 'Target changed')
              : entry.reason === 'HISTORICAL'
                ? t('Lịch sử', 'History')
                : entry.reason === 'EVIDENCE_EXPIRED' ||
                    entry.expires * 1000 <= Date.now()
                  ? t('Đã hết hạn', 'Expired')
                  : t('Hết hạn lúc', 'Expires at')}{' '}
            {new Date(entry.expires * 1000).toLocaleString()}
          </summary>
          <pre className="whitespace-pre-wrap break-all">
            {JSON.stringify(
              { ...entry.recipe, facts: entry.data?.facts },
              null,
              2
            )}
          </pre>
        </details>
      ))}
      {f.inspection && (
        <div
          role="status"
          className="space-y-1 break-words rounded-md bg-secondary p-3"
        >
          <strong>{inspectionLabel(f, vi)}</strong>
          <p>
            {new Date(f.inspection.started * 1000).toLocaleString()} ·{' '}
            {f.inspection.id.slice(0, 10)}
          </p>
          {f.inspection.state === 'failed' && (
            <p>
              {f.inspection.data?.error} ·{' '}
              {t(
                'Kiểm tra Docker local, ID, cổng và kết nối DB. Không tự chạy lại.',
                'Check local Docker, IDs, ports or database connectivity. No automatic retries.'
              )}
            </p>
          )}
          {f.inspection.data?.facts && !f.inspection_history?.length && (
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(f.inspection.data.facts, null, 2)}
            </pre>
          )}
        </div>
      )}
      {stale && (
        <p role="alert">
          {t(
            'Trạng thái đã đổi. Đóng và mở lại thẻ.',
            'State changed. Reopen this card.'
          )}
        </p>
      )}
      {f.action_missing && !f.local_stopped && (
        <button
          className="text-brand underline"
          type="button"
          disabled={busy || stale}
          onClick={() => void submit(true)}
        >
          {t(
            'Nhắc Captain xử lý lượt hiện tại',
            'Remind Captain about this turn'
          )}
        </button>
      )}
      {f.can_inspect &&
        !f.inspection_plan &&
        !f.inspection &&
        !f.inspection_history?.length &&
        f.runtime_profile?.state !== 'identified' && (
          <p>
            {t(
              'Captain cần xác định đúng môi trường trước khi kiểm tra.',
              'Captain needs to identify the environment before inspection.'
            )}
          </p>
        )}
      {f.can_inspect && f.inspection_plan && (
        <fieldset className="space-y-3" disabled={busy || stale}>
          <p>
            {f.inspection_plan.type === 'catalog'
              ? t(
                  'Xác minh kết nối runner, đọc phiên bản Alembic và cấu trúc các bảng bên dưới. Chỉ đọc và rollback. Không đọc bản ghi nghiệp vụ.',
                  'Verify runner connection and read Alembic revision and schema for the listed tables in read-only transactions with rollback. No business rows.'
                )
              : f.inspection_plan.type === 'postgres'
                ? t(
                    'Đếm kết nối bằng psql trong container PostgreSQL qua socket local, chỉ đọc và rollback.',
                    'Count connections via psql in the PostgreSQL container using a local socket, read only with rollback.'
                  )
                : f.inspection_plan.type === 'image'
                  ? t(
                      'Kiểm tra image, giữ rồi nhả cổng localhost. Không khởi chạy image.',
                      'Check the image and briefly bind localhost ports without launching the image.'
                    )
                  : t(
                      'Chỉ đọc thông tin container.',
                      'Read container metadata only.'
                    )}
          </p>
          <pre className="whitespace-pre-wrap break-all">
            {JSON.stringify(f.inspection_plan, null, 2)}
          </pre>
          <label className="block">
            {t(
              'Quyền kiểm tra · lưu tối đa 24 giờ',
              'Inspection permission · save for up to 24 hours'
            )}
            <select
              className={style}
              value={remember}
              onChange={(e) => save(e.target.value)}
            >
              <option value="once">{t('Chỉ lần này', 'Once')}</option>
              <option value="session">
                {t('Phiên Crew này', 'This Crew session')}
              </option>
              <option value="issue">{t('Thẻ này', 'This card')}</option>
              <option value="project">{t('Dự án này', 'This project')}</option>
            </select>
          </label>
          {remember !== 'once' && (
            <p className="text-warning">
              {f.inspection_plan.type === 'catalog'
                ? t(
                    'Cho phép đọc lại các bảng đã chọn trong 24 giờ với đúng cặp container này và phạm vi đã chọn, kể cả khi nội dung quyết định thay đổi. Thu hồi trong Cài đặt Captain.',
                    'Allow schema reads on these tables and this container pair within the selected scope for 24 hours, even across different decisions. Revoke in Captain settings.'
                  )
                : t(
                    'Tự kiểm tra một lần cho mỗi phê duyệt mới trùng mã lỗi và phạm vi, với đúng các đích trên. Không tự cấp quyền chạy Crew.',
                    'One automatic check per future approval with the same code, scope and pinned targets. No Crew grant.'
                  )}
            </p>
          )}
          <button
            type="button"
            disabled={!request || busy || stale}
            className="rounded-md bg-brand px-3 py-2 font-medium text-on-brand disabled:opacity-50"
            onClick={() => void submit()}
          >
            {busy
              ? t('Đang xử lý…', 'Working…')
              : t('Duyệt kiểm tra local', 'Approve local inspection')}
          </button>
        </fieldset>
      )}
      {error && (
        <p className="text-warning" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-between border-t border-border pt-3">
        <button type="button" disabled={busy} onClick={close}>
          {t('Đóng', 'Close')}
        </button>
        <button
          type="button"
          disabled={busy || stale}
          className="text-brand"
          onClick={manage}
        >
          {t('Quản lý lượt thực thi', 'Manage execution')}
        </button>
      </div>
    </div>
  );
}
