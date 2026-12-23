const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", process.env.PROBE_PROFILE);
app.dock.hide();
let win;
app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true);
  win = new BrowserWindow({
    width: 480,
    height: 340,
    show: false,
    webPreferences: { backgroundThrottling: false },
  });
  win.webContents.on("console-message", (_, level, message) =>
    console.log(message),
  );
  await win.loadFile(path.join(__dirname, "web/index.html"));
  win.showInactive();
});
