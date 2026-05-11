import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("CLI summary reports ignored and allowed headerless Markdown counts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-cli-summary-"));
  fs.mkdirSync(path.join(dir, "docs", "ignored"), { recursive: true });
  fs.mkdirSync(path.join(dir, "docs", "freeform"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "hdlinter.conf.json"),
    `${JSON.stringify({ ignore: ["docs/ignored/**"], allowMissingHeaders: true })}\n`
  );
  fs.writeFileSync(
    path.join(dir, "docs", "a.md"),
    [
      "- Status: Draft",
      "- Owner: PM",
      "- Reviewers: Siem",
      "- Last updated: 2026-05-10",
      "- Milestone: M1",
      "- Depends on: None",
      "- Supersedes: None",
      "",
      "# A"
    ].join("\n")
  );
  fs.writeFileSync(path.join(dir, "docs", "ignored", "skip.md"), "# Ignored\n");
  fs.writeFileSync(path.join(dir, "docs", "freeform", "note.md"), "# Freeform\n");

  const cliPath = path.resolve(__dirname, "..", "cli.js");
  const result = spawnSync(process.execPath, [cliPath, dir], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" }
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /Checked 1 Markdown file: 0 errors, 0 warnings, 1 ignored, 1 document without header \(allowed\)\./
  );
});
