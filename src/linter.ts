import { compareIsoDate, isValidIsoDate, parseHeader, parseReferenceValue, resolveCanonicalFieldName, resolveReferenceTarget, splitLines, todayIso } from "./header";
import type { ResolvedField } from "./schema";
import { contentHashForText } from "./graph";
import { markdownPathDiagnostics } from "./markdownPaths";
import {
  buildNormalizedHeaderTextFromSchema,
  fixMarkdownDocumentWithSchema,
  headerBlockEndLineExclusive,
  headerStructureDiagnostics,
  mergeCanonicalHeaderValues,
  normalizeReferenceValue as normalizeReferenceValueFromSchema,
  type MarkdownFixOptions
} from "./reconcile";
import { defaultResolvedSchema } from "./schema";
import { DocumentGraph, LintDiagnostic, LintOptions } from "./types";

const EMPTY_RANGE = { character: 0, endCharacter: 1 };

export const DEFAULT_LINT_OPTIONS: LintOptions = {
  allowedStatuses: ["Draft", "In Review", "Approved", "Superseded"],
  requireReferenceDates: true,
  warnWhenDependencyNewer: true,
  validateSupersedesNotNewer: true,
  requireListHeader: true,
  allowMissingHeaders: false,
  schema: defaultResolvedSchema()
};

export function lintMarkdownDocument(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  options: LintOptions,
  previousGraph?: DocumentGraph,
  today: string = todayIso()
): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  const schema = options.schema;
  const lines = splitLines(text);
  const header = parseHeader(text, schema);
  const merged = mergeCanonicalHeaderValues(text, schema);

  const lastUpdatedField = schema.fields.find((f) => f.role === "lastUpdated");

  if (!header.hasHeaderStart && options.allowMissingHeaders) {
    return diagnostics;
  }

  diagnostics.push(...headerStructureDiagnostics(text, schema));

  if (!header.hasHeaderStart && diagnostics.length === 0) {
    diagnostics.push(diagnostic("missing-header", "error", "Markdown file must start with a document metadata header.", 0, 0, 1));
    return diagnostics;
  }

  if (!header.hasHeaderStart) {
    return diagnostics;
  }

  for (const headerLine of header.lines) {
    const expected = headerLine.expectedField;
    const rawLength = headerLine.raw.length || 1;
    const actualCanon =
      headerLine.actualField !== undefined ? resolveCanonicalFieldName(schema, headerLine.actualField) : undefined;
    if (actualCanon !== expected) {
      continue;
    }

    if (options.requireListHeader && !headerLine.isListItem) {
      diagnostics.push(
        diagnostic(
          "header-not-list",
          "warning",
          `Header field \`${expected}\` should be an unordered list item for GitHub rendering.`,
          headerLine.line,
          0,
          rawLength
        )
      );
    }
  }

  for (const field of schema.fields) {
    if (field.type !== "enum") {
      continue;
    }
    const value = merged[field.name];
    const allowed =
      field.enumValues && field.enumValues.length > 0 ? field.enumValues : options.allowedStatuses;
    if (value && !allowed.includes(value)) {
      diagnostics.push(
        diagnostic(
          "invalid-status",
          "error",
          `${field.name} must be one of: ${allowed.join(", ")}.`,
          fieldLineNumber(field.name, lines, schema),
          0,
          lines[fieldLineNumber(field.name, lines, schema)]?.length || 1
        )
      );
    }
  }

  if (lastUpdatedField) {
    const lastUpdated = merged[lastUpdatedField.name];
    if (lastUpdated && !isValidIsoDate(lastUpdated)) {
      diagnostics.push(
        diagnostic(
          "invalid-last-updated",
          "error",
          `\`${lastUpdatedField.name}\` must be a valid YYYY-MM-DD date.`,
          fieldLineNumber(lastUpdatedField.name, lines, schema),
          0,
          lines[fieldLineNumber(lastUpdatedField.name, lines, schema)]?.length || 1
        )
      );
    }
  }

  const lastUpdatedValue = lastUpdatedField ? merged[lastUpdatedField.name] : undefined;
  validateContentFreshness(documentPath, text, lastUpdatedValue, graph, previousGraph, today, diagnostics, schema);

  for (const field of schema.fields) {
    if (field.type !== "reference-list" && field.type !== "none-or-reference-list") {
      continue;
    }

    const graphKind =
      field.edgeKind === "dependsOn" ? "dependsOn" : field.edgeKind === "supersedes" ? "supersedes" : undefined;

    validateReferences(
      field,
      graphKind,
      documentPath,
      merged[field.name],
      lastUpdatedValue,
      graph,
      options,
      diagnostics,
      schema,
      text
    );
  }

  const bodyStartLine = headerBlockEndLineExclusive(text, schema);
  diagnostics.push(
    ...markdownPathDiagnostics(documentPath, lines.slice(bodyStartLine).join("\n"), graph, bodyStartLine)
  );

  return diagnostics;
}

