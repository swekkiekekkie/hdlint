import assert from "node:assert/strict";
import test from "node:test";
import { createColorizer, shouldUseColor } from "../cliColor";

test("shouldUseColor honors TTY, NO_COLOR, and FORCE_COLOR", () => {
  assert.equal(shouldUseColor("stdout", { stdoutIsTTY: true, env: {} }), true);
  assert.equal(shouldUseColor("stdout", { stdoutIsTTY: false, env: {} }), false);
  assert.equal(shouldUseColor("stdout", { stdoutIsTTY: true, env: { NO_COLOR: "1" } }), false);
  assert.equal(shouldUseColor("stdout", { stdoutIsTTY: false, env: { FORCE_COLOR: "1" } }), true);
  assert.equal(shouldUseColor("stdout", { stdoutIsTTY: true, env: { FORCE_COLOR: "0" } }), false);
});

test("createColorizer wraps output only when enabled", () => {
  assert.equal(createColorizer(false).red("error"), "error");
  assert.equal(createColorizer(true).red("error"), "\x1b[31merror\x1b[39m");
});
