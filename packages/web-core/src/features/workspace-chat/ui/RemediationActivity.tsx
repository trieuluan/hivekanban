import type { RemediationStatus } from './contextActions';
import type { Finding } from '@/shared/lib/captainDecision';
import { useTranslation } from 'react-i18next';
export const ownerPaused = (f: Finding) => f.paused;
export function RemediationActivity({
  state,
}: {
  state: RemediationStatus;
  id: string;
}) {
  const vi = useTranslation().i18n.language.startsWith('vi');
  return (
    <div className="space-y-2 px-2 py-1 text-xs">
      {state.held && (
        <p className="text-brand">
          {vi
            ? 'Đang tạm dừng. Xem yêu cầu trong phần quản lý Captain hoặc thẻ kế hoạch.'
            : 'Paused. Check Captain management or the plan card.'}
        </p>
      )}
      {state.planning && <p>{vi ? 'Đang lập kế hoạch' : 'Planning'}</p>}
      {state.items.map((f) => (
        <p key={f.code}>
          <strong>{f.code}</strong> {f.evidence}
        </p>
      ))}
      {state.evidence?.map((e) => (
        <p key={e.run}>
          <strong>{vi ? 'Lịch sử kiểm tra' : 'Past check'}</strong> ·{' '}
          <code>{e.revision.slice(0, 10)}</code> · {e.result} ·{' '}
          {new Date(e.recorded_at * 1000).toLocaleString()}
        </p>
      ))}
    </div>
  );
}
