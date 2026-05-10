import assert from "node:assert/strict";
import test from "node:test";
import { buildDocumentGraph } from "../graph";
import { buildNormalizedHeaderText, fixMarkdownDocument, lintMarkdownDocument } from "../linter";
import { DEFAULT_LINT_OPTIONS, DocumentInput } from "../types";

test("valid dated markdown references pass", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: [
        "Status: Draft",
        "Owner: Project Manager",
        "Reviewers: Siem",
        "Last updated: 2026-05-10",
        "Milestone: M1",
        "Depends on: [B](b.md) [2026-05-09]",
        "Supersedes: None",
        "",
        "# A"
      ].join("\n")
    },
    {
      path: "docs/b.md",
      text: [
        "Status: Draft",
        "Owner: Project Manager",
        "Reviewers: Siem",
        "Last updated: 2026-05-09",
        "Milestone: M1",
        "Depends on: None",
        "Supersedes: None",
        "",
        "# B"
      ].join("\n")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);

  assert.deepEqual(diagnostics, []);
});

test("raw path dependencies are reported and can be normalized", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: [
        "Status: Draft",
        "Owner: Project Manager",
        "Reviewers: Siem",
        "Last updated: 2026-05-10",
        "Milestone: M1",
        "Depends on: b.md",
        "Supersedes: None",
        "",
        "# A"
      ].join("\n")
    },
    {
      path: "docs/b.md",
      text: [
        "Status: Draft",
        "Owner: Project Manager",
        "Reviewers: Siem",
        "Last updated: 2026-05-09",
        "Milestone: M1",
        "Depends on: None",
        "Supersedes: None",
        "",
        "# B"
      ].join("\n")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);
  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "raw-header-reference"));

  const header = buildNormalizedHeaderText(documents[0].path, documents[0].text, graph, "2026-05-10");
  assert.match(header, /Depends on: \[b\.md\]\(b\.md\) \[2026-05-09\]/);
});

test("stale dependency date is reported", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: [
        "Status: Draft",
        "Owner: Project Manager",
        "Reviewers: Siem",
        "Last updated: 2026-05-10",
        "Milestone: M1",
        "Depends on: [B](b.md) [2026-05-01]",
        "Supersedes: None",
        "",
        "# A"
      ].join("\n")
    },
    {
      path: "docs/b.md",
      text: [
        "Status: Draft",
        "Owner: Project Manager",
        "Reviewers: Siem",
        "Last updated: 2026-05-09",
        "Milestone: M1",
        "Depends on: None",
        "Supersedes: None",
        "",
        "# B"
      ].join("\n")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);

  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "stale-reference-date"));
});

test("normalizer canonicalizes status casing", () => {
  const document: DocumentInput = {
    path: "docs/a.md",
    text: [
      "Status: draft",
      "Owner: Project Manager",
      "Reviewers: Siem",
      "Last updated: 2026-05-10",
      "Milestone: M1",
      "Depends on: None",
      "Supersedes: None",
      "",
      "# A"
    ].join("\n")
  };

  const graph = buildDocumentGraph("/tmp/workspace", [document]);
  const header = buildNormalizedHeaderText(document.path, document.text, graph, "2026-05-10");

  assert.match(header, /^Status: Draft/m);
});

test("full document fixer inserts header without deleting existing title", () => {
  const document: DocumentInput = {
    path: "docs/title-first.md",
    text: [
      "# Title First",
      "",
      "Status: draft",
      "Owner: Project Manager",
      "Reviewers: Siem",
      "Last updated: not-a-date",
      "Milestone: M1",
      "Depends on: None",
      "Supersedes: None",
      "",
      "Body."
    ].join("\n")
  };

  const graph = buildDocumentGraph("/tmp/workspace", [document]);
  const fixed = fixMarkdownDocument(document.path, document.text, graph, "2026-05-10");

  assert.match(fixed, /^Status: Draft\n/);
  assert.match(fixed, /\n\n# Title First\n/);
  assert.match(fixed, /\nBody\.$/);
});

test("full document fixer drops unresolvable local references", () => {
  const document: DocumentInput = {
    path: "docs/a.md",
    text: [
      "Status: Draft",
      "Owner: Project Manager",
      "Reviewers: Siem",
      "Last updated: 2026-05-10",
      "Milestone: M1",
      "Depends on: missing.md",
      "Supersedes: None",
      "",
      "# A"
    ].join("\n")
  };

  const graph = buildDocumentGraph("/tmp/workspace", [document]);
  const fixed = fixMarkdownDocument(document.path, document.text, graph, "2026-05-10");

  assert.match(fixed, /Depends on: None/);

  const fixedGraph = buildDocumentGraph("/tmp/workspace", [{ ...document, text: fixed }]);
  const diagnostics = lintMarkdownDocument(document.path, fixed, fixedGraph, DEFAULT_LINT_OPTIONS);

  assert.deepEqual(diagnostics, []);
});
