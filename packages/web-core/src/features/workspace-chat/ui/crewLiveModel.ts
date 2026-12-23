export function boundPosition(
  p: { width: number; left: number; top: number },
  w: number,
  h: number
) {
  const width = Math.max(
    1,
    Math.min(720, w - 12, (h - 84) * 1.6, Math.max(270, p.width))
  );
  return {
    width,
    left: Math.max(6, Math.min(p.left, w - width - 6)),
    top: Math.max(6, Math.min(p.top, h - width / 1.6 - 78)),
  };
}
const actions: Record<string, string> = {
  open: 'Mở trang',
  switch_tab: 'Chuyển tab',
  Click: 'Nhấp chuột',
  Type: 'Nhập văn bản',
  Hover: 'Trỏ chuột',
  Scroll: 'Cuộn trang',
  Move: 'Di chuyển chuột',
  Drag: 'Kéo',
  Touch: 'Chạm',
  Pinch: 'Thu phóng',
  Swipe: 'Vuốt',
  snapshot: 'Đọc giao diện',
  screenshot: 'Chụp màn hình',
  input: 'Thao tác',
  resize: 'Đổi kích thước',
  console: 'Kiểm tra Console',
  network: 'Kiểm tra mạng',
  eval: 'Kiểm tra trang',
  zoom: 'Thu phóng',
  diagnostic: 'Chẩn đoán',
};
export function actionLabel(action: string) {
  return actions[action] ?? 'Quan sát trang';
}

export function pipWaiting(last: number, now: number) {
  return now - last >= 6500;
}

export function frameDelay(mode: 'pip' | 'dock' | 'full', waiting: boolean) {
  return mode === 'pip' && waiting ? 2000 : 250;
}
