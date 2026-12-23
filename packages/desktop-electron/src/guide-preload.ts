import { ipcRenderer } from 'electron';
import type { GuideState } from './permission-guide';

window.addEventListener('DOMContentLoaded', () => {
  const el = (id: string) => document.getElementById(id)!;
  const send = (action: string) => ipcRenderer.send('guide:action', action);
  for (const id of ['capture', 'accessibility', 'close', 'finder', 'refresh'])
    el(id).onclick = () => send(id);
  el('tile').ondragstart = (e) => {
    e.preventDefault();
    send('drag');
  };
  el('tile').onclick = () => send('finder');
  document.onkeydown = (e) => {
    if (e.key === 'Escape') send('close');
  };
  let packaged = false;
  let feedbackUntil = 0;
  let lastKind = '';
  function render(s: GuideState) {
    const t = (vi: string, en: string) => (s.vi ? vi : en);
    document.documentElement.lang = s.vi ? 'vi' : 'en';
    const screen = s.kind === 'capture';
    const other = screen ? 'accessibility' : 'capture';
    const done = s[s.kind] && !s.error;
    const both = done && s[other] && !s.restart;
    if (lastKind !== s.kind) feedbackUntil = 0;
    lastKind = s.kind;
    if (s.checked) feedbackUntil = Date.now() + 4500;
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
            'Để thao tác trên cửa sổ đã chia sẻ, mở mục ',
            'To interact with the shared window, open '
          ) +
          s.accessPane +
          '.';
    el('hint').classList.toggle('ok', done && !s.restart);
    const restart = screen && s.restart && !s.error;
    const hint = s.error
      ? t(
          'Chưa kiểm tra được quyền. Hãy thử lại.',
          'Could not check access. Please try again.'
        )
      : restart
        ? t(
            'Mở lại HiveKanban để áp dụng quyền. Hãy lưu công việc trước khi thoát.',
            'Reopen HiveKanban to apply access. Save your work first.'
          )
        : both
          ? t(
              'Đã cấp cả hai quyền trên macOS.',
              'Both macOS permissions are granted.'
            )
          : done
            ? t(
                'Đã cấp quyền. Tiếp tục với ',
                'Access granted. Continue with '
              ) +
              labels[other] +
              '.'
            : Date.now() < feedbackUntil
              ? t(
                  'Chưa có quyền. Kiểm tra công tắc và mở lại ứng dụng nếu macOS yêu cầu.',
                  'Still waiting. Check the switch and reopen the app if macOS asks.'
                )
              : t(
                  'Kéo ứng dụng vào danh sách rồi bật công tắc. Nếu đã có tên, chỉ cần bật công tắc.',
                  'Drag the app into the list and turn it on. If already listed, just turn it on.'
                );
    if (el('hint').textContent !== hint) el('hint').textContent = hint;
    el('name').textContent = s.name;
    el('drag').textContent = t(
      'Kéo sang Cài đặt hệ thống',
      'Drag to System Settings'
    );
    el('tile').hidden = done;
    el('next').hidden = !done;
    el('next').textContent =
      both || (restart && !packaged)
        ? t('Đóng', 'Close')
        : restart
          ? t('Khởi động lại HiveKanban', 'Restart HiveKanban')
          : t('Tiếp tục với ', 'Continue with ') + labels[other];
    el('next').onclick = () =>
      send(
        both || (restart && !packaged) ? 'close' : restart ? 'restart' : other
      );
    el('finder').textContent = t('Hiện trong Finder', 'Show in Finder');
    el('refresh').textContent = t('Kiểm tra lại', 'Check again');
  }
  ipcRenderer.on(
    'guide:init',
    (_, icon: string, isPackaged: boolean, state: GuideState) => {
      packaged = isPackaged;
      for (const id of ['brand', 'icon']) el(id).setAttribute('src', icon);
      render(state);
    }
  );
  ipcRenderer.on('guide:state', (_, state: GuideState) => render(state));
});
