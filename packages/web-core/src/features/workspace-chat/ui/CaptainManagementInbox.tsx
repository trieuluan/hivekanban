import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { sessionsApi } from '@/shared/lib/api';
import { useHostId } from '@/shared/providers/HostIdProvider';
import { workspaceSessionKeys } from '@/shared/hooks/workspaceSessionKeys';
import { CaptainDecisions } from './CaptainDecisions';

export function CaptainManagementInbox({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const { i18n } = useTranslation();
  const vi = (i18n.resolvedLanguage ?? i18n.language).startsWith('vi');
  const hostId = useHostId();
  const sessions = useQuery({
    queryKey: workspaceSessionKeys.byWorkspace(workspaceId, hostId),
    queryFn: () => sessionsApi.getByWorkspace(workspaceId),
    retry: false,
  });
  if (sessions.isError)
    return (
      <button
        type="button"
        className="text-xs text-warning"
        onClick={() => void sessions.refetch()}
      >
        {vi
          ? 'Không tải được phiên Captain. Thử lại'
          : 'Could not load Captain sessions. Retry'}
      </button>
    );
  if (sessions.isPending)
    return (
      <p role="status" className="text-xs text-low">
        {vi ? 'Đang tải phiên Captain…' : 'Loading Captain sessions…'}
      </p>
    );
  // The project inbox is shared across Captain sessions, newest first.
  const id = sessions.data[0]?.id;
  return id ? <CaptainDecisions key={id} id={id} management /> : null;
}
