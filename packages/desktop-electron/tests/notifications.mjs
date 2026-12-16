import { buildSync } from "esbuild";
import electron from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

if (process.platform !== "darwin") throw Error("Requires macOS");
const dir = mkdtempSync(join(tmpdir(), "hive-notification-test-"));
try {
  buildSync({
    entryPoints: ["src/notifications.ts", "src/preload.ts"],
    platform: "node",
    bundle: true,
    external: ["electron"],
    outdir: dir,
    outExtension: { ".js": ".cjs" },
  });
  const env = { ...process.env, TEST_DIR: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electron, ["tests/notification-host.cjs"], {
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
