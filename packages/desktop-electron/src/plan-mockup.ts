import { BrowserWindow, screen, session } from 'electron';
import { createHash } from 'node:crypto';
import type { PlanMockupWindow } from '../../ui/src/lib/planMockup';

const previews = new Map<string, BrowserWindow>();
const mac = process.platform === 'darwin';

// This shell is constant. Plan HTML never becomes a top-level document or URL.
const shell = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">
<style>
body{margin:0;background:#1d1d1f;color:#eee;font:13px system-ui;display:flex;flex-direction:column;height:100vh}
header{height:38px;flex:none;display:grid;grid-template-columns:100px 1fr 100px;align-items:center;background:linear-gradient(#2b2b2e,#222225);-webkit-app-region:drag;user-select:none}
strong{grid-column:2;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
button{-webkit-app-region:no-drag;color:#bad9ef;border:0;background:none;font:inherit;cursor:pointer;border-radius:5px;padding:4px}
button:hover,button[aria-expanded=true]{background:#ffffff14}
iframe{width:100%;border:0;flex:1;min-height:0}
aside{position:absolute;right:0;top:38px;bottom:0;width:min(420px,90vw);box-sizing:border-box;padding:18px;overflow:auto;background:#202226;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6;box-shadow:-8px 0 30px #0006}
</style></head><body>
<header><strong></strong><button hidden aria-controls="notes" aria-expanded="false"></button></header>
<iframe sandbox="allow-scripts"></iframe><aside id="notes" hidden></aside>
<script>
const button=document.querySelector('button'), notes=document.querySelector('aside');
button.onclick=()=>{notes.hidden=!notes.hidden;button.setAttribute('aria-expanded',String(!notes.hidden))};
function render({title,revision,vi,html,notes:text}){
  document.documentElement.lang=vi?'vi':'en';
  document.title=document.querySelector('strong').textContent=title;
  document.querySelector('strong').title=revision;
  button.hidden=!text;
  button.textContent=vi?'Ghi chú':'Notes';
  notes.textContent=text||'';
  const frame=document.querySelector('iframe');
  frame.title=title;
  frame.srcdoc=html;
}
</script></body></html>`;

function previewSession() {
  const isolated = session.fromPartition('plan-mockup');
  isolated.setPermissionRequestHandler((_contents, _permission, reply) =>
    reply(false)
  );
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest(
    {
      urls: [
        'http://*/*',
        'https://*/*',
        'ws://*/*',
        'wss://*/*',
        'file://*/*',
      ],
    },
    (_details, reply) => reply({ cancel: true })
  );
  return isolated;
}

// The application menu normally forwards Cmd+W to the workspace tab.
export function closeFocusedPlanMockup() {
  const focused = BrowserWindow.getFocusedWindow();
  if (!focused || !Array.from(previews.values()).includes(focused))
    return false;
  focused.close();
  return true;
}

export async function openPlanMockup(
  owner: BrowserWindow,
  preview: PlanMockupWindow
) {
  const { issue, revision, title, html, notes, vi } = preview;
  if (
    ![issue, revision, title, html].every((v) => typeof v === 'string') ||
    !html ||
    typeof vi !== 'boolean' ||
    (notes != null && typeof notes !== 'string')
  )
    throw new Error('Invalid mockup');

  // Legacy plans may have no revision. Include content so they never reuse stale HTML.
  const payload = JSON.stringify({ issue, revision, title, html, notes, vi });
  const key = createHash('sha256').update(payload).digest('hex');
  const existing = previews.get(key);
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }

  const { workArea } = screen.getDisplayMatching(owner.getBounds());
  const width = Math.min(1280, workArea.width);
  const height = Math.min(858, workArea.height);
  const win = new BrowserWindow({
    title,
    show: false,
    width,
    height,
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height) / 2),
    minWidth: 480,
    minHeight: 320,
    autoHideMenuBar: true,
    backgroundColor: '#1d1d1f',
    ...(mac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 12 } }
      : {}),
    webPreferences: {
      session: previewSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  previews.set(key, win);
  const destroy = () => win.destroy();
  owner.once('closed', destroy);
  win.once('closed', () => {
    owner.off('closed', destroy);
    previews.delete(key);
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('before-input-event', (event, input) => {
    if (
      input.type !== 'keyDown' ||
      input.key !== 'Escape' ||
      input.isAutoRepeat
    )
      return;
    event.preventDefault();
    void contents
      .executeJavaScript(
        'if(!notes.hidden) button.click(); else window.close()'
      )
      .catch(() => {
        if (!win.isDestroyed()) win.close();
      });
  });
  try {
    await win.loadURL(
      'data:text/html;charset=utf-8,' + encodeURIComponent(shell)
    );
    const render = () => contents.executeJavaScript('render(' + payload + ')');
    await render();
    // The native View menu can reload the shell without another IPC request.
    contents.on('did-finish-load', () => {
      void render().catch(() => {
        if (!win.isDestroyed()) win.destroy();
      });
    });
    win.show();
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    throw error;
  }
}