function fieldLineNumber(fieldName: string, lines: string[], schema: LintOptions["schema"]): number {
  const idx = schema.fields.findIndex((f) => f.name === fieldName);
  if (idx >= 0 && idx < lines.length) {
    return idx;
  }

  const label = `${fieldName}:`;
  for (let i = 0; i < Math.min(lines.length, 40); i += 1) {
    const cleaned = i === 0 ? lines[i].replace(/^\uFEFF/, "") : lines[i];
    if (cleaned.includes(label)) {
      return i;
    }
  }

  return Math.max(0, idx);
}

function validateContentFreshness(
  documentPath: string,
  text: string,
  currentLastUpdated: string | undefined,
  graph: DocumentGraph,
  previousGraph: DocumentGraph | undefined,
  today: string,
  diagnostics: LintDiagnostic[],
  schema: LintOptions["schema"]
): void {
  const lastUpdatedField = schema.fields.find((f) => f.role === "lastUpdated");
  const lastUpdatedLine = lastUpdatedField ? fieldLineNumber(lastUpdatedField.name, splitLines(text), schema) : 0;

  const previousNode = previousGraph?.documents[documentPath];
  const currentHash = graph.documents[documentPath]?.contentHashSha256 ?? contentHashForText(text, schema);
  if (!previousNode?.contentHashSha256 || !currentHash) {
    return;
  }

  if (previousNode.contentHashSha256 === currentHash) {
    if (
      isValidIsoDate(previousNode.lastUpdated) &&
      isValidIsoDate(currentLastUpdated) &&
      previousNode.lastUpdated !== currentLastUpdated
    ) {
      diagnostics.push(
        diagnostic(
          "unnecessary-last-updated-change",
          "error",
          `\`Last updated\` changed from ${previousNode.lastUpdated} to ${currentLastUpdated}, but document content and stable metadata did not change.`,
          lastUpdatedLine,
          0,
          1
        )
      );
    }

    return;
  }

  if (previousNode.contentHashSha256 !== currentHash && compareIsoDate(currentLastUpdated, today) === -1) {
    diagnostics.push(
      diagnostic(
        "stale-last-updated",
        "error",
        `Document content changed since the last accepted state; update \`Last updated\` to ${today}.`,
        lastUpdatedLine,
        0,
        1
      )
    );
  }
}

