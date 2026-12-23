import { ipcRenderer } from 'electron';
import type { Sessions } from './computer-pip';

window.addEventListener('DOMContentLoaded', () => {
  const el = (s: string) => document.querySelector<HTMLElement>(s)!;
  const video = document.querySelector('video')!;
  let id = '',
    started = 0,
    vi = false,
    compact = false;
  let timeout: ReturnType<typeof setTimeout>;
  const t = (vn: string, en: string) => (vi ? vn : en);
  const cmd = (action: string, session = id) =>
    ipcRenderer.send('pip:command', action, session);
  for (const action of ['toggle', 'hide', 'stop', 'revoke'])
    el('#' + action).onclick = () => cmd(action);
  const updateTime = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
    el('time').textContent = [Math.floor(seconds / 60), seconds % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  };
  setInterval(updateTime, 1000);
  let generation = 0;
  let active = false;
  const reset = (waiting = false) => {
    generation++;
    active = false;
    clearTimeout(timeout);
    video.hidden = el('#live').hidden = true;
    const previous = video.srcObject as MediaStream | null;
    video.srcObject = null;
    previous?.getTracks().forEach((track) => track.stop());
    el('#message').textContent = waiting
      ? t('Đang kết nối…', 'Connecting…')
      : t('Không có hình ảnh · Đang thử lại', 'Preview unavailable · Retrying');
  };
  window.addEventListener('pagehide', () => reset());
  ipcRenderer.on(
    'pip:source',
    async (_, session: string, source: string | null) => {
      if (session !== id || compact) return;
      if (!source || !/^window:[1-9]\d*:0$/.test(source)) return reset();
      clearTimeout(timeout);
      timeout = setTimeout(() => reset(), 2800);
      if (active) return;
      active = true;
      const request = ++generation;
      const deadline = setTimeout(() => {
        if (generation === request) reset();
      }, 6000);
      try {
        const constraints = {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: source,
            maxFrameRate: 8,
          },
        };
        const stream = await navigator.mediaDevices.getUserMedia({
          video: constraints as MediaTrackConstraints,
          audio: false,
        });
        if (request !== generation) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        track.onended = () => {
          if (request === generation) reset();
        };
        video.srcObject = stream;
        await video.play();
        if (request !== generation) return;
        el('#message').textContent = '';
        video.hidden = el('#live').hidden = false;
      } catch {
        if (request === generation) reset();
      } finally {
        clearTimeout(deadline);
      }
    }
  );
  ipcRenderer.on(
    'pip:state',
    (
      _,
      sessions: Sessions,
      selected: string,
      mini: boolean,
      locale: string
    ) => {
      vi = locale.startsWith('vi');
      document.documentElement.lang = vi ? 'vi' : 'en';
      const current = sessions.find((s) => s.id === selected)!;
      if (id !== selected || compact !== mini) reset(true);
      id = selected;
      compact = mini;
      started = current.started;
      updateTime();
      el('main').classList.toggle('compact', mini);
      el('section').hidden = mini;
      el('#icon').textContent =
        Array.from(current.name)[0]?.toUpperCase() || '•';
      el('#name').textContent = current.name;
      const role = (s: Sessions[number]) =>
        s.role === 'crew' ? 'Crew' : 'Captain';
      el('#role').textContent = role(current);
      const actions: Record<string, string> = {
        open: t('Đã kết nối', 'Connected'),
        snapshot: t('Đọc giao diện', 'Inspect interface'),
        screenshot: t('Chụp cửa sổ', 'Capture window'),
        press: t('Bấm', 'Press'),
        scroll: t('Cuộn', 'Scroll'),
        set_text: t('Nhập văn bản', 'Enter text'),
      };
      const action = actions[current.action];
      const mode = current.control
        ? t('Điều khiển nền', 'Background control')
        : t('Chỉ quan sát', 'Observe only');
      el('#status').textContent = mode + (mini ? ' · ' + action : '');
      el('#action').textContent =
        (current.busy
          ? t('Đang thực hiện · ', 'Running · ')
          : t('Gần nhất · ', 'Last · ')) + action;
      el('code').textContent = current.run;
      el('#live').textContent = t('TRỰC TIẾP', 'LIVE');
      el('#stop span').textContent = t('Dừng phiên', 'End session');
      el('#revoke span').textContent = t('Thu hồi', 'Revoke');
      el('#stop').title = t(
        'Đóng phiên, giữ quyền',
        'Close session, keep grant'
      );
      el('#revoke').title = t(
        'Dừng và thu hồi quyền này',
        'Stop and revoke this grant'
      );
      el('#toggle').title = mini
        ? t('Mở rộng', 'Expand')
        : t('Thu gọn', 'Collapse');
      el('#hide').title = t(
        'Ẩn · Mở lại từ menu HiveKanban',
        'Hide · Reopen from the HiveKanban menu'
      );
      for (const key of ['toggle', 'hide'])
        el('#' + key).setAttribute('aria-label', el('#' + key).title);
      const nav = el('nav');
      nav.hidden = sessions.length === 1;
      const key = sessions.map((s) => s.id).join(',') + selected;
      if (nav.dataset.key !== key) {
        nav.dataset.key = key;
        nav.replaceChildren(
          ...sessions.map((s) => {
            const btn = document.createElement('button');
            const title = document.createElement('span'),
              badge = document.createElement('em');
            title.textContent = s.name;
            badge.textContent = role(s);
            btn.append(title, badge);
            btn.title = s.name + ' · ' + s.run;
            btn.setAttribute('aria-pressed', String(s.id === id));
            btn.onclick = () => cmd('select', s.id);
            return btn;
          })
        );
        nav
          .querySelector('[aria-pressed=true]')
          ?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      }
    }
  );
});
