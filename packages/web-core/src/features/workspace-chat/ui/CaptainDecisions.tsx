import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCaptainInbox } from '@/shared/hooks/useCaptainInbox';
import { useDecisionEvents } from './useRemediationActivity';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

export function CaptainDecisions({ id }: { id: string; management?: boolean }) {
  const vi = useTranslation().i18n.language.startsWith('vi');
  const { data, refetch } = useCaptainInbox(id);
  useDecisionEvents(id, true);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  if (!data?.length) return null;
  return (
    <div className="space-y-2 rounded border border-border p-2 text-sm">
      {data.map((row) => (
        <div key={row.id}>
          <strong>{row.simple_id}</strong> ·{' '}
          {row.finding.reason === 'owner_pause'
            ? vi
              ? 'Owner đã tạm dừng'
              : 'Paused by owner'
            : vi
              ? 'Phạm vi cũ đã hết hiệu lực'
              : 'Previous assignment retired'}
          <p>
            {vi
              ? 'Bỏ tạm dừng cho phép Captain tiếp tục theo quyền của profile hiện tại.'
              : 'Releasing allows Captain to continue with the current profile permissions.'}
          </p>
          <button
            disabled={!!pending}
            className="text-brand"
            onClick={async () => {
              setPending(row.id);
              setError('');
              try {
                const r = await makeLocalApiRequest(
                  '/api/sessions/' +
                    encodeURIComponent(id) +
                    '/execution-holds/release',
                  {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ issue: row.issue, id: row.id }),
                  }
                );
                if (!r.ok || !(await r.json()).success) throw Error();
              } catch {
                setError(
                  vi
                    ? 'Không thể cập nhật. Kiểm tra lại trạng thái thẻ.'
                    : 'Could not update. Check the current card.'
                );
              } finally {
                await refetch();
                setPending('');
              }
            }}
          >
            {vi ? 'Bỏ tạm dừng' : 'Release hold'}
          </button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
