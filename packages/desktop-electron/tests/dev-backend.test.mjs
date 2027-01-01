import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { backendBuildEnv, backendDevScript } from "../dev-backend.mjs";

test("normal development starts a watcher or reuses the running server", () => {
  assert.equal(backendDevScript(false, false, "3002"), "backend:dev:watch");
  assert.equal(backendDevScript(false, true, "3002"), null);
});

test("nowatch starts once and never silently inherits a watcher", () => {
  assert.equal(backendDevScript(true, false, "3002"), "backend:dev:nowatch");
  assert.throws(() => backendDevScript(true, true, "3102"), /:3102/);
});

const failure = {
  status: 101,
  stderr: [
    "error: process didn't exit successfully: `/tools/bin/sccache /Tool Chains/stable/bin/rustc -vV` (exit status: 2)",
    "--- stderr",
    "sccache: error: Operation not permitted (os error 1)",
  ].join("\n"),
};

test("a denied sccache probe affects only the backend and is retried on the next launch", () => {
  const env = Object.freeze({ BACKEND_PORT: "3102" });
  const result = backendBuildEnv(
    "/repo",
    env,
    "darwin",
    (cmd, args, options) => {
      assert.equal(cmd, "cargo");
      assert.ok(args.includes("--locked") && args.includes("--offline"));
      assert.equal(options.cwd, "/repo");
      assert.equal(options.env.CARGO_CACHE_RUSTC_INFO, "0");
      assert.ok(options.timeout > 0);
      return failure;
    },
  );
  assert.deepEqual(result, {
    BACKEND_PORT: "3102",
    CARGO_CACHE_RUSTC_INFO: "0",
    HIVEKANBAN_DEV_RESTORE_CARGO_CACHE_RUSTC_INFO: "",
    RUSTC_WRAPPER: "",
    HIVEKANBAN_DEV_RESTORE_RUSTC_WRAPPER: "",
  });
  const retry = backendBuildEnv("/repo", env, "darwin", () => ({ status: 0 }));
  assert.equal(retry.RUSTC_WRAPPER, undefined);
  assert.equal(retry.CARGO_CACHE_RUSTC_INFO, "0");
});

test("the debug server receives the original shell or pre-dotenv wrapper", () => {
  const wrapper = "/tools/bin/sccache";
  const denied = () => ({
    ...failure,
    stderr: failure.stderr.replace(
      "Operation not permitted (os error 1)",
      "Permission denied (os error 13)",
    ),
  });
  for (const original of [undefined, "", "x", "x/custom wrapper"]) {
    const env = { RUSTC_WRAPPER: wrapper };
    if (original !== undefined)
      env.HIVEKANBAN_DEV_RESTORE_RUSTC_WRAPPER = original;
    const result = backendBuildEnv("/repo", env, "darwin", denied);
    assert.equal(result.RUSTC_WRAPPER, "");
    assert.equal(
      result.HIVEKANBAN_DEV_RESTORE_RUSTC_WRAPPER,
      original ?? "x" + wrapper,
    );
  }
});

test("skip disabled wrappers and other platforms, leave unrelated errors to Cargo", () => {
  const skip = () => assert.fail("unexpected Cargo probe");
  const disabled = { RUSTC_WRAPPER: "" };
  assert.equal(backendBuildEnv(".", disabled, "darwin", skip), disabled);
  const env = {};
  assert.equal(backendBuildEnv(".", env, "linux", skip), env);
  for (const change of [
    { status: 0 },
    { error: new Error("timeout") },
    { stderr: failure.stderr.replace("/sccache ", "/another-wrapper ") },
    { stderr: failure.stderr.replace(" -vV", " --crate-name app") },
    {
      stderr: failure.stderr.replace(
        "Operation not permitted (os error 1)",
        "disk full",
      ),
    },
    { stderr: "error: could not load Cargo.lock" },
  ]) {
    const build = backendBuildEnv(".", env, "darwin", () => ({
      ...failure,
      ...change,
    }));
    assert.equal(build.CARGO_CACHE_RUSTC_INFO, "0");
    assert.equal(build.RUSTC_WRAPPER, undefined);
    assert.equal(build.HIVEKANBAN_DEV_RESTORE_RUSTC_WRAPPER, undefined);
  }
});

