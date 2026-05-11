import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFIG_FILE_NAME, addIgnorePattern, findProjectRoot, loadWorkspaceConfig } from "../config";
import { collectMarkdownDocuments } from "../markdownDocuments";
import { DEFAULT_LINT_OPTIONS } from "../linter";

test("addIgnorePattern merges ignore without dropping schema keys", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-cfg-"));
  const cfgPath = path.join(dir, CONFIG_FILE_NAME);
  const payload = {
    ignore: [],
    allowMissingHeaders: false,
    schemaVersion: 1,
    statuses: ["Draft", "In Review", "Approved", "Superseded"],
    stripUnknownHeaderFields: true,
    fieldAliases: { Milestone: "Milestone" },
    header: { format: "markdown-list", fields: [] as unknown[] }
  };
  fs.writeFileSync(cfgPath, `${JSON.stringify(payload, null, 2)}\n`);

  addIgnorePattern(dir, "vendor/**/*.md");

  const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.stripUnknownHeaderFields, true);
  assert.deepEqual(parsed.statuses, ["Draft", "In Review", "Approved", "Superseded"]);
  assert.ok(Array.isArray(parsed.ignore) && (parsed.ignore as string[]).includes("vendor/**/*.md"));
});

test("invalid JSON in config surfaces schemaErrors instead of throwing from loadWorkspaceConfig", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-badcfg-"));
  fs.writeFileSync(path.join(dir, CONFIG_FILE_NAME), "{ not-json");

  const wc = loadWorkspaceConfig(dir);
  assert.ok(wc.schemaErrors.length > 0);
  assert.ok(wc.schemaErrors.some((message) => message.includes("Invalid JSON")));
});

test("empty config marker parses as default config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-emptycfg-"));
  fs.writeFileSync(path.join(dir, CONFIG_FILE_NAME), "");

  const wc = loadWorkspaceConfig(dir);
  assert.equal(wc.configFound, true);
  assert.equal(wc.createdConfig, false);
  assert.equal(wc.runtime.allowMissingHeaders, false);
  assert.deepEqual(wc.runtime.ignore, []);
  assert.deepEqual(wc.schemaErrors, []);
});

test("loadWorkspaceConfig stays disabled when no marker exists and creation is not requested", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-nocfg-"));

  const wc = loadWorkspaceConfig(dir, { searchUp: true, createIfMissing: false });

  assert.equal(wc.configFound, false);
  assert.equal(wc.createdConfig, false);
  assert.equal(fs.existsSync(path.join(dir, CONFIG_FILE_NAME)), false);
});

test("CLI-style config bootstrap writes an empty marker at nearest package root", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-bootstrap-"));
  const projectRoot = path.join(dir, "project");
  const nested = path.join(projectRoot, "docs", "nested");
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(projectRoot, "package.json"), "{}\n");

  const wc = loadWorkspaceConfig(nested, { searchUp: true, createIfMissing: true });
  const cfgPath = path.join(projectRoot, CONFIG_FILE_NAME);

  assert.equal(wc.configFound, true);
  assert.equal(wc.createdConfig, true);
  assert.equal(wc.workspaceRoot, projectRoot);
  assert.equal(wc.runtime.configPath, cfgPath);
  assert.equal(fs.readFileSync(cfgPath, "utf8"), "");
});

test("CLI-style config bootstrap falls back to cwd when no package or git root exists", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-bootstrap-cwd-"));

  const wc = loadWorkspaceConfig(dir, { searchUp: true, createIfMissing: true });

  assert.equal(wc.workspaceRoot, dir);
  assert.equal(wc.runtime.configPath, path.join(dir, CONFIG_FILE_NAME));
  assert.equal(fs.readFileSync(path.join(dir, CONFIG_FILE_NAME), "utf8"), "");
});

test("findProjectRoot prefers the nearest package or git marker", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-root-"));
  const gitRoot = path.join(dir, "repo");
  const packageRoot = path.join(gitRoot, "packages", "one");
  const nested = path.join(packageRoot, "docs");
  fs.mkdirSync(path.join(gitRoot, ".git"), { recursive: true });
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(packageRoot, "package.json"), "{}\n");

  assert.equal(findProjectRoot(nested), packageRoot);
});

test("collectMarkdownDocuments counts ignored and allowed headerless Markdown files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdlinter-collect-"));
  fs.mkdirSync(path.join(dir, "docs", "ignored"), { recursive: true });
  fs.mkdirSync(path.join(dir, "docs", "freeform"), { recursive: true });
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

  const collection = await collectMarkdownDocuments(
    dir,
    ["docs/ignored/**"],
    true,
    DEFAULT_LINT_OPTIONS.schema
  );

  assert.equal(collection.documents.length, 1);
  assert.equal(collection.ignoredCount, 1);
  assert.equal(collection.headerlessAllowedCount, 1);
});
