import { getDesktopBridge } from '@/shared/lib/platform';
import { useEffect, useState } from 'react';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';

export default function Launcher({
  projectId,
  demo,
}: {
  projectId?: string;
  demo: boolean;
}) {
  const [message, setMessage] = useState('Đang mở HiveWorld…');
  const nav = useAppNavigation();
  const target = new URL('/operations/orbit', 'http://127.0.0.1:3198');
  if (projectId) target.searchParams.set('id', projectId);
  if (demo) target.searchParams.set('run', 'demo');
  const route = target.pathname + target.search;
  const open = getDesktopBridge()?.openHiveWorld;
  useEffect(() => {
    if (!open) {
      setMessage('Mở HiveWorld từ máy đang chạy HiveDeck.');
      return;
    }
    let active = true;
    open(route)
      .then(() => {
        if (active) setMessage('HiveWorld đang chạy trong cửa sổ riêng.');
      })
      .catch(() => {
        if (active)
          setMessage(
            'Không tìm thấy bản HiveWorld tương thích. Hãy kiểm tra thư mục release.'
          );
      });
    return () => {
      active = false;
    };
  }, [route, open]);
  return (
    <main className="new-design flex h-full flex-col items-center justify-center gap-4 bg-primary text-normal">
      <h1 className="text-xl font-semibold text-high">HiveWorld</h1>
      <p role="status">{message}</p>
      {open ? (
        <button
          className="text-brand"
          onClick={() =>
            open(route).catch(() => setMessage('Chưa mở được HiveWorld.'))
          }
        >
          Mở HiveWorld
        </button>
      ) : (
        <a
          className="text-brand"
          href={target.href}
          target="_blank"
          rel="noreferrer"
        >
          Mở HiveWorld trên máy này ↗
        </a>
      )}
      <button onClick={() => nav.goToRoot()}>Về HiveDeck</button>
    </main>
  );
}
