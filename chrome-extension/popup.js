const $ = (id) => document.getElementById(id);
const el = (parent, tag, text, cls = '') => {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = cls;
  parent.append(n);
  return n;
};
let version = 0;
async function update(m = { action: 'status' }) {
  const v = ++version;
  try {
    const s = await chrome.runtime.sendMessage(m);
    if (v !== version) return;
    $('error').textContent = s.error || '';
    if (!s.tabs) return;
    $('pair').hidden = s.paired;
    $('disconnect').hidden = !s.paired;
    $('state').textContent = s.online
      ? '● Đã kết nối'
      : s.paired
        ? 'Đang kết nối…'
        : 'Chưa ghép nối';
    $('state').classList.toggle('on', s.online);
    $('empty').hidden = !s.online || s.requests.length + s.tabs.length > 0;
    $('sessions').replaceChildren();
    $('pending').replaceChildren();
    if (s.requests.length) el($('pending'), 'h2', 'Chờ bạn duyệt');
    for (const r of s.requests) {
      const a = el($('pending'), 'article', '', 'pending');
      el(a, 'strong', r.label);
      el(a, 'p', 'Workspace ' + r.workspace);
      el(a, 'p', r.origin, 'site');
      el(
        a,
        'p',
        'Agent muốn thực hiện “' +
          r.description +
          '”. Chỉ xác nhận nếu bạn đã kiểm tra tác động.'
      );
      el(a, 'button', 'Từ chối').onclick = () =>
        update({ action: 'deny', id: r.id });
      el(a, 'button', 'Xác nhận lần này', 'primary').onclick = () =>
        update({ action: 'allow', id: r.id });
    }
    if (s.tabs.length) el($('sessions'), 'h2', 'Tab của agent');
    for (const t of s.tabs) {
      const a = el($('sessions'), 'article', '');
      el(a, 'strong', t.label + ' · Tab ' + t.handle.slice(0, 4));
      el(
        a,
        'p',
        t.origin +
          ' · ' +
          (t.paused ? 'Tạm dừng' : t.control ? 'Điều khiển' : 'Chỉ đọc')
      );
      const button = (title, action) => {
        el(a, 'button', title).onclick = () =>
          update({ action, handle: t.handle });
      };
      button(t.paused ? 'Tiếp tục' : 'Tạm dừng', t.paused ? 'resume' : 'pause');
      button(t.keep ? 'Tự đóng khi xong' : 'Giữ khi xong', 'keep');
      button('Tiếp quản', 'release');
    }
  } catch (e) {
    $('error').textContent = e.message;
  }
}
$('pair').onsubmit = (e) => {
  e.preventDefault();
  const code = $('code').value.trim();
  $('code').value = '';
  void update({ action: 'pair', code });
};
$('disconnect').onclick = () => update({ action: 'disconnect' });
chrome.runtime.onMessage.addListener((m) => {
  if (m.changed) void update();
});
void update();
