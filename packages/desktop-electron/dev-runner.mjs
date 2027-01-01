import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installMacSounds } from "./mac-sounds.mjs";
import { backendBuildEnv, backendDevScript } from "./dev-backend.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const electronBin = require("electron");

const frontendPort = process.env.FRONTEND_PORT || "3001";
const backendPort = process.env.BACKEND_PORT || "3002";
const previewProxyPort = process.env.PREVIEW_PROXY_PORT || "3003";
const vkAllowedOrigins =
  process.env.VK_ALLOWED_ORIGINS || `http://localhost:${frontendPort}`;

const sharedEnv = {
  ...process.env,
  FRONTEND_PORT: frontendPort,
  BACKEND_PORT: backendPort,
  PREVIEW_PROXY_PORT: previewProxyPort,
  VK_ALLOWED_ORIGINS: vkAllowedOrigins,
  DISABLE_WORKTREE_CLEANUP: process.env.DISABLE_WORKTREE_CLEANUP || "1",
  RUST_LOG: process.env.RUST_LOG || "info",
  ELECTRON_DEV: "1",
};
const desktopEnv = {
  ...sharedEnv,
  HIVEKANBAN_ELECTRON_SECRET:
    process.env.HIVEKANBAN_ELECTRON_SECRET ||
    process.env.HIVEDECK_ELECTRON_SECRET ||
    randomBytes(24).toString("hex"),
};

const spawnedChildren = [];

function spawnGroup(cmd, args, cwd, env = sharedEnv) {
  const child = spawn(cmd, args, {
    cwd,
    env,
    stdio: "inherit",
    detached: process.platform !== "win32",
  });
  spawnedChildren.push(child);
  child.once("error", (error) => {
    console.error(`[electron:dev] Cannot start ${args.join(" ")}:`, error);
    cleanupAndExit(1);
  });
  child.once("exit", (code, signal) => {
    if (cleaningUp) return;
    console.error(
      `[electron:dev] ${args.join(" ")} exited (${signal ?? code}).`,
    );
    cleanupAndExit(code || 1);
  });
  return child;
}

function killGroup(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    try {
      child.kill();
    } catch {
      // already exited
    }
  }
}

let cleaningUp = false;
function cleanupAndExit(code = 0) {
  if (cleaningUp) return;
  cleaningUp = true;
  for (const child of spawnedChildren) {
    killGroup(child);
  }
  process.exit(code);
}

process.on("SIGINT", () => cleanupAndExit(130));
process.on("SIGTERM", () => cleanupAndExit(143));

async function isReachable(url, requireOk = false) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(800) });
    return requireOk ? res.ok : true;
  } catch {
    return false;
  }
}

