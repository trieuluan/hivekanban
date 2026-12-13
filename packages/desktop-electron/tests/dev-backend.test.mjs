import assert from "node:assert/strict";
import test from "node:test";
import { backendDevScript } from "../dev-backend.mjs";

test("normal development starts a watcher or reuses the running server", () => {
  assert.equal(backendDevScript(false, false, "3002"), "backend:dev:watch");
  assert.equal(backendDevScript(false, true, "3002"), null);
});

test("nowatch starts once and never silently inherits a watcher", () => {
  assert.equal(backendDevScript(true, false, "3002"), "backend:dev:nowatch");
  assert.throws(() => backendDevScript(true, true, "3102"), /:3102/);
});
