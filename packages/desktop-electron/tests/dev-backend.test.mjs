import assert from "node:assert/strict";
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
    RUSTC_WRAPPER: "",
    HIVEKANBAN_DEV_RESTORE_RUSTC_WRAPPER: "",
  });
  assert.equal(
    backendBuildEnv("/repo", env, "darwin", () => ({ status: 0 })),
    env,
  );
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
    assert.equal(
      backendBuildEnv(".", env, "darwin", () => ({ ...failure, ...change })),
      env,
    );
  }
});
