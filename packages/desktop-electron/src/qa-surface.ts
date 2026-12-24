import {
  type BaseWindow,
  type BrowserWindow,
  WebContentsView,
  type Rectangle,
} from 'electron';

// The page and read-only input shield have separate renderers and no app preload.
export class QaSurface {
  readonly page: WebContentsView;
  private shield?: WebContentsView;
  private releaseShield?: NodeJS.Timeout;
  private parent?: BrowserWindow;
  private displayScale = 1;
  private dpr = 0;
  failed = false;
  cursor = true;
  expand?: () => void;
  private owner = false;
  private available?: Rectangle;
  private width = 1280;
  private pendingFrame: Promise<unknown> | undefined;

  // Hidden WebContentsViews can acknowledge CDP input before their compositor
  // receives a hit-test surface. Prime it once after navigation or reparenting.
  prime() {
    this.pendingFrame = this.page.webContents.debugger
      .sendCommand('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 1,
        captureBeyondViewport: false,
      })
      .catch(() => null);
  }
  async ready() {
    while (this.pendingFrame) {
      const frame = this.pendingFrame;
      const ready = await frame;
      if (frame !== this.pendingFrame) continue;
      this.pendingFrame = undefined;
      if (!ready) throw Error('Browser viewport unavailable');
    }
  }

  private height = 800;
  private mobile = false;

  constructor(
    private parking: BaseWindow,
    partition: string,
    isolated: boolean
  ) {
    this.page = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });
    parking.contentView.addChildView(this.page);
    this.page.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    if (isolated)
      this.page.webContents.on('will-navigate', (event, url) => {
        if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(url))
          event.preventDefault();
      });
    parking.once('closed', () => this.dispose());
  }

  get mounted() {
    return !!this.parent;
  }
  get scale() {
    return this.displayScale;
  }

  viewport(width: number, height: number, mobile: boolean, dpr: number) {
    this.dpr = dpr;
    this.width = width;
    this.height = height;
    this.mobile = mobile;
    this.layout(true);
  }

  mount(win: BrowserWindow, rect: Rectangle) {
    if (
      this.parent === win &&
      this.available &&
      this.available.x === rect.x &&
      this.available.y === rect.y &&
      this.available.width === rect.width &&
      this.available.height === rect.height
    )
      return;
    if (this.parent !== win) {
      if (this.parent) this.park();
      clearTimeout(this.releaseShield);
      this.parent = win;
      this.parking.hide();
      win.contentView.addChildView(this.page);
      this.restoreTouch();
      win.on('closed', this.park);
      win.webContents.on('did-start-loading', this.park);
      this.protect();
    }
    this.available = rect;
    this.layout();
  }

  // Chromium resets touch emulation when the native view changes windows.
  private restoreTouch() {
    if (this.mobile)
      void this.page.webContents.debugger
        .sendCommand('Emulation.setTouchEmulationEnabled', {
          enabled: true,
          maxTouchPoints: 5,
        })
        .catch(() => {
          this.failed = true;
        });
  }

  private layout(settingViewport = false) {
    const wc = this.page.webContents;
    if (wc.isDestroyed()) return;
    const rect = this.available;
    const scale = rect
      ? Math.min(1, rect.width / this.width, rect.height / this.height)
      : 1;
    const width = Math.round(this.width * scale),
      height = Math.round(this.height * scale);
    const bounds = {
      x: rect ? Math.round(rect.x + (rect.width - width) / 2) : 0,
      y: rect ? Math.round(rect.y + (rect.height - height) / 2) : 0,
      width,
      height,
    };
    const previous = this.page.getBounds();
    this.page.setBounds(bounds);
    if (this.shield && !this.owner) this.shield.setBounds(bounds);
    if (settingViewport) {
      this.displayScale = scale;
      return;
    }
    if (this.displayScale === scale) {
      if (previous.width !== width || previous.height !== height) this.prime();
      return;
    }
    this.displayScale = scale;
    // Keep CSS dimensions, device pixel ratio and CDP screenshots independent of the dock.
    void wc.debugger
      .sendCommand('Emulation.setDeviceMetricsOverride', {
        width: this.width,
        height: this.height,
        mobile: this.mobile,
        deviceScaleFactor: this.dpr,
        scale,
        dontSetVisibleSize: true,
      })
      .catch(() => {
        this.failed = true;
        if (this.parent) this.park();
      });
    this.prime();
  }

  control(owner: boolean) {
    this.owner = owner;
    if (!this.parent) return;
    this.protect();
    if (owner) this.page.webContents.focus();
    else this.parent.webContents.focus();
  }

  private protect() {
    const win = this.parent;
    if (!win) return;
    if (this.owner) {
      if (this.shield) win.contentView.removeChildView(this.shield);
      return;
    }
    if (!this.shield) {
      const shield = new WebContentsView({
        webPreferences: {
          partition: 'qa-pointer',
          sandbox: true,
          contextIsolation: true,
        },
      });
      this.shield = shield;
      shield.setBackgroundColor('#00000000');
      const html = `<style>body{margin:0;overflow:hidden;user-select:none;cursor:default}i{display:none;position:absolute;color:white;font:600 11px system-ui;white-space:nowrap;border-radius:12px;background:#e76613;padding:3px 8px;box-shadow:0 2px 6px #0005}</style><i></i><script>
      window.onclick=()=>location.href='https://crew.invalid/expand';
      let timer;
      window.point=(x,y,label)=>{
        let tag=document.querySelector('i');tag.innerText='Crew · '+label;tag.style.display='block';
        tag.style.left=Math.max(0,Math.min(x+8,innerWidth-tag.offsetWidth))+'px';tag.style.top=(y>30?y-26:y+12)+'px';
        document.body.style.background='radial-gradient(circle at '+x+'px '+y+'px,#ff812f 0 4px,white 4px 5px,#ff812f44 6px 12px,transparent 13px)';
        clearTimeout(timer);timer=setTimeout(()=>{tag.style.display='none';document.body.style.background='none'},1200);
      };</script>`;
      shield.webContents.on('will-navigate', (event) => {
        event.preventDefault();
        this.parent?.webContents.focus();
        this.expand?.();
      });
      void shield.webContents
        .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
        .catch(() => {
          this.failed = true;
          this.park();
        });
    }
    win.contentView.addChildView(this.shield);
    this.shield.setBounds(this.page.getBounds());
  }

  point(x: number, y: number, label: string) {
    if (
      this.cursor &&
      this.parent &&
      !this.owner &&
      this.shield &&
      !this.shield.webContents.isDestroyed()
    )
      void this.shield.webContents
        .executeJavaScript(
          'window.point?.(...' +
            JSON.stringify([x * this.scale, y * this.scale, label]) +
            ')'
        )
        .catch(() => {});
  }

  park = () => {
    const win = this.parent;
    if (!win) return;
    this.parent = undefined;
    this.expand = undefined;
    win.off('closed', this.park);
    if (!win.isDestroyed()) {
      win.webContents.off('did-start-loading', this.park);
      if (this.shield) win.contentView.removeChildView(this.shield);
      win.contentView.removeChildView(this.page);
    }
    this.available = undefined;
    // Reuse the shield across quick PiP/dock switches, but don't keep a
    // renderer for every background workspace until tab expiry.
    this.releaseShield = setTimeout(() => {
      this.shield?.webContents.close();
      this.shield = undefined;
    }, 5000);
    this.releaseShield.unref();
    if (!this.parking.isDestroyed() && !this.page.webContents.isDestroyed()) {
      this.parking.contentView.addChildView(this.page);
      this.restoreTouch();
      this.layout();
    }
  };

  dispose() {
    this.park();
    clearTimeout(this.releaseShield);
    for (const view of [this.shield, this.page])
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }
}

export function scaleQaInput(
  method: string,
  params: Record<string, unknown>,
  scale: number
) {
  if (scale === 1) return params;
  const point = (p: Record<string, unknown>) => ({
    ...p,
    x: Number(p.x) * scale,
    y: Number(p.y) * scale,
  });
  if (method === 'Input.dispatchMouseEvent') return point(params);
  if (
    method === 'Input.dispatchTouchEvent' &&
    Array.isArray(params.touchPoints)
  )
    return { ...params, touchPoints: params.touchPoints.map(point) };
  return params;
}
