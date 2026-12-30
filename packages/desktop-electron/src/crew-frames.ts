import type { NativeImage, WebContents } from 'electron';

const interval = 1000 / 30;

// One consumer per watch. The renderer pulls again only after IPC completes.
// Keep at most one unencoded image, even if the renderer stalls.
export class CrewFrames {
  private latest?: NativeImage;
  private waiting?: (image: NativeImage | null | undefined) => void;
  private lease?: NodeJS.Timeout;
  private source?: { wc: WebContents };
  private retryAt = 0;

  stop() {
    clearTimeout(this.lease);
    this.latest = undefined;
    this.waiting?.(null);
    const wc = this.source?.wc;
    this.source = undefined;
    if (wc && !wc.isDestroyed()) {
      try {
        wc.endFrameSubscription();
      } catch {
        // The render process may already have exited.
      }
    }
  }

  // null cancels a superseded read. undefined asks for polling fallback.
  async next(wc: WebContents): Promise<NativeImage | null | undefined> {
    if (performance.now() < this.retryAt) return;
    if (!this.source) {
      const source = { wc };
      let due = 0;
      try {
        wc.beginFrameSubscription(false, (image) => {
          const now = performance.now();
          if (this.source !== source || now + 5 < due || image.isEmpty())
            return;
          // Allow compositor jitter without dropping every second 30 Hz frame.
          due = Math.max(now + interval - 5, due + interval);
          if (this.waiting) this.waiting(image);
          else this.latest = image;
        });
        this.source = source;
      } catch {
        this.retryAt = performance.now() + 5000;
        return;
      }
    }
    // A crashed renderer cannot send the usual release.
    clearTimeout(this.lease);
    this.lease = setTimeout(() => this.stop(), 1500);
    if (this.latest) {
      const image = this.latest;
      this.latest = undefined;
      return image;
    }
    this.waiting?.(null);
    return new Promise((resolve) => {
      const timeout = setTimeout(() => this.waiting?.(undefined), 250);
      this.waiting = (image) => {
        clearTimeout(timeout);
        this.waiting = undefined;
        resolve(image);
      };
    });
  }
}
