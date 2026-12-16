// One real notification. Simulate the native click callback, without controlling macOS.
const { app, BrowserWindow, Notification } = require("electron");
const { DesktopNotifications } = require(
  process.env.TEST_DIR + "/notifications.cjs",
);
const assert = require("node:assert/strict");
const { WebSocketServer } = require("ws");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn) => {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await wait(100);
  }
  throw Error("Timed out " + fn.toString());
};
app.setPath("userData", process.env.TEST_DIR);
app.setName("HiveKanban notification test");
app
  .whenReady()
  .then(async () => {
    assert.equal(process.platform, "darwin");
    assert(Notification.isSupported());
    const win = new BrowserWindow({
      show: false,
      width: 520,
      height: 210,
      webPreferences: {
        contextIsolation: true,
        preload: process.env.TEST_DIR + "/preload.cjs",
      },
    });
    const host = new DesktopNotifications(
      () => win,
      () => win,
    );
    const id = "00000000-0000-4000-8000-000000000001";
    const notification = {
      id,
      project: id,
      issue: id,
      workspace: id,
      session: null,
      kind: "plan",
      title: "HiveKanban · Kiểm thử",
      body: "Thông báo thử nghiệm trên macOS. Không cần thao tác.",
    };
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((r) => server.once("listening", r));
    let ws,
      connected = 0;
    server.on("connection", (s, r) => {
      assert.equal(r.headers["x-hivekanban-electron-secret"], "smoke");
      connected++;
      ws = s;
      ws.send(JSON.stringify([notification]));
    });
    const html =
      "data:text/html;charset=utf-8," +
      encodeURIComponent(
        "<title>HiveKanban test</title><body>Kiểm thử thông báo HiveKanban · tự đóng sau vài giây<script>window.events=[];hivekanbanDesktop.onNotificationClicked(t=>{events.push(t);hivekanbanDesktop.notificationHandled(t.id)})</script>",
      );
    await win.loadURL(html);
    await until(() => host.ready);
    host.start(server.address().port, "smoke");
    await until(() => host.active.size === 1);
    const native = host.active.get(id);
    let shown = false;
    native.on("show", () => {
      shown = true;
    });
    let failed = false;
    native.on("failed", () => {
      failed = true;
    });
    await wait(1200);
    assert(!failed);
    console.log(
      "darwin",
      process.getSystemVersion(),
      "Electron",
      process.versions.electron,
      "supported",
      Notification.isSupported(),
      "show event after listener",
      shown,
    );
    ws.send(JSON.stringify([notification]));
    await wait(250);
    assert.equal(host.active.get(id), native);
    ws.terminate();
    await until(() => connected === 2 && host.fresh);
    assert.equal(host.active.get(id), native);
    assert(!win.isVisible());
    native.emit("click");
    await until(() => win.isVisible() && host.pending === null);
    const events = () => win.webContents.executeJavaScript("window.events");
    assert.equal((await events())[0].issue, id);
    console.log("PASS dedup/reconnect, hidden window restored, IPC ACK");
    win.minimize();
    await wait(700);
    host.loading();
    native.emit("click");
    await until(() => !win.isMinimized());
    assert(host.pending);
    await win.loadURL(html + "%20");
    await until(() => host.pending === null);
    assert.equal((await events()).length, 1);
    console.log("PASS minimized, reload, target delivered once");
    ws.send("[]");
    await until(() => host.active.size === 0);
    native.emit("click");
    await wait(200);
    assert.equal((await events()).length, 1);
    console.log("PASS resolved notice removed and stale click ignored");
    host.stop();
    server.close();
    win.destroy();
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
setTimeout(() => app.exit(2), 35000);