test("probe and backend bypass the same stale metadata and preserve the caller's settings", () => {
  for (const initial of [undefined, "", "0", "1"]) {
    const env = Object.freeze({
      RUSTC_WRAPPER: "/tools/sccache",
      CARGO_TARGET_DIR: "/target",
      CARGO_CACHE_RUSTC_INFO: initial,
    });
    let probed;
    const result = backendBuildEnv(".", env, "darwin", (_, args, options) => {
      probed = options.env;
      return { status: 0 };
    });
    assert.equal(result, probed);
    assert.equal(result.CARGO_CACHE_RUSTC_INFO, "0");
    assert.equal(
      result.HIVEKANBAN_DEV_RESTORE_CARGO_CACHE_RUSTC_INFO,
      initial === undefined ? "" : "x" + initial,
    );
    assert.equal(result.RUSTC_WRAPPER, env.RUSTC_WRAPPER);
    assert.equal(result.CARGO_TARGET_DIR, env.CARGO_TARGET_DIR);
  }
  for (const saved of ["", "x", "x1"]) {
    const env = {
      CARGO_CACHE_RUSTC_INFO: "1",
      HIVEKANBAN_DEV_RESTORE_CARGO_CACHE_RUSTC_INFO: saved,
    };
    const result = backendBuildEnv(".", env, "darwin", () => failure);
    assert.equal(result.HIVEKANBAN_DEV_RESTORE_CARGO_CACHE_RUSTC_INFO, saved);
    assert.equal(result.CARGO_CACHE_RUSTC_INFO, "0");
    assert.equal(result.RUSTC_WRAPPER, "");
  }
});

// Have Cargo create its own cache format. Only the first wrapper call fails.
test(
  "cargo run recovers from a cached compiler denial with the original wrapper",
  {
    skip: process.platform !== "darwin",
  },
  (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "electron-rustc-info-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, "src"));
    mkdirSync(join(cwd, "target"));
    writeFileSync(
      join(cwd, "Cargo.toml"),
      '[package]\nname="probe"\nversion="0.1.0"\nedition="2021"\n',
    );
    writeFileSync(join(cwd, "src/main.rs"), 'fn main(){println!("ready")}');
    const wrapper = join(cwd, "sccache");
    writeFileSync(
      wrapper,
      `#!/bin/sh
if [ "$2" = "-vV" ] && [ -f deny ]; then
  echo 'sccache: error: Operation not permitted (os error 1)' >&2
  exit 2
fi
exec "$@"
`,
      { mode: 0o700 },
    );
    const env = {
      ...process.env,
      RUSTC_WRAPPER: wrapper,
      CARGO_TARGET_DIR: join(cwd, "target"),
      CARGO_CACHE_RUSTC_INFO: "1",
    };
    const run = (env) =>
      spawnSync("cargo", ["run", "--offline"], {
        cwd,
        env,
        encoding: "utf8",
        timeout: 30000,
      });
    const deny = join(cwd, "deny");
    writeFileSync(deny, "");
    const denied = run(env);
    assert.match(denied.stderr, /sccache: error: Operation not permitted/);
    rmSync(deny);
    // Even after the wrapper recovers, the normal build still sees the denial.
    assert.match(run(env).stderr, /sccache: error: Operation not permitted/);
    const build = backendBuildEnv(cwd, env);
    assert.equal(build.RUSTC_WRAPPER, wrapper);
    assert.equal(build.CARGO_CACHE_RUSTC_INFO, "0");
    const recovered = run(build);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.equal(recovered.stdout.trim(), "ready");
  },
);
