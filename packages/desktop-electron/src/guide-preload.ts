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
    'finder',
    'refresh',
  ])
    el(id).onclick = () => send(id);
  el('tile').ondragstart = (e) => {
    e.preventDefault();
    send('drag');
  };
  el('tile').onclick = () => send('finder');
  document.onkeydown = (e) => {
    if (e.key === 'Escape') send('close');
  };
  let feedbackUntil = 0;
  let lastKind = '';
  function render(s: GuideState) {
    const t = (vi: string, en: string) => (s.vi ? vi : en);
    document.documentElement.lang = s.vi ? 'vi' : 'en';
    const screen = s.kind === 'capture';
    const perApp = s.accessPane === 'System & App Protection Override';
    const other = screen ? 'accessibility' : 'capture';
    const done = s[s.kind] && !s.error;
    const both = done && s[other];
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
    document.querySelector('h1')!.textContent =
      both && perApp
        ? t('Quyền theo ứng dụng', 'Per-app access')
        : both
          ? t('Computer Use đã sẵn sàng', 'Computer Use is ready')
          : t('Cấp quyền ', 'Allow ') + labels[s.kind];
    el('description').textContent =
      both && perApp
        ? t(
            'Với Ask First, Allow Until Tomorrow chỉ cấp quyền đến ngày mai.',
            'With Ask First, Allow Until Tomorrow only grants temporary access.'
          )
        : both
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
    el('hint').classList.toggle('ok', done);
    const hint = s.error
      ? t(
          'Chưa kiểm tra được quyền. Hãy thử lại.',
          'Could not check access. Please try again.'
        )
      : s.signatureChanged && !done
        ? t(
            'Chữ ký đã thay đổi. Dùng “Hiện trong Finder” để chọn lại đúng ứng dụng trong Cài đặt.',
            'Signature changed. Use “Show in Finder” to select the current app in Settings.'
          )
        : perApp && !screen
          ? done
            ? t(
                'Để thêm ứng dụng, mở phần thông tin của ',
                'To add apps, open the details for '
              ) +
              s.name +
              t(' trong Cài đặt hệ thống.', ' in System Settings.')
            : t(
                'Bấm “Yêu cầu macOS”, rồi chọn + → Recently Requested → ',
                'Click “Ask macOS”, then + → Recently Requested → '
              ) +
              s.name.replace(/\.app$/, '') +
              t(
                ' → Choose Apps. Thêm ứng dụng cần dùng rồi bấm Done.',
                ' → Choose Apps. Add the target app and click Done.'
              )
          : both && perApp
            ? t(
                'Trợ năng tùy từng ứng dụng. Chọn Trợ năng để quản lý.',
                'Access depends on the app. Select Accessibility to manage apps.'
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
                      'Chưa có quyền. Nếu thiếu ứng dụng, chọn “Hiện trong Finder”, nhấn + trong Cài đặt rồi chọn đúng tệp .app.',
                      'If missing, use “Show in Finder”, click + in System Settings, then select that .app.'
                    )
                  : t(
                      'Chọn “Yêu cầu macOS” hoặc kéo ứng dụng vào danh sách. Bật đúng ứng dụng bên dưới.',
                      'Choose “Ask macOS” or drag the app into the list. Turn on the app shown below.'
                    );
    if (el('hint').textContent !== hint) el('hint').textContent = hint;
    el('name').textContent = s.name;
    el('drag').textContent = t(
      'Kéo sang Cài đặt hệ thống',
      'Drag to System Settings'
    );
    el('tile').hidden = done || (perApp && !screen);
    el('next').hidden = !done;
    el('next').textContent = both
      ? t('Đóng', 'Close')
      : t('Tiếp tục với ', 'Continue with ') + labels[other];
    el('next').onclick = () => send(both ? 'close' : other);
    el('request').hidden = done;
    el('request').textContent = t('Yêu cầu macOS', 'Ask macOS');
    el('finder').textContent = t('Hiện trong Finder', 'Show in Finder');
    el('refresh').textContent = t('Kiểm tra lại', 'Check again');
  }
  ipcRenderer.on('guide:init', (_, icon: string, state: GuideState) => {
    for (const id of ['brand', 'icon']) el(id).setAttribute('src', icon);
    render(state);
  });
  ipcRenderer.on('guide:state', (_, state: GuideState) => render(state));
});