async function waitForUrl(url, label, requireOk = false, timeoutMs = 180000) {
  const start = Date.now();
  const deadline = start + timeoutMs;
  let nextLog = start + 15000;
  while (Date.now() < deadline) {
    if (await isReachable(url, requireOk)) return;
    if (Date.now() >= nextLog) {
      const elapsed = Math.floor((Date.now() - start) / 1000);
      console.log(
        `[electron:dev] Waiting for ${label} at ${url} (${elapsed}s)...`,
      );
      nextLog = Date.now() + 15000;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`);
}

function setPlistAppName(plistPath) {
  for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
    spawnSync(
      "/usr/libexec/PlistBuddy",
      ["-c", `Set :${key} HiveKanban`, plistPath],
      { stdio: "ignore" },
    );
  }
}

function prepareMacDevElectronBundle() {
  if (process.platform !== "darwin" || typeof electronBin !== "string") {
    return electronBin;
  }

  try {
    const electronPkgDir = path.dirname(
      require.resolve("electron/package.json"),
    );
    const distDir = path.join(electronPkgDir, "dist");
    const stockAppDir = path.join(distDir, "Electron.app");
    const brandedAppDir = path.join(distDir, "HiveKanban.app");
    const brandedBin = path.join(brandedAppDir, "Contents/MacOS/Electron");
    if (!fs.existsSync(stockAppDir)) return electronBin;

    const customIcns = path.resolve(__dirname, "assets/icon.icns");
    const stockIcns = path.join(
      stockAppDir,
      "Contents/Resources/electron.icns",
    );
    if (fs.existsSync(customIcns) && fs.existsSync(path.dirname(stockIcns))) {
      fs.copyFileSync(customIcns, stockIcns);
    }

    const stockPlist = path.join(stockAppDir, "Contents/Info.plist");
    if (fs.existsSync(stockPlist)) {
      setPlistAppName(stockPlist);
    }

    if (!fs.existsSync(brandedBin)) {
      fs.rmSync(brandedAppDir, { recursive: true, force: true });
      const cloneRes = spawnSync("cp", ["-cR", stockAppDir, brandedAppDir], {
        stdio: "ignore",
      });
      if (cloneRes.status !== 0) {
        fs.rmSync(brandedAppDir, { recursive: true, force: true });
        spawnSync("cp", ["-pR", stockAppDir, brandedAppDir], {
          stdio: "ignore",
        });
      }
    }

    const brandedIcns = path.join(
      brandedAppDir,
      "Contents/Resources/electron.icns",
    );
    if (fs.existsSync(customIcns) && fs.existsSync(path.dirname(brandedIcns))) {
      fs.rmSync(brandedIcns, { force: true });
      fs.copyFileSync(customIcns, brandedIcns);
    }

    installMacSounds(brandedAppDir);
    const brandedPlist = path.join(brandedAppDir, "Contents/Info.plist");
    if (fs.existsSync(brandedPlist)) {
      setPlistAppName(brandedPlist);
    }

    const now = new Date();
    fs.utimesSync(brandedAppDir, now, now);

    const lsregister =
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
    if (fs.existsSync(lsregister)) {
      spawnSync(lsregister, ["-f", brandedAppDir], { stdio: "ignore" });
    }

    if (fs.existsSync(brandedBin)) {
      fs.writeFileSync(
        path.join(electronPkgDir, "path.txt"),
        "HiveKanban.app/Contents/MacOS/Electron",
        "utf-8",
      );
      return brandedBin;
    }

    return electronBin;
  } catch {
    // Best-effort dev branding only; never fail Electron launch if read-only
    return electronBin;
  }
}

async function main() {
  // 1. Build Electron main/preload bundles first
  const buildRes = spawnSync("node", ["build.mjs"], {
    cwd: __dirname,
    env: sharedEnv,
    stdio: "inherit",
  });
  if (buildRes.status !== 0) {
    process.exit(buildRes.status ?? 1);
  }

  // 2. Start Backend & Vite automatically if not already running
  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const backendUrl = `http://127.0.0.1:${backendPort}/api/health`;
  const noWatch = process.argv.includes("--nowatch");
  const backendScript = backendDevScript(
    noWatch,
    await isReachable(backendUrl, true),
    backendPort,
  );
  const frontendUrl = `http://localhost:${frontendPort}/`;

  if (backendScript) {
    console.log(
      `[electron:dev] Starting Rust backend on :${backendPort} (${backendScript})...`,
    );
    spawnGroup(
      pnpmCmd,
      ["run", backendScript],
      repoRoot,
      backendBuildEnv(repoRoot, desktopEnv),
    );
  } else {
    console.log(
      `[electron:dev] Reusing running Rust backend on :${backendPort}`,
    );
  }

  if (!(await isReachable(frontendUrl, false))) {
    console.log(`[electron:dev] Starting Vite frontend on :${frontendPort}...`);
    spawnGroup(pnpmCmd, ["run", "local-web:dev"], repoRoot);
  } else {
    console.log(
      `[electron:dev] Reusing running Vite frontend on :${frontendPort}`,
    );
  }

  // 3. Wait until both are ready
  await Promise.all([
    // A clean Rust build can take several minutes before the first health check.
    waitForUrl(backendUrl, "Rust backend", true, 20 * 60 * 1000),
    waitForUrl(frontendUrl, "Vite frontend", false),
  ]);

  // 4. Launch Electron window
  // Keep isolated runs out of the owner's Electron profile and macOS app registration.
  const isolated = desktopEnv.HIVEKANBAN_ISOLATION_ACTIVE === "1";
  const resolvedElectronBin = isolated ? electronBin : prepareMacDevElectronBundle();
  const electronArgs = isolated
    ? [`--user-data-dir=${path.join(desktopEnv.HOME, "electron-profile")}`, "."]
    : ["."];
  console.log("[electron:dev] Launching HiveKanban Electron...");
  const electronProc = spawn(resolvedElectronBin, electronArgs, {
    cwd: __dirname,
    env: desktopEnv,
    stdio: "inherit",
  });
  spawnedChildren.push(electronProc);

  electronProc.on("exit", (code) => {
    cleanupAndExit(code ?? 0);
  });
}

if (process.argv.includes("--patch-mac-bundle")) {
  prepareMacDevElectronBundle();
  process.exit(0);
}

main().catch((err) => {
  console.error("[electron:dev] Error:", err);
  cleanupAndExit(1);
});
