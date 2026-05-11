import assert from "node:assert/strict";
import test from "node:test";
import { buildDocumentGraph, contentHashForText } from "../graph";
import { DEFAULT_LINT_OPTIONS, fixMarkdownDocument, lintMarkdownDocument } from "../linter";
import { resolveHeaderSchema } from "../schema";
import type { DocumentInput } from "../types";

function standardHeader(extraBeforeBlank = ""): string {
  return [
    `- Status: Draft`,
    `- Owner: PM`,
    `- Reviewers: Siem`,
    `- Last updated: 2026-05-10`,
    `- Milestone: M1`,
    `- Depends on: None`,
    `- Supersedes: None`,
    extraBeforeBlank,
    ``,
    `# Body`
  ].join("\n");
}

test("unknown consecutive header field emits header-unknown-field", () => {
  const text = standardHeader(`- LegacyExtra: remove-me`);
  const doc: DocumentInput = { path: "docs/a.md", text };
  const graph = buildDocumentGraph("/tmp/w", [doc], DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(doc.path, doc.text, graph, DEFAULT_LINT_OPTIONS);

  assert.ok(diagnostics.some((d) => d.code === "header-unknown-field"));
});

test("safe autofix does not strip unknown header fields", () => {
  const text = standardHeader(`- LegacyExtra: remove-me`);
  const doc: DocumentInput = { path: "docs/a.md", text };
  const graph = buildDocumentGraph("/tmp/w", [doc], DEFAULT_LINT_OPTIONS.schema);

  const fixed = fixMarkdownDocument(doc.path, doc.text, graph, "2026-05-10", true, undefined, DEFAULT_LINT_OPTIONS.schema, {
    fixLevel: "safe"
  });

  assert.equal(fixed, text);
});

test("review autofix strips unknown header fields", () => {
  const text = standardHeader(`- LegacyExtra: remove-me`);
  const doc: DocumentInput = { path: "docs/a.md", text };
  const graph = buildDocumentGraph("/tmp/w", [doc], DEFAULT_LINT_OPTIONS.schema);

  const fixed = fixMarkdownDocument(doc.path, doc.text, graph, "2026-05-10", true, undefined, DEFAULT_LINT_OPTIONS.schema, {
    fixLevel: "review"
  });

  assert.ok(!fixed.includes("LegacyExtra"));
  assert.match(fixed, /^- Status: Draft/m);
  assert.match(fixed, /\n\n# Body$/);
});

test("missing required consecutive field emits header-missing-field", () => {
  const text = [
    `- Status: Draft`,
    `- Owner: PM`,
    `- Reviewers: Siem`,
    `- Last updated: 2026-05-10`,
    `- Milestone: M1`,
    `- Depends on: None`,
    ``,
    `# Body`
  ].join("\n");

  const doc: DocumentInput = { path: "docs/a.md", text };
  const graph = buildDocumentGraph("/tmp/w", [doc], DEFAULT_LINT_OPTIONS.schema);
  const diagnostics = lintMarkdownDocument(doc.path, doc.text, graph, DEFAULT_LINT_OPTIONS);

  assert.ok(diagnostics.some((d) => d.code === "header-missing-field"));
});

test("content hash stable slice tracks schema stable fields", () => {
  const text = standardHeader();
  const baseHash = contentHashForText(text, DEFAULT_LINT_OPTIONS.schema);

  const extendedConfig = {
    schemaVersion: 1,
    statuses: ["Draft", "In Review", "Approved", "Superseded"],
    header: {
      fields: [
        { name: "Status", type: "enum", required: true, values: ["Draft", "In Review", "Approved", "Superseded"], freshness: "stable" },
        { name: "Owner", type: "string", required: true, freshness: "stable" },
        { name: "Reviewers", type: "string-list", required: true, freshness: "stable" },
        { name: "Last updated", type: "date", required: true, role: "lastUpdated", freshness: "volatile" },
        { name: "Milestone", type: "string", required: true, freshness: "stable" },
        { name: "Depends on", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "dependsOn" },
        { name: "Supersedes", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "supersedes" },
        { name: "ExtraStable", type: "string", required: true, freshness: "stable", defaultFixValue: "TODO" }
      ]
    }
  };

  const { schema: extendedSchema, errors } = resolveHeaderSchema(extendedConfig as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const mismatchHash = contentHashForText(text, extendedSchema);
  assert.notEqual(mismatchHash, baseHash);
});

test("optional header field omitted does not emit header-missing-field", () => {
  const optionalNoteConfig = {
    schemaVersion: 1,
    statuses: ["Draft", "In Review", "Approved", "Superseded"],
    header: {
      fields: [
        { name: "Status", type: "enum", required: true, values: ["Draft", "In Review", "Approved", "Superseded"], freshness: "stable" },
        { name: "Owner", type: "string", required: true, freshness: "stable" },
        { name: "Reviewers", type: "string-list", required: true, freshness: "stable" },
        { name: "Last updated", type: "date", required: true, role: "lastUpdated", freshness: "volatile" },
        { name: "Milestone", type: "string", required: true, freshness: "stable" },
        { name: "Depends on", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "dependsOn" },
        { name: "Supersedes", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "supersedes" },
        { name: "Optional note", type: "string", required: false, freshness: "ignored" }
      ]
    }
  };

  const { schema, errors } = resolveHeaderSchema(optionalNoteConfig as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const doc: DocumentInput = { path: "docs/a.md", text: standardHeader() };
  const graph = buildDocumentGraph("/tmp/w", [doc], schema);
  const diagnostics = lintMarkdownDocument(doc.path, doc.text, graph, { ...DEFAULT_LINT_OPTIONS, schema });

  assert.ok(!diagnostics.some((d) => d.code === "header-missing-field"));
});

test("Last updated alias matches canonical field order for strict headers", () => {
  const aliasCfg = { fieldAliases: { Updated: "Last updated" } };
  const { schema, errors } = resolveHeaderSchema(aliasCfg as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const aliasedText = [
    `- Status: Draft`,
    `- Owner: PM`,
    `- Reviewers: Siem`,
    `- Updated: 2026-05-10`,
    `- Milestone: M1`,
    `- Depends on: None`,
    `- Supersedes: None`,
    ``,
    `# Body`
  ].join("\n");

  const doc: DocumentInput = { path: "docs/a.md", text: aliasedText };
  const graph = buildDocumentGraph("/tmp/w", [doc], schema);
  const diagnostics = lintMarkdownDocument(doc.path, doc.text, graph, { ...DEFAULT_LINT_OPTIONS, schema });

  assert.ok(!diagnostics.some((d) => d.code === "invalid-field-order"));
});

test("aliased Last updated line preserves content hash vs canonical spelling", () => {
  const aliasCfg = { fieldAliases: { Updated: "Last updated" } };
  const { schema, errors } = resolveHeaderSchema(aliasCfg as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const canonical = standardHeader();
  const aliased = [
    `- Status: Draft`,
    `- Owner: PM`,
    `- Reviewers: Siem`,
    `- Updated: 2026-05-10`,
    `- Milestone: M1`,
    `- Depends on: None`,
    `- Supersedes: None`,
    ``,
    `# Body`
  ].join("\n");

  assert.equal(contentHashForText(canonical, schema), contentHashForText(aliased, schema));
});

test("reference-list rejects None", () => {
  const cfg = {
    schemaVersion: 1,
    statuses: ["Draft", "In Review", "Approved", "Superseded"],
    header: {
      fields: [
        { name: "Status", type: "enum", required: true, values: ["Draft", "In Review", "Approved", "Superseded"], freshness: "stable" },
        { name: "Owner", type: "string", required: true, freshness: "stable" },
        { name: "Reviewers", type: "string-list", required: true, freshness: "stable" },
        { name: "Last updated", type: "date", required: true, role: "lastUpdated", freshness: "volatile" },
        { name: "Milestone", type: "string", required: true, freshness: "stable" },
        { name: "Depends on", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "dependsOn" },
        { name: "Supersedes", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "supersedes" },
        { name: "Evidence", type: "reference-list", required: true, freshness: "ignored" }
      ]
    }
  };

  const { schema, errors } = resolveHeaderSchema(cfg as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const text = standardHeader("- Evidence: None");
  const doc: DocumentInput = { path: "docs/a.md", text };
  const graph = buildDocumentGraph("/tmp/w", [doc], schema);
  const diagnostics = lintMarkdownDocument(doc.path, doc.text, graph, { ...DEFAULT_LINT_OPTIONS, schema });

  assert.ok(diagnostics.some((d) => d.code === "raw-header-reference"));
});

test("optional reference-list omitted skips validation", () => {
  const cfg = {
    schemaVersion: 1,
    statuses: ["Draft", "In Review", "Approved", "Superseded"],
    header: {
      fields: [
        { name: "Status", type: "enum", required: true, values: ["Draft", "In Review", "Approved", "Superseded"], freshness: "stable" },
        { name: "Owner", type: "string", required: true, freshness: "stable" },
        { name: "Reviewers", type: "string-list", required: true, freshness: "stable" },
        { name: "Last updated", type: "date", required: true, role: "lastUpdated", freshness: "volatile" },
        { name: "Milestone", type: "string", required: true, freshness: "stable" },
        { name: "Depends on", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "dependsOn" },
        { name: "Supersedes", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "supersedes" },
        { name: "Evidence", type: "reference-list", required: false, freshness: "ignored" }
      ]
    }
  };

  const { schema, errors } = resolveHeaderSchema(cfg as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const doc: DocumentInput = { path: "docs/a.md", text: standardHeader() };
  const graph = buildDocumentGraph("/tmp/w", [doc], schema);
  const diagnostics = lintMarkdownDocument(doc.path, doc.text, graph, { ...DEFAULT_LINT_OPTIONS, schema });

  assert.ok(!diagnostics.some((d) => d.code === "empty-reference-field"));
});

function headerWithOptionalMiddleOmitted(lastUpdated: string): string {
  return [
    `- Status: Draft`,
    `- Owner: PM`,
    `- Reviewers: Siem`,
    `- Last updated: ${lastUpdated}`,
    `- Milestone: M1`,
    `- Depends on: None`,
    `- Supersedes: None`,
    ``,
    `# Body`
  ].join("\n");
}

const optionalMiddleSchemaConfig = {
  schemaVersion: 1,
  statuses: ["Draft", "In Review", "Approved", "Superseded"],
  header: {
    fields: [
      { name: "Status", type: "enum", required: true, values: ["Draft", "In Review", "Approved", "Superseded"], freshness: "stable" },
      { name: "Owner", type: "string", required: true, freshness: "stable" },
      { name: "Reviewers", type: "string-list", required: true, freshness: "stable" },
      { name: "Last updated", type: "date", required: true, role: "lastUpdated", freshness: "volatile" },
      { name: "Milestone", type: "string", required: true, freshness: "stable" },
      { name: "Optional note", type: "string", required: false, freshness: "ignored" },
      { name: "Depends on", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "dependsOn" },
      { name: "Supersedes", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "supersedes" }
    ]
  }
};

test("content hash ignores Last updated when optional middle field is omitted", () => {
  const { schema, errors } = resolveHeaderSchema(optionalMiddleSchemaConfig as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const a = headerWithOptionalMiddleOmitted("2026-01-01");
  const b = headerWithOptionalMiddleOmitted("2026-05-10");

  assert.equal(contentHashForText(a, schema), contentHashForText(b, schema));
});

test("autofix does not insert omitted optional middle field", () => {
  const { schema, errors } = resolveHeaderSchema(optionalMiddleSchemaConfig as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const text = headerWithOptionalMiddleOmitted("2026-05-10");
  const doc: DocumentInput = { path: "docs/a.md", text };
  const graph = buildDocumentGraph("/tmp/w", [doc], schema);
  const diagnostics = lintMarkdownDocument(doc.path, doc.text, graph, { ...DEFAULT_LINT_OPTIONS, schema });
  assert.ok(!diagnostics.some((d) => d.severity === "error"));

  const fixed = fixMarkdownDocument(doc.path, doc.text, graph, "2026-05-10", true, undefined, schema);
  assert.ok(!fixed.includes("Optional note"));
});

test("autofix does not materialize trailing optional field when omitted", () => {
  const optionalNoteConfig = {
    schemaVersion: 1,
    statuses: ["Draft", "In Review", "Approved", "Superseded"],
    header: {
      fields: [
        { name: "Status", type: "enum", required: true, values: ["Draft", "In Review", "Approved", "Superseded"], freshness: "stable" },
        { name: "Owner", type: "string", required: true, freshness: "stable" },
        { name: "Reviewers", type: "string-list", required: true, freshness: "stable" },
        { name: "Last updated", type: "date", required: true, role: "lastUpdated", freshness: "volatile" },
        { name: "Milestone", type: "string", required: true, freshness: "stable" },
        { name: "Depends on", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "dependsOn" },
        { name: "Supersedes", type: "none-or-reference-list", required: true, freshness: "stable-targets", edgeKind: "supersedes" },
        { name: "Optional note", type: "string", required: false, freshness: "ignored" }
      ]
    }
  };

  const { schema, errors } = resolveHeaderSchema(optionalNoteConfig as Record<string, unknown>);
  assert.equal(errors.length, 0);

  const text = standardHeader();
  const doc: DocumentInput = { path: "docs/a.md", text };
  const graph = buildDocumentGraph("/tmp/w", [doc], schema);

  const fixed = fixMarkdownDocument(doc.path, doc.text, graph, "2026-05-10", true, undefined, schema);
  assert.ok(!fixed.includes("Optional note"));
});
