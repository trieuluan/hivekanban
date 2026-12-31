import { interact } from './interact.js';

const { tabs, tabGroups, storage, runtime, action } = chrome;
let ws,
  online = false,
  heartbeat,
  retry,
  pairing,
  error = '';
let owned = {};
const pending = new Map();
const ready = (async () => {
  await storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  pairing = (await storage.local.get('pairing')).pairing;
  owned = (await storage.session.get('owned')).owned || {};
  await storage.session.remove(['pairing', 'grants']);
})();
const rows = () => Object.values(owned);
const label = (r) =>
  'HiveDeck · ' +
  (r.role === 'captain' ? 'Captain' : 'Crew') +
  ' · ' +
  r.execution.slice(0, 8);
const notify = () => {
  action.setBadgeBackgroundColor({ color: '#bf510b' });
  action.setBadgeText({
    text: pending.size ? String(pending.size) : online ? 'ON' : '',
  });
  runtime.sendMessage({ changed: true }).catch(() => {});
};
async function save() {
  await storage.session.set({ owned });
  notify();
}
function send(data) {
  if (online && ws?.readyState === WebSocket.OPEN)
    ws.send(JSON.stringify(data));
}
function cancel(id) {
  const p = pending.get(id);
  if (p) {
    pending.delete(id);
    clearTimeout(p.timer);
    p.reject(Error('Approval cancelled or expired'));
    notify();
  }
}
function validUrl(raw) {
  const url = new URL(raw);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw Error('Only HTTP(S) without credentials');
  return url;
}
function confirmClick(req, t, description) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => cancel(req.id), 95000);
    pending.set(req.id, {
      req,
      handle: t.handle,
      origin: t.origin,
      description,
      timer,
      resolve,
      reject,
    });
    notify();
  });
}
function cancelTab(handle) {
  for (const [id, p] of pending) if (p.handle === handle) cancel(id);
}
async function verified(t) {
  if (!t || owned[t.handle] !== t) throw Error('Not an owned tab');
  const tab = await tabs.get(t.id);
  if (
    tab.groupId !== t.group ||
    tab.windowId !== t.window ||
    tab.pinned ||
    tab.incognito ||
    owned[t.handle] !== t
  )
    throw Error('Tab moved or released');
  if (t.paused || tab.active)
    throw Error('Owner takeover. Wait for explicit resume.');
  return tab;
}
async function close(t) {
  await verified(t);
  await tabs.remove(t.id);
  delete owned[t.handle];
  await save();
}
async function end(execution) {
  for (const [id, p] of pending) if (p.req.execution === execution) cancel(id);

  for (const t of rows().filter((t) => t.execution === execution)) {
    if (!t.keep && !t.paused) await close(t).catch(() => {});
    delete owned[t.handle];
  }
  await save();
}
const live = new Set();
async function execute(req, source) {
  const { params: p, execution, role } = req;
  const check = () => {
    if (ws !== source || !online || !live.has(execution))
      throw Error('Disconnected or ended');
  };
  const mine = () => rows().filter((t) => t.execution === execution);
  if (p.op === 'list')
    return mine().map(({ handle, origin, paused, control, keep }) => ({
      tab: handle,
      origin,
      paused,
      control,
      keep,
    }));
  if (p.op === 'open') {
    const url = validUrl(p.url);
    if (mine().length >= 12) throw Error('Tab limit reached');
    if (
      !(await chrome.permissions.contains({
        origins: [url.protocol + '//' + url.hostname + '/*'],
      }))
    )
      throw Error(
        'Chrome has restricted this site. Respect the owner’s site access settings.'
      );
    check();
    const existing = mine()[0];
    const win =
      existing?.window ??
      (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
    if ((await chrome.windows.get(win)).incognito)
      throw Error('Private windows excluded');
    check();
    const tab = await tabs.create({
      windowId: win,
      active: false,
      url: 'about:blank',
    });
    const handle = crypto.randomUUID();
    let group,
      registered = false;
    try {
      check();
      group = await tabs.group({
        tabIds: [tab.id],
        ...(existing ? { groupId: existing.group } : {}),
      });
      if (!existing)
        await tabGroups.update(group, {
          title: label(req),
          color:
            role === 'captain'
              ? 'orange'
              : ['blue', 'green', 'purple', 'cyan'][
                  parseInt(execution.slice(0, 2), 16) % 4
                ],
        });
      check();
      registered = true;
      const t = (owned[handle] = {
        handle,
        id: tab.id,
        group,
        window: win,
        execution,
        role,
        origin: url.origin,
        control: !!p.control,
        paused: false,
        keep: false,
      });
      await save();
      await verified(t);
      check();
      await tabs.update(tab.id, { url: url.href });
      return { tab: handle, group: label(req), origin: t.origin };
    } catch (e) {
      const info = await tabs.get(tab.id).catch(() => null);
      if (
        info &&
        info.windowId === win &&
        info.groupId === (group ?? -1) &&
        !info.active &&
        !info.pinned &&
        !owned[handle]?.paused &&
        (!registered || owned[handle])
      )
        await tabs.remove(tab.id).catch(() => {});
      delete owned[handle];
      await save();
      throw e;
    }
  }
  const t = mine().find((t) => t.handle === p.tab);
  if (!t) throw Error('Tab not owned by this execution');
  if (p.op === 'close') {
    if (t.keep) throw Error('Owner chose to keep this tab');
    await close(t);
    return { closed: true };
  }
  if (!t.control && !['read', 'wait', 'scroll', 'screenshot'].includes(p.op))
    throw Error('No permission for action');
  if (p.frame && ['back', 'forward', 'reload', 'screenshot'].includes(p.op))
    throw Error('This action targets the entire tab. Omit frame.');
  const guard = async () => {
    check();
    const tab = await verified(t);
    check();
    if (tab.url && new URL(tab.url).origin !== t.origin)
      throw Error('Unexpected site. Open that URL separately.');
    return tab;
  };
  const run = async (documentId, params = p) => {
    await guard();
    const [result] = await chrome.scripting.executeScript({
      target: documentId
        ? { tabId: t.id, documentIds: [documentId] }
        : { tabId: t.id },
      func: interact,
      args: [t.origin, t.handle, params, !!documentId],
    });
    await guard();
    if (!result?.result || result.result.error)
      throw Error(result?.result?.error || 'Page unavailable');
    return result;
  };
  if (p.op === 'wait') {
    if (!p.text) throw Error('Provide text to wait for');
    const deadline = Date.now() + Math.min(p.timeout_ms ?? 5000, 9000);
    do {
      const tab = await guard();
      if (tab.status === 'complete') {
        const { result } = await run();
        if (result.matched) return result;
      }
      if (Date.now() >= deadline) return { matched: false, timedOut: true };
      await new Promise((resolve) => setTimeout(resolve, 180));
    } while (true);
  }
  if ((await guard()).status !== 'complete')
    throw Error('Page loading; read again shortly');
  let result = await run();
  const refresh = p.op === 'scroll' && result.result.moved;
  if (p.op === 'screenshot' || refresh) {
    if (!result.documentId) throw Error('Document unavailable');
    // Never activate the tab or capture the active window. Only this fixed CDP
    // command is exposed, and we release our attachment even when capture fails.
    const debuggee = { tabId: t.id };
    try {
      await chrome.debugger.attach(debuggee, '1.3');
    } catch (e) {
      if (refresh) return { ...result.result, rendered: false };
      throw e;
    }
    try {
      await run(result.documentId, { op: 'screenshot' });
      const { data } = await chrome.debugger.sendCommand(
        debuggee,
        'Page.captureScreenshot',
        {
          format: 'jpeg',
          quality: 72,
          fromSurface: true,
          captureBeyondViewport: false,
          // Rendering one discarded pixel lets Chrome flush native scroll events
          // and IntersectionObserver callbacks on a background page.
          ...(refresh
            ? { clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }
            : {}),
        }
      );
      await run(result.documentId, { op: 'screenshot' });
      if (refresh) return { ...result.result, rendered: true };
      if (!data || data.length > 1900000)
        throw Error('Screenshot unavailable or too large');
      return { jpeg: data };
    } finally {
      await chrome.debugger.detach(debuggee).catch(() => {});
    }
  }
  if (p.op === 'reload') {
    await tabs.reload(t.id);
    return { dispatched: true, verify: 'Wait for page text or read again.' };
  }
  if (result.result.confirm) {
    if (!result.documentId) throw Error('Document unavailable');
    await confirmClick(req, t, result.result.confirm);
    check();
    await verified(t);
    result = await run(result.documentId);
  }
  return result.result;
}

async function sign(key, message) {
  const enc = new TextEncoder();
  const secret = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return Array.from(
    new Uint8Array(
      await crypto.subtle.sign('HMAC', secret, enc.encode(message))
    ),
    (b) => b.toString(16).padStart(2, '0')
  ).join('');
}
async function connect() {
  await ready;
  if (!pairing || ws) return;
  const [port, key] = pairing.split(':');
  const socket = (ws = new WebSocket('ws://127.0.0.1:' + port));
  const deadline = setTimeout(() => socket.close(), 10000);
  let authenticated = false,
    challenge,
    nonce,
    missed = 0;
  socket.onclose = async (event) => {
    clearTimeout(deadline);
    if (ws !== socket) return;
    ws = null;
    online = false;
    clearInterval(heartbeat);
    for (const id of pending.keys()) cancel(id);
    if (!authenticated && !(await storage.local.get('pairing')).pairing) {
      if (ws || pairing !== port + ':' + key) return;
      pairing = null;
      error = 'Không ghép nối được. Tạo mã mới trong HiveDeck và thử lại.';
      notify();
      return;
    }
    error = 'Mất kết nối. Đang thử lại…';
    if (
      event.code === 1000 &&
      event.reason === 'unpaired' &&
      nonce &&
      authenticated
    ) {
      await disconnect();
      return;
    }
    notify();
    retry = setTimeout(connect, 3000);
  };
  socket.onmessage = async (e) => {
    if (ws !== socket) return;
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      socket.close();
      return;
    }
    if (!m || typeof m !== 'object') {
      socket.close();
      return;
    }
    if (!online) {
      if (
        !nonce &&
        typeof m.challenge === 'string' &&
        /^[a-f0-9]{48}$/.test(m.challenge)
      ) {
        challenge = m.challenge;
        nonce = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join('');
        const proof = await sign(key, 'extension:' + challenge + ':' + nonce);
        if (socket.readyState === 1)
          socket.send(JSON.stringify({ nonce, proof }));
        return;
      }
      if (
        !nonce ||
        m.proof !== (await sign(key, 'desktop:' + nonce + ':' + challenge))
      ) {
        socket.close();
        return;
      }
      if (socket !== ws) return;
      clearTimeout(deadline);
      if (m.enroll) {
        const next =
          port + ':' + (await sign(key, 'pair:' + challenge + ':' + nonce));
        if (socket !== ws) return;
        pairing = next;
        await storage.local.set({ pairing });
        if (socket !== ws) return;
      }
      authenticated = true;
      online = true;
      send({ ready: true });
      error = '';
      live.clear();
      for (const id of m.runs) live.add(id);
      const known = new Set(rows().map((t) => t.execution));
      for (const id of known) if (!live.has(id)) await end(id);
      if (socket !== ws) return;
      heartbeat = setInterval(() => {
        if (++missed > 2) socket.close();
        else send({ ping: true });
      }, 20000);
      notify();
      return;
    }
    if (m.pong) {
      missed = 0;
      return;
    }
    if (m.cancel) return cancel(m.cancel);
    if (m.ended) {
      live.delete(m.ended);
      await end(m.ended);
      return;
    }
    if (!m.id || !m.execution || m.params?.action !== 'chrome') return;
    live.add(m.execution);
    try {
      const result = await execute(m, socket);
      if (socket === ws) send({ id: m.id, result });
    } catch (err) {
      if (socket === ws)
        send({ id: m.id, error: String(err.message).slice(0, 300) });
    }
  };
}
async function disconnect() {
  clearTimeout(retry);
  clearInterval(heartbeat);
  const old = ws;
  ws = null;
  old?.close();
  online = false;
  pairing = null;
  live.clear();
  for (const id of pending.keys()) cancel(id);
  owned = {};

  error = '';
  await storage.local.remove('pairing');
  await storage.session.remove('owned');
  notify();
}
async function owner(m) {
  await ready;
  if (m.action === 'pair') {
    if (
      !/^[1-9]\d{0,4}:[a-f0-9]{64}$/.test(m.code) ||
      Number(m.code.split(':')[0]) > 65535
    )
      throw Error('Mã không hợp lệ');
    await disconnect();
    pairing = m.code;

    await connect();
  } else if (m.action === 'disconnect') {
    send({ unpair: true });
    await disconnect();
  } else if (m.action === 'deny') cancel(m.id);
  else if (m.action === 'allow') {
    const p = pending.get(m.id);
    if (!p) throw Error('Yêu cầu đã hết hạn');
    pending.delete(m.id);
    clearTimeout(p.timer);
    p.resolve();
    await save();
  } else if (m.handle) {
    const t = owned[m.handle];
    if (!t) throw Error('Tab đã đóng');
    if (m.action === 'release') {
      delete owned[m.handle];
      cancelTab(t.handle);
    }
    if (m.action === 'keep') t.keep = !t.keep;
    if (m.action === 'pause') {
      t.paused = true;
      cancelTab(t.handle);
    }
    if (m.action === 'resume') {
      if ((await tabs.get(t.id)).active)
        throw Error('Chuyển sang tab khác trước khi tiếp tục.');
      t.paused = false;
    }
    await save();
  }
  return {
    online,
    paired: !!pairing,
    error,
    requests: Array.from(pending.values(), (p) => ({
      id: p.req.id,
      label: label(p.req),
      workspace: p.req.workspace.slice(0, 8),
      origin: p.origin,
      description: p.description,
    })),
    tabs: rows().map((t) => ({ ...t, label: label(t) })),
  };
}
runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.url !== runtime.getURL('popup.html')) return;
  owner(m).then(reply, (e) => reply({ error: e.message }));
  return true;
});
async function changed(id, remove) {
  await ready;
  const t = rows().find((t) => t.id === id);
  if (!t) return;
  cancelTab(t.handle);
  if (remove) delete owned[t.handle];
  else t.paused = true;
  await save();
}
tabs.onActivated.addListener(({ tabId }) => changed(tabId, false));
tabs.onRemoved.addListener((id) => changed(id, true));
tabs.onDetached.addListener((id) => changed(id, true));
tabs.onUpdated.addListener((id, change, tab) => {
  if (change.pinned || change.groupId !== undefined)
    void ready.then(() => {
      const t = rows().find((t) => t.id === id);
      if (t && (change.pinned || t.group !== tab.groupId))
        return changed(id, true);
    });
});
runtime.onStartup.addListener(() => void connect());
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'reconnect') void connect();
});
chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
void connect();
