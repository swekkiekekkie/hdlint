import assert from "node:assert/strict";
import test from "node:test";
import { shouldIgnorePath } from "../config";
import { buildDocumentGraph, contentHashForText } from "../graph";
import { buildNormalizedHeaderText, DEFAULT_LINT_OPTIONS, fixMarkdownDocument, lintMarkdownDocument } from "../linter";
import { DocumentInput, HeaderField, HeaderValues } from "../types";

function markdownDocument(values: HeaderValues = {}, body = "# A"): string {
  const fields: Record<HeaderField, string> = {
    Status: values.Status ?? "Draft",
    Owner: values.Owner ?? "Project Manager",
    Reviewers: values.Reviewers ?? "Siem",
    "Last updated": values["Last updated"] ?? "2026-05-10",
    Milestone: values.Milestone ?? "M1",
    "Depends on": values["Depends on"] ?? "None",
    Supersedes: values.Supersedes ?? "None"
  };

  return [
    `- Status: ${fields.Status}`,
    `- Owner: ${fields.Owner}`,
    `- Reviewers: ${fields.Reviewers}`,
    `- Last updated: ${fields["Last updated"]}`,
    `- Milestone: ${fields.Milestone}`,
    `- Depends on: ${fields["Depends on"]}`,
    `- Supersedes: ${fields.Supersedes}`,
    "",
    body
  ].join("\n");
}

function plainMarkdownDocument(values: HeaderValues = {}, body = "# A"): string {
  return markdownDocument(values, body).replace(/^- /gm, "");
}

test("valid dated markdown references pass", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: markdownDocument({ "Depends on": "[B](b.md) [2026-05-09]" }, "# A")
    },
    {
      path: "docs/b.md",
      text: markdownDocument({ "Last updated": "2026-05-09" }, "# B")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents, DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);

  assert.deepEqual(diagnostics, []);
});

test("plain headers are accepted but reported as non-list headers", () => {
  const document: DocumentInput = {
    path: "docs/a.md",
    text: plainMarkdownDocument()
  };

  const graph = buildDocumentGraph("/tmp/workspace", [document], DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(document.path, document.text, graph, DEFAULT_LINT_OPTIONS);

  assert.equal(diagnostics.filter((diagnostic) => diagnostic.code === "header-not-list").length, 7);
});

test("missing headers can be explicitly allowed", () => {
  const document: DocumentInput = {
    path: "docs/freeform.md",
    text: ["# Freeform", "", "No metadata header yet."].join("\n")
  };
  const graph = buildDocumentGraph("/tmp/workspace", [document], DEFAULT_LINT_OPTIONS.schema);

  const diagnostics = lintMarkdownDocument(
    document.path,
    document.text,
    graph,
    { ...DEFAULT_LINT_OPTIONS, allowMissingHeaders: true }
  );

  assert.deepEqual(diagnostics, []);
});

test("raw path dependencies are reported and can be normalized", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: markdownDocument({ "Depends on": "b.md" }, "# A")
    },
    {
      path: "docs/b.md",
      text: markdownDocument({ "Last updated": "2026-05-09" }, "# B")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents, DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);
  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "raw-header-reference"));

  const header = buildNormalizedHeaderText(documents[0].path, documents[0].text, graph, "2026-05-10");
  assert.match(header, /^- Depends on: \[b\.md\]\(b\.md\) \[2026-05-09\]$/m);
});

test("stale dependency date is reported", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: markdownDocument({ "Depends on": "[B](b.md) [2026-05-01]" }, "# A")
    },
    {
      path: "docs/b.md",
      text: markdownDocument({ "Last updated": "2026-05-09" }, "# B")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents, DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);

  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "stale-reference-date"));
});

test("body or stable metadata changes require today's Last updated date", () => {
  const previousDocument: DocumentInput = {
    path: "docs/a.md",
    text: markdownDocument({ "Last updated": "2026-05-10" }, "# A\n\nOriginal body.")
  };
  const currentDocument: DocumentInput = {
    path: "docs/a.md",
    text: markdownDocument({ "Last updated": "2026-05-10" }, "# A\n\nChanged body.")
  };

  const previousGraph = buildDocumentGraph("/tmp/workspace", [previousDocument], DEFAULT_LINT_OPTIONS.schema);
  const graph = buildDocumentGraph("/tmp/workspace", [currentDocument], DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(
    currentDocument.path,
    currentDocument.text,
    graph,
    DEFAULT_LINT_OPTIONS,
    previousGraph,
    "2026-05-11"
  );

  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "stale-last-updated"));

  const fixed = fixMarkdownDocument(currentDocument.path, currentDocument.text, graph, "2026-05-11");
  assert.match(fixed, /^- Last updated: 2026-05-11$/m);
});

test("date-only Last updated changes are rejected and restored by autofix", () => {
  const previousDocument: DocumentInput = {
    path: "docs/a.md",
    text: markdownDocument({ "Last updated": "2026-05-10" }, "# A\n\nSame body.")
  };
  const currentDocument: DocumentInput = {
    path: "docs/a.md",
    text: markdownDocument({ "Last updated": "2026-05-11" }, "# A\n\nSame body.")
  };

  const previousGraph = buildDocumentGraph("/tmp/workspace", [previousDocument], DEFAULT_LINT_OPTIONS.schema);
  const graph = buildDocumentGraph("/tmp/workspace", [currentDocument], DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(
    currentDocument.path,
    currentDocument.text,
    graph,
    DEFAULT_LINT_OPTIONS,
    previousGraph,
    "2026-05-11"
  );

  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "unnecessary-last-updated-change"));

  const fixed = fixMarkdownDocument(currentDocument.path, currentDocument.text, graph, "2026-05-11", true, previousGraph);
  assert.match(fixed, /^- Last updated: 2026-05-10$/m);
});

