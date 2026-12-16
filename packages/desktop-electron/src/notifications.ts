import { app, ipcMain, Notification, type BrowserWindow } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import type { NotificationTarget } from "./types";

type Notice = NotificationTarget & { title: string; body: string };
type SoundCue = {
  id: string;
  sound: string;
  file: string;
  notice: string | null;
};
function validCue(cue: SoundCue) {
  return (
    cue &&
    typeof cue.id === "string" &&
    cue.id.length > 0 &&
    typeof cue.sound === "string" &&
    /^[A-Z0-9_]+$/.test(cue.sound) &&
    typeof cue.file === "string" &&
    /^[a-z0-9-]+\.wav$/.test(cue.file) &&
    (cue.notice === null || typeof cue.notice === "string")
  );
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function valid(n: Notice) {
  return (
    n &&
    typeof n.id === "string" &&
    typeof n.kind === "string" &&
    typeof n.title === "string" &&
    typeof n.body === "string" &&
    [n.project, n.issue, n.workspace, n.session].every(
      (v) => v === null || (typeof v === "string" && uuid.test(v)),
    ) &&
    (n.workspace || (n.project && n.issue))
  );
}

// Keep strong references until the OS closes the notification. A full snapshot
// retracts resolved items and makes reconnects idempotent.
export class DesktopNotifications {
  private active = new Map<string, Notification>();
  private seen = new Set<string>();
  private lastCue?: string;
  private pending: NotificationTarget | null = null;
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private ready = false;
  private attempts = 0;
  private fresh = false;

  constructor(
    private window: () => BrowserWindow | null,
    private restore: () => BrowserWindow,
  ) {
    ipcMain.on("desktop:notification-ready", (event) => {
      if (
        event.sender !== window()?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      )
        return;
      this.ready = true;
      this.flush();
    });
    ipcMain.on("desktop:notification-handled", (event, id) => {
      if (
        event.sender === window()?.webContents &&
        event.senderFrame === event.sender.mainFrame &&
        this.pending?.id === id
      )
        this.pending = null;
    });
  }

  loading() {
    this.ready = false;
  }

  private flush() {
    const win = this.window();
    if (this.ready && this.fresh && this.pending && win && !win.isDestroyed()) {
      win.webContents.send("desktop:notification-clicked", this.pending);
    }
  }

  sync(rows: Notice[], cue: SoundCue | null) {
    if (this.stopped) return;
    const ids = new Set(rows.map((n) => n.id));
    if (this.pending && !ids.has(this.pending.id)) this.pending = null;
    for (const [id, n] of this.active) {
      if (!ids.has(id)) {
        this.active.delete(id);
        n.close();
      }
    }
    const reconnect = !this.fresh;
    this.fresh = true;
    if (reconnect) this.flush();
    // The backend applies category filters, burst limits and sound cooldown
    // before publishing. A reconnect carries banners but never a sound cue.
    // Several batches can accumulate during a disconnect. Limit catch-up
    // banners too, keeping any new audible decision first.
    const rank = (n: Notice) =>
      n.id === cue?.notice
        ? -1
        : ["done", "accepted", "suggestion"].includes(n.kind)
          ? 2
          : n.kind === "review"
            ? 1
            : 0;
    const next = rows
      .filter((n) => !this.seen.has(n.id))
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 3);
    let nativeId: string | null = null;
    if (cue && cue.id !== this.lastCue) {
      this.lastCue = cue.id;
      if (cue.notice === null || next.some((n) => n.id === cue.notice)) {
        if (
          cue.notice &&
          process.platform === "darwin" &&
          Notification.isSupported() &&
          existsSync(join(process.resourcesPath, cue.file))
        ) {
          nativeId = cue.notice;
        } else {
          this.window()?.webContents.send("desktop:play-sound", cue.sound);
        }
      }
    }
    this.seen = ids;
    if (!Notification.isSupported()) return;
    for (const row of next) {
      const { id, kind, workspace, session, project, issue } = row;
      const n = new Notification({
        title: row.title.slice(0, 120),
        body: row.body.slice(0, 240),
        ...(cue && id === nativeId
          ? { silent: false, sound: cue.file }
          : { silent: true }),
      });
      this.active.set(id, n);
      n.on("click", () => {
        if (this.stopped || !this.seen.has(id)) return;
        this.pending = { id, kind, workspace, session, project, issue };
        const win = this.restore();
        if (win.isMinimized()) win.restore();
        win.show();
        if (process.platform === "darwin") app.focus({ steal: true });
        win.focus();
        this.flush();
      });
      const forget = () => {
        if (this.active.get(id) === n) this.active.delete(id);
      };
      n.once("close", forget);
      n.once("failed", (_event, error) => {
        forget();
        console.warn("Desktop notification failed", error);
      });
      n.show();
    }
  }

  start(port: number, secret: string) {
    if (this.stopped) return;
    const socket = new WebSocket(
      "ws://127.0.0.1:" + port + "/api/notifications/desktop/ws",
      {
        headers: { "x-hivekanban-electron-secret": secret },
        handshakeTimeout: 5000,
        maxPayload: 1024 * 1024,
      },
    );
    this.socket = socket;
    socket.on("message", (data) => {
      try {
        const { notices, cue } = JSON.parse(data.toString());
        if (Array.isArray(notices) && notices.every(valid)) {
          this.attempts = 0;
          this.sync(notices, validCue(cue) ? cue : null);
        }
      } catch {
        console.warn("Invalid desktop notification snapshot");
      }
    });
    socket.on("error", () => socket.terminate());
    socket.once("close", () => {
      this.fresh = false;
      if (!this.stopped)
        this.timer = setTimeout(
          () => this.start(port, secret),
          Math.min(15000, 500 * 2 ** Math.min(5, this.attempts++)),
        );
    });
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.socket?.terminate();
    for (const n of this.active.values()) n.close();
    this.active.clear();
    this.pending = null;
  }
}
