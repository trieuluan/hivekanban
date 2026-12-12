import type { WebContents } from 'electron';

// The compositor reports page zoom separately from pinch scale. Read it
// outside the page so application scripts cannot substitute their own metrics.
export async function zoomStatus(wc: WebContents) {
  const { cssVisualViewport: view, cssLayoutViewport: layout } =
    await wc.debugger.sendCommand('Page.getLayoutMetrics');
  const factor = wc.getZoomFactor();
  return {
    percent: Math.round(factor * 100),
    chromium_percent: Math.round(view.zoom * 100),
    css_width: layout.clientWidth,
    css_height: layout.clientHeight,
    pinch_scale: view.scale,
    verified:
      Math.abs(view.zoom - factor) < 0.001 &&
      view.scale === 1 &&
      layout.clientWidth > 0 &&
      layout.clientHeight > 0,
  };
}

export async function setNativeZoom(wc: WebContents, percent: number, ensureControl: () => void) {
  if (!Number.isInteger(percent) || percent < 50 || percent > 300)
    throw Error('Native zoom must be 50 to 300 percent');
  const before = await zoomStatus(wc);
  if (!before.verified) throw Error('Cannot verify initial native zoom. Reset pinch zoom first.');
  ensureControl();
  const original = wc.getZoomFactor();
  wc.setZoomFactor(percent / 100);
  try {
    // Electron acknowledges setZoomFactor before Chromium finishes layout.
    for (let attempt = 0; attempt < 25; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 32));
      ensureControl();
      const after = await zoomStatus(wc);
      const ratio = (original * 100) / percent;
      // Allow for CSS pixel rounding and a scrollbar appearing after reflow.
      if (
        after.verified &&
        after.percent === percent &&
        Math.abs(after.css_width - before.css_width * ratio) <= 18 &&
        Math.abs(after.css_height - before.css_height * ratio) <= 18
      )
        return { verified: true, before, after };
    }
    throw Error('Chromium zoom or fixed-size CSS viewport change was not verified');
  } catch (e) {
    if (!wc.isDestroyed()) {
      ensureControl();
      wc.setZoomFactor(original);
    }
    throw e;
  }
}