test("reference date refreshes do not change the content hash", () => {
  const previous = markdownDocument({
    "Last updated": "2026-05-10",
    "Depends on": "[B](b.md) [2026-05-10]"
  });
  const current = markdownDocument({
    "Last updated": "2026-05-10",
    "Depends on": "[B](b.md) [2026-05-11]"
  });

  assert.equal(contentHashForText(current, DEFAULT_LINT_OPTIONS.schema), contentHashForText(previous, DEFAULT_LINT_OPTIONS.schema));
});

test("graph state is deterministic and portable", () => {
  const graph = buildDocumentGraph(
    "/tmp/workspace-a",
    [
      {
        path: "docs/a.md",
        text: markdownDocument()
      }
    ],
    DEFAULT_LINT_OPTIONS.schema
  );

  assert.equal(graph.workspaceRoot, ".");
  assert.equal(graph.generatedAt, "");
});

test("normalizer canonicalizes status casing", () => {
  const document: DocumentInput = {
    path: "docs/a.md",
    text: markdownDocument({ Status: "draft" }, "# A")
  };

  const graph = buildDocumentGraph("/tmp/workspace", [document], DEFAULT_LINT_OPTIONS.schema);
  const header = buildNormalizedHeaderText(document.path, document.text, graph, "2026-05-10");

  assert.match(header, /^- Status: Draft$/m);
});

test("full document fixer inserts a list header without deleting existing title", () => {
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

  const graph = buildDocumentGraph("/tmp/workspace", [document], DEFAULT_LINT_OPTIONS.schema);
  const fixed = fixMarkdownDocument(document.path, document.text, graph, "2026-05-10");

  assert.match(fixed, /^- Status: Draft\n/);
  assert.match(fixed, /\n\n# Title First\n\nBody\.$/);
});

test("full document fixer drops unresolvable local references", () => {
  const document: DocumentInput = {
    path: "docs/a.md",
    text: markdownDocument({ "Depends on": "missing.md" }, "# A")
  };

  const graph = buildDocumentGraph("/tmp/workspace", [document], DEFAULT_LINT_OPTIONS.schema);
  const fixed = fixMarkdownDocument(document.path, document.text, graph, "2026-05-10");

  assert.match(fixed, /^- Depends on: None$/m);

  const fixedGraph = buildDocumentGraph("/tmp/workspace", [{ ...document, text: fixed }], DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(document.path, fixed, fixedGraph, DEFAULT_LINT_OPTIONS);

  assert.deepEqual(diagnostics, []);
});

test("bare Markdown paths in body prose, lists, and tables are reported", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: markdownDocument(
        {},
        [
          "# A",
          "",
          "Read docs/b.md before review.",
          "- Follow docs/c.md",
          "| File |",
          "| --- |",
          "| docs/b.md |"
        ].join("\n")
      )
    },
    {
      path: "docs/b.md",
      text: markdownDocument({}, "# B")
    },
    {
      path: "docs/c.md",
      text: markdownDocument({}, "# C")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents, DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);

  assert.equal(diagnostics.filter((diagnostic) => diagnostic.code === "raw-markdown-path").length, 3);
});

test("body Markdown path scanner ignores existing links, urls, images, and code", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: markdownDocument(
        {},
        [
          "# A",
          "",
          "Read [B](docs/b.md) and ![Alt](docs/b.md).",
          "External https://example.com/docs/b.md is not local.",
          "Inline `docs/b.md` stays literal.",
          "",
          "```",
          "docs/b.md",
          "```",
          "",
          "A non-markdown path docs/b.txt is ignored."
        ].join("\n")
      )
    },
    {
      path: "docs/b.md",
      text: markdownDocument({}, "# B")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents, DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);

  assert.ok(!diagnostics.some((diagnostic) => diagnostic.code === "raw-markdown-path"));
});

test("safe autofix links resolvable bare body Markdown paths only", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: markdownDocument({}, "# A\n\nRead b.md and missing.md.")
    },
    {
      path: "docs/b.md",
      text: markdownDocument({}, "# B")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents, DEFAULT_LINT_OPTIONS.schema);
  const fixed = fixMarkdownDocument(documents[0].path, documents[0].text, graph, "2026-05-10");

  assert.match(fixed, /Read \[b\.md]\(b\.md\) and missing\.md\./);

  const fixedGraph = buildDocumentGraph("/tmp/workspace", [{ ...documents[0], text: fixed }, documents[1]], DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(documents[0].path, fixed, fixedGraph, DEFAULT_LINT_OPTIONS);
  assert.equal(diagnostics.filter((diagnostic) => diagnostic.code === "raw-markdown-path").length, 1);
});

test("raw header references are not double-reported as body Markdown paths", () => {
  const documents: DocumentInput[] = [
    {
      path: "docs/a.md",
      text: markdownDocument({ "Depends on": "b.md" }, "# A")
    },
    {
      path: "docs/b.md",
      text: markdownDocument({}, "# B")
    }
  ];

  const graph = buildDocumentGraph("/tmp/workspace", documents, DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(documents[0].path, documents[0].text, graph, DEFAULT_LINT_OPTIONS);

  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "raw-header-reference"));
  assert.ok(!diagnostics.some((diagnostic) => diagnostic.code === "raw-markdown-path"));
});

test("config ignore globs match workspace-relative markdown paths", () => {
  assert.equal(shouldIgnorePath("docs/initial/qna.md", ["docs/initial/**"]), true);
  assert.equal(shouldIgnorePath("docs/m1/problem.md", ["docs/initial/**"]), false);
  assert.equal(shouldIgnorePath("README.md", ["README.md"]), true);
});
