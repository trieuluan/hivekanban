import { ipcRenderer } from 'electron';
import type { GuideState } from './permission-guide';

window.addEventListener('DOMContentLoaded', () => {
  const el = (id: string) => document.getElementById(id)!;
  const send = (action: string) => ipcRenderer.send('guide:action', action);
  for (const id of [
    'capture',
    'accessibility',
    'close',
    'request',
    'copy',
    'finder',
    'refresh',
  ])
    el(id).onclick = () => send(id);
  document.onkeydown = (e) => {
    if (e.key === 'Escape') send('close');
  };
  let copied = false;
  let latest: GuideState | undefined;
  let reset: ReturnType<typeof setTimeout>;
  ipcRenderer.on('guide:copied', () => {
    copied = true;
    if (latest) render(latest);
    clearTimeout(reset);
    reset = setTimeout(() => {
      copied = false;
      if (latest) render(latest);
    }, 2000);
  });
  function render(s: GuideState) {
    latest = s;
    const t = (vi: string, en: string) => (s.vi ? vi : en);
    document.documentElement.lang = s.vi ? 'vi' : 'en';
    const screen = s.kind === 'capture';
    const override =
      !screen && s.accessPane === 'System & App Protection Override';
    const both = s.capture && s.accessibility && !s.error;
    const labels = {
      capture: t('Ghi màn hình', 'Screen Recording'),
      accessibility: t('Trợ năng', 'Accessibility'),
    };
    el('pin').textContent = t('Luôn nổi', 'Always on top');
    el('close').ariaLabel = t('Đóng', 'Close');
    for (const k of ['capture', 'accessibility'] as const) {
      el(k).textContent =
        (s[k] ? '✓ ' : k === 'capture' ? '1. ' : '2. ') + labels[k];
      el(k).classList.toggle('done', s[k]);
      el(k).setAttribute('aria-pressed', String(s.kind === k));
    }
    el('progress').textContent =
      String(Number(s.capture) + Number(s.accessibility)) + t('/2 quyền', '/2');
    document.querySelector('h1')!.textContent = both
      ? t('Computer Use đã sẵn sàng', 'Computer Use is ready')
      : t('Cấp quyền ', 'Allow ') + labels[s.kind];
    el('description').textContent = both
      ? t(
          'Bạn có thể quay lại chat để bắt đầu.',
          'Return to chat to get started.'
        )
      : screen
        ? t(
            'Cho phép HiveKanban xem cửa sổ bạn chia sẻ với agent.',
            'Let HiveKanban see the window you share with the agent.'
          )
        : t(
            'Cho phép điều khiển mọi ứng dụng trên Mac trong ',
            'Allow control of all apps on your Mac in '
          ) +
          s.accessPane +
          '.';
    el('hint').classList.toggle('ok', both);
    let hint: string;
    if (s.error) {
      hint = t(
        'Không kiểm tra được quyền. Bấm Kiểm tra lại.',
        'Could not check access. Click Check again.'
      );
    } else if (both) {
      hint = t(
        'Đã cấp cả hai quyền. Cửa sổ sẽ tự đóng.',
        'Both permissions granted. This window will close.'
      );
    } else if (s[s.kind]) {
      hint = t(
        'Đã cấp quyền. Chọn bước còn lại ở trên.',
        'Access granted. Select the other step above.'
      );
    } else if (screen) {
      hint = s.requesting
        ? t('Đang chờ macOS…', 'Waiting for macOS…')
        : s.requested
          ? t(
              'Bật ứng dụng bên dưới trong Screen & System Audio Recording. Nếu thiếu, bấm + rồi dùng ⌘⇧G để dán đường dẫn.',
              'Enable the app below in Screen & System Audio Recording. If missing, click + and use ⌘⇧G to paste its path.'
            )
          : t(
              'Bấm Yêu cầu cấp quyền, sau đó xác nhận trong macOS.',
              'Click Request access, then confirm in macOS.'
            );
    } else {
      hint =
        t(
          '1. Bấm + → Choose App… rồi nhấn ⌘⇧G.\n2. Sao chép đường dẫn bên dưới, dán bằng ⌘V rồi nhấn Return.\n3. ',
          '1. Click + → Choose App… and press ⌘⇧G.\n2. Copy the path below, paste with ⌘V and press Return.\n3. '
        ) +
        (override
          ? t(
              'Chọn Override System Protections. Nếu đã cấp riêng từng app, bấm − để gỡ mục cũ rồi thêm lại.',
              'Select Override System Protections. For existing per-app access, remove the old entry with − and add it again.'
            )
          : t(
              'Chọn ứng dụng rồi bật công tắc.',
              'Select the app and turn it on.'
            ));
    }
    if (s.signatureChanged && !s[s.kind] && !s.error)
      hint = t('Chữ ký đã thay đổi. ', 'Signature changed. ') + hint;
    if (el('hint').textContent !== hint) el('hint').textContent = hint;
    el('helper').hidden = both;
    el('name').textContent = s.name;
    el('copy').textContent = copied
      ? t('Đã sao chép', 'Copied')
      : t('Sao chép đường dẫn', 'Copy path');
    el('request').hidden = both || (screen && s.capture);
    (el('request') as HTMLButtonElement).disabled = !!s.requesting;
    el('request').textContent =
      screen && !s.requested
        ? s.requesting
          ? t('Đang chờ…', 'Waiting…')
          : t('Yêu cầu cấp quyền', 'Request access')
        : t('Mở cài đặt', 'Open Settings');
    el('finder').textContent = t('Hiện trong Finder', 'Show in Finder');
    el('refresh').textContent = t('Kiểm tra lại', 'Check again');
  }
  ipcRenderer.on('guide:init', (_, icon: string, state: GuideState) => {
    for (const id of ['brand', 'icon']) el(id).setAttribute('src', icon);
    render(state);
  });
  ipcRenderer.on('guide:state', (_, state: GuideState) => render(state));
});