function validateReferences(
  fieldDef: ResolvedField,
  graphKind: "dependsOn" | "supersedes" | undefined,
  documentPath: string,
  value: string | undefined,
  currentLastUpdated: string | undefined,
  graph: DocumentGraph,
  options: LintOptions,
  diagnostics: LintDiagnostic[],
  schema: LintOptions["schema"],
  documentText: string
): void {
  const field = fieldDef.name;
  const lines = splitLines(documentText);
  const line = fieldLineNumber(field, lines, schema);

  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    if (fieldDef.required === false) {
      return;
    }
    const tail =
      fieldDef.type === "none-or-reference-list"
        ? "`None` or one or more dated Markdown links."
        : "one or more dated Markdown links.";
    diagnostics.push(diagnostic("empty-reference-field", "error", `\`${field}\` must be ${tail}`, line, 0, 1));
    return;
  }

  const allowsNone = fieldDef.type === "none-or-reference-list";
  const parsed = parseReferenceValue(trimmed);

  if (parsed.none && !allowsNone) {
    diagnostics.push(
      diagnostic(
        "raw-header-reference",
        "error",
        `\`${field}\` must be one or more dated Markdown links; \`None\` is not allowed for this field.`,
        line,
        0,
        trimmed.length || 1
      )
    );
    return;
  }

  if (parsed.none) {
    return;
  }

  if (parsed.invalidFragments.length > 0 || parsed.references.length === 0) {
    diagnostics.push(
      diagnostic(
        "raw-header-reference",
        "error",
        `\`${field}\` references must be clickable Markdown links with bracketed Last updated dates.`,
        line,
        0,
        trimmed.length || 1
      )
    );
  }

  for (const reference of parsed.references) {
    if (options.requireReferenceDates && !reference.declaredLastUpdated) {
      diagnostics.push(
        diagnostic(
          "missing-reference-date",
          "error",
          `Reference \`${reference.target}\` must include the target document's Last updated date in brackets.`,
          line,
          reference.start,
          reference.end
        )
      );
    }

    if (reference.declaredLastUpdated && !isValidIsoDate(reference.declaredLastUpdated)) {
      diagnostics.push(
        diagnostic(
          "invalid-reference-date",
          "error",
          `Reference date for \`${reference.target}\` must be YYYY-MM-DD.`,
          line,
          reference.start,
          reference.end
        )
      );
    }

    const resolvedTarget = resolveReferenceTarget(documentPath, reference.target);
    if (!resolvedTarget) {
      continue;
    }

    const targetNode = graph.documents[resolvedTarget];
    if (!targetNode) {
      diagnostics.push(
        diagnostic(
          "missing-reference-target",
          "error",
          `Referenced Markdown document does not exist in the workspace graph: ${reference.target}`,
          line,
          reference.start,
          reference.end
        )
      );
      continue;
    }

    if (targetNode.lastUpdated && reference.declaredLastUpdated && targetNode.lastUpdated !== reference.declaredLastUpdated) {
      diagnostics.push(
        diagnostic(
          "stale-reference-date",
          "error",
          `Reference date for \`${reference.target}\` is ${reference.declaredLastUpdated}, but target Last updated is ${targetNode.lastUpdated}.`,
          line,
          reference.start,
          reference.end
        )
      );
    }

    if (graphKind === "dependsOn" && options.warnWhenDependencyNewer) {
      const comparison = compareIsoDate(currentLastUpdated, targetNode.lastUpdated);
      if (comparison !== undefined && comparison < 0) {
        diagnostics.push(
          diagnostic(
            "dependency-newer-than-document",
            "warning",
            `Dependency \`${reference.target}\` was updated after this document; review for drift.`,
            line,
            reference.start,
            reference.end
          )
        );
      }
    }

    if (graphKind === "supersedes" && options.validateSupersedesNotNewer) {
      const comparison = compareIsoDate(currentLastUpdated, targetNode.lastUpdated);
      if (comparison !== undefined && comparison < 0) {
        diagnostics.push(
          diagnostic(
            "superseded-document-newer",
            "warning",
            `Superseded document \`${reference.target}\` is newer than this document.`,
            line,
            reference.start,
            reference.end
          )
        );
      }
    }
  }
}

export function buildNormalizedHeaderText(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  today: string = todayIso(),
  forceLastUpdated: boolean = false,
  previousGraph?: DocumentGraph,
  schema: LintOptions["schema"] = defaultResolvedSchema()
): string {
  return buildNormalizedHeaderTextFromSchema(documentPath, text, graph, schema, today, forceLastUpdated, previousGraph);
}

export function fixMarkdownDocument(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  today: string = todayIso(),
  forceLastUpdated: boolean = true,
  previousGraph?: DocumentGraph,
  schema: LintOptions["schema"] = defaultResolvedSchema(),
  fixOpts?: MarkdownFixOptions
): string {
  return fixMarkdownDocumentWithSchema(
    documentPath,
    text,
    graph,
    schema,
    today,
    {
      forceLastUpdated,
      fixLevel: fixOpts?.fixLevel
    },
    previousGraph
  );
}

export function normalizeReferenceValue(
  documentPath: string,
  value: string,
  graph: DocumentGraph,
  today: string = todayIso()
): string {
  return normalizeReferenceValueFromSchema(documentPath, value, graph, today);
}

export function headerReplacementRange(
  text: string,
  schema: LintOptions["schema"] = defaultResolvedSchema()
): { startLine: number; endLineExclusive: number } {
  const merged = mergeCanonicalHeaderValues(text, schema);
  if (Object.keys(merged).length === 0) {
    return { startLine: 0, endLineExclusive: 0 };
  }

  const end = headerBlockEndLineExclusive(text, schema);
  return { startLine: 0, endLineExclusive: end };
}

function diagnostic(
  code: string,
  severity: "error" | "warning" | "info",
  message: string,
  line: number,
  character: number,
  endCharacter: number
): LintDiagnostic {
  return {
    code,
    severity,
    message,
    line,
    character,
    endLine: line,
    endCharacter: Math.max(endCharacter, character + EMPTY_RANGE.endCharacter)
  };
}
