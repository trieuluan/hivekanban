import { spawnSync } from "node:child_process";

export function backendDevScript(noWatch, running, port) {
  // The health endpoint cannot tell whether cargo-watch owns the server.
  if (noWatch && running) {
    throw new Error(
      `Backend already running on :${port}. Cannot verify watch mode. Stop the existing dev server when agents are idle, then retry electron:dev:nowatch.`,
    );
  }
  if (running) return null;
  return noWatch ? "backend:dev:nowatch" : "backend:dev:watch";
}

// The debug server restores the shell value before launching agents.
// Keep any pre-.env value already recorded by scripts/electron-dev.sh.
function buildOverride(env, key, value) {
  const marker = "HIVEKANBAN_DEV_RESTORE_" + key;
  return {
    ...env,
    [key]: value,
    [marker]: env[marker] ?? (env[key] === undefined ? "" : "x" + env[key]),
  };
}

// Ask Cargo to select the wrapper. Probing sccache directly could start a
// daemon even on machines where the project uses a different compiler wrapper.
export function backendBuildEnv(
  cwd,
  env,
  platform = process.platform,
  run = spawnSync,
) {
  if (platform !== "darwin" || env.RUSTC_WRAPPER === "") return env;
  // Cargo can replay a stale rustc -vV failure from .rustc_info.json.
  // Bypass only that metadata for both the probe and the real build,
  // including cargo-watch restarts. Keep the configured compilation cache.
  const buildEnv = buildOverride(env, "CARGO_CACHE_RUSTC_INFO", "0");
  const probe = run(
    "cargo",
    ["tree", "--locked", "--offline", "--depth", "0", "--color", "never"],
    {
      cwd,
      env: buildEnv,
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
      timeout: 5000,
    },
  );
  // Only recover from a denied sccache compiler-version probe. Cargo should
  // report all other errors normally, including an invalid custom wrapper.
  if (
    probe.error ||
    probe.status !== 101 ||
    !/^error: process didn't exit successfully: `(?:\/[^\n`]*\/)?sccache (?:\/[^\n`]*\/)?rustc -vV`/m.test(
      probe.stderr,
    ) ||
    !/^sccache: error: (?:Operation not permitted \(os error 1\)|Permission denied \(os error 13\))$/m.test(
      probe.stderr,
    )
  )
    return buildEnv;

  console.warn(
    "[electron:dev] macOS denied the sccache compiler probe. Using rustc directly for this backend launch. The next launch will retry sccache.",
  );
  return buildOverride(buildEnv, "RUSTC_WRAPPER", "");
}
