import type { ResolvedField } from "./schema";
import type { ResolvedHeaderSchema } from "./schema";
import {
  extractReferenceCandidates,
  formatReference,
  isExternalTarget,
  isValidIsoDate,
  resolveCanonicalFieldName,
  resolveReferenceTarget,
  splitLines,
  todayIso
} from "./header";
import type { DocumentGraph } from "./types";
import type { LintDiagnostic } from "./types";
import { fixBareMarkdownPaths } from "./markdownPaths";

const EMPTY_RANGE = { character: 0, endCharacter: 1 };

export type FixLevel = "safe" | "review";

export interface MarkdownFixOptions {
  forceLastUpdated?: boolean;
  fixLevel?: FixLevel;
}

export interface LooseHeaderEntry {
  lineIndex: number;
  rawFieldName: string;
  canonicalName: string | undefined;
  value: string;
  unknown: boolean;
}

const SCAN_LIMIT = 40;

/** Consecutive `Field: value` lines from line 0 until blank or non-match. */
export function extractConsecutiveHeaderBlock(text: string, schema: ResolvedHeaderSchema): LooseHeaderEntry[] {
  const lines = splitLines(text);
  const entries: LooseHeaderEntry[] = [];

  for (let i = 0; i < lines.length && i < SCAN_LIMIT; i += 1) {
    const rawLine = i === 0 ? lines[i].replace(/^\uFEFF/, "") : lines[i];
    if (rawLine.trim() === "") {
      break;
    }

    const match = /^(?:-\s+)?([^:]+):\s*(.*)$/.exec(rawLine);
    if (!match) {
      break;
    }

    const rawFieldName = match[1].trim();
    const canonicalName = resolveCanonicalFieldName(schema, rawFieldName);
    const unknown = canonicalName === undefined;

    entries.push({
      lineIndex: i,
      rawFieldName,
      canonicalName,
      value: match[2].trim(),
      unknown
    });
  }

  return entries;
}

/** Scan early lines for field:value patterns (scattered header / title-first). */
export function extractScatteredCanonicalValues(text: string, schema: ResolvedHeaderSchema): Record<string, string> {
  const lines = splitLines(text).slice(0, SCAN_LIMIT);
  const values: Record<string, string> = {};

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = i === 0 ? lines[i].replace(/^\uFEFF/, "") : lines[i];
    const match = /^(?:-\s+)?([^:]+):\s*(.*)$/.exec(rawLine);
    if (!match) {
      continue;
    }

    const canonical = resolveCanonicalFieldName(schema, match[1].trim());
    if (!canonical) {
      continue;
    }

    values[canonical] = match[2].trim();
  }

  return values;
}

export function mergeCanonicalHeaderValues(text: string, schema: ResolvedHeaderSchema): Record<string, string> {
  const scattered = extractScatteredCanonicalValues(text, schema);
  const consecutive = extractConsecutiveHeaderBlock(text, schema);
  const merged = { ...scattered };

  for (const entry of consecutive) {
    if (!entry.canonicalName) {
      continue;
    }
    merged[entry.canonicalName] = entry.value;
  }

  return merged;
}

export function headerBlockEndLineExclusive(text: string, schema: ResolvedHeaderSchema): number {
  const entries = extractConsecutiveHeaderBlock(text, schema);
  if (entries.length === 0) {
    return 0;
  }

  const lines = splitLines(text);
  let lastLine = entries[entries.length - 1].lineIndex + 1;
  if (lines[lastLine]?.trim() === "") {
    lastLine += 1;
  }

  return lastLine;
}

export function headerStructureDiagnostics(text: string, schema: ResolvedHeaderSchema): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  const lines = splitLines(text);
  const consecutive = extractConsecutiveHeaderBlock(text, schema);

  const expectedFirst = schema.fields[0]?.name;
  const hasStrictStart =
    consecutive.length > 0 &&
    consecutive[0].canonicalName === expectedFirst &&
    consecutive[0].lineIndex === 0 &&
    !consecutive[0].unknown;

  if (!hasStrictStart && expectedFirst) {
    const scattered = extractScatteredCanonicalValues(text, schema);
    const hasAnyKnown = Object.keys(scattered).length > 0 || consecutive.some((e) => e.canonicalName);

    if (!hasAnyKnown && consecutive.length > 0) {
      for (const entry of consecutive.filter((e) => e.unknown)) {
        const rawLength = lines[entry.lineIndex]?.length || 1;
        diagnostics.push(
          diagnostic(
            "header-unknown-field",
            "error",
            `Unknown header field \`${entry.rawFieldName}\` (not declared in hdlinter header schema).`,
            entry.lineIndex,
            0,
            rawLength
          )
        );
      }

      const raw0 = lines[0]?.replace(/^\uFEFF/, "") ?? "";
      diagnostics.push(
        diagnostic(
          "missing-header",
          "error",
          `Markdown file must start with \`${expectedFirst}:\` as the first metadata field.`,
          0,
          0,
          raw0.length || 1
        )
      );
      return diagnostics;
    }

    if (!hasAnyKnown && consecutive.length === 0) {
      return diagnostics;
    }

    if (lines.length > 0) {
      const raw0 = lines[0].replace(/^\uFEFF/, "");
      diagnostics.push(
        diagnostic(
          "missing-header",
          "error",
          `Markdown file must start with \`${expectedFirst}:\` as the first metadata field.`,
          0,
          0,
          raw0.length || 1
        )
      );
    }
    return diagnostics;
  }

  const unknownEntries = consecutive.filter((e) => e.unknown);
  for (const entry of unknownEntries) {
    const rawLength = lines[entry.lineIndex]?.length || 1;
    diagnostics.push(
      diagnostic(
        "header-unknown-field",
        "error",
        `Unknown header field \`${entry.rawFieldName}\` (not declared in hdlinter header schema).`,
        entry.lineIndex,
        0,
        rawLength
      )
    );
  }

  const knownEntries = consecutive.filter((e) => e.canonicalName);
  const orderedCanon = knownEntries.map((e) => e.canonicalName!);

  const schemaNames = schema.fields.map((f) => f.name);
  let prevSchemaIndex = -1;
  for (const name of orderedCanon) {
    const idx = schemaNames.indexOf(name);
    if (idx < prevSchemaIndex) {
      const hit = knownEntries.find((e) => e.canonicalName === name);
      diagnostics.push(
        diagnostic(
          "invalid-field-order",
          "error",
          `Expected header fields in schema order starting with \`${schema.fields[0].name}\`.`,
          hit?.lineIndex ?? 0,
          0,
          lines[hit?.lineIndex ?? 0]?.length || 1
        )
      );
      break;
    }
    prevSchemaIndex = idx;
  }

  const seenCanon = new Set<string>();
  for (const entry of knownEntries) {
    const name = entry.canonicalName!;
    if (seenCanon.has(name)) {
      diagnostics.push(
        diagnostic(
          "invalid-field-order",
          "error",
          `Duplicate header field \`${name}\`.`,
          entry.lineIndex,
          0,
          lines[entry.lineIndex]?.length || 1
        )
      );
    }
    seenCanon.add(name);
  }

  const strictLines = schema.fields.map((_f, index) => {
    const line = lines[index];
    return index === 0 ? line?.replace(/^\uFEFF/, "") ?? "" : line ?? "";
  });

  if (
    unknownEntries.length === 0 &&
    consecutive.length === schema.fields.length &&
    consecutive.every((e, i) => e.lineIndex === i && !e.unknown)
  ) {
    for (let i = 0; i < schema.fields.length; i += 1) {
      const expected = schema.fields[i].name;
      const rawLength = strictLines[i]?.length || 1;
      const match = /^(?:-\s+)?([^:]+):\s*(.*)$/.exec(strictLines[i]);
      const actualField = match?.[1]?.trim();
      const actualCanon =
        actualField !== undefined ? resolveCanonicalFieldName(schema, actualField) : undefined;

      if (actualCanon !== expected) {
        diagnostics.push(
          diagnostic(
            "invalid-field-order",
            "error",
            `Expected header field \`${expected}:\` on line ${i + 1}.`,
            i,
            0,
            rawLength
          )
        );
      } else if (schema.fields[i].required !== false && (match?.[2] ?? "").trim() === "") {
        diagnostics.push(
          diagnostic(
            "empty-header-field",
            "error",
            `Header field \`${expected}\` must not be empty.`,
            i,
            0,
            rawLength
          )
        );
      }
    }

    const sepLineIndex = schema.fields.length;
    if (lines.length > sepLineIndex && lines[sepLineIndex].trim() !== "") {
      diagnostics.push(
        diagnostic(
          "missing-header-separator",
          "warning",
          "Header should be followed by one blank line before document content.",
          sepLineIndex,
          0,
          lines[sepLineIndex].length || 1
        )
      );
    }
  } else if (unknownEntries.length === 0 && consecutive.length > 0) {
    const placed = new Set(consecutive.filter((e) => !e.unknown).map((e) => e.canonicalName!));
    for (const field of schema.fields) {
      if (field.required === false) {
        continue;
      }
      if (!placed.has(field.name)) {
        diagnostics.push(
          diagnostic(
            "header-missing-field",
            "error",
            `Missing required header field \`${field.name}\`.`,
            consecutive[consecutive.length - 1].lineIndex,
            0,
            lines[consecutive[consecutive.length - 1].lineIndex]?.length || 1
          )
        );
      }
    }
  }

  return diagnostics;
}

export function buildNormalizedHeaderTextFromSchema(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  schema: ResolvedHeaderSchema,
  today: string,
  forceLastUpdated: boolean,
  previousGraph?: DocumentGraph
): string {
  const merged = mergeCanonicalHeaderValues(text, schema);

  const lastUpdatedField = schema.fields.find((f) => f.role === "lastUpdated");
  const looseLast = lastUpdatedField ? merged[lastUpdatedField.name] : undefined;
  const previousLastUpdated = previousLastUpdatedForSameContent(documentPath, graph, previousGraph);

  const resolvedLastUpdated =
    previousLastUpdated ??
    (forceLastUpdated
      ? recommendedReviewDate(documentPath, graph, today)
      : lastUpdatedField && isValidIsoDate(looseLast)
        ? looseLast!
        : today);

  const linesOut: string[] = [];

  for (const field of schema.fields) {
    let raw = merged[field.name];

    if (field.required === false && (raw ?? "").trim() === "") {
      continue;
    }

    if (field.role === "lastUpdated") {
      linesOut.push(`- ${field.name}: ${resolvedLastUpdated}`);
      continue;
    }

    if ((raw ?? "").trim() === "") {
      raw = field.defaultFixValue ?? defaultPlaceholderForField(field);
    }

    let normalized: string;
    if (field.type === "enum") {
      normalized = normalizeEnumValue(raw, field.enumValues ?? []);
    } else if (field.edgeKind === "dependsOn" || field.edgeKind === "supersedes") {
      normalized = normalizeReferenceValue(documentPath, raw || "None", graph, today);
    } else {
      normalized = (raw ?? "").trim() || (field.defaultFixValue ?? defaultPlaceholderForField(field));
    }

    linesOut.push(`- ${field.name}: ${normalized}`);
  }

  return linesOut.join("\n");
}

export function fixMarkdownDocumentWithSchema(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  schema: ResolvedHeaderSchema,
  today: string = todayIso(),
  fixOpts: MarkdownFixOptions = {},
  previousGraph?: DocumentGraph
): string {
  const forceLastUpdated = fixOpts.forceLastUpdated !== false;
  const fixLevel = fixOpts.fixLevel ?? "safe";

  const consecutive = extractConsecutiveHeaderBlock(text, schema);
  const unknownInBlock = consecutive.some((e) => e.unknown);
  const stripUnknown =
    fixLevel === "review" || schema.stripUnknownHeaderFields;

  if (unknownInBlock && !stripUnknown) {
    return text;
  }

  const header = buildNormalizedHeaderTextFromSchema(
    documentPath,
    text,
    graph,
    schema,
    today,
    forceLastUpdated,
    previousGraph
  );
  const body = fixBareMarkdownPaths(documentPath, stripExistingHeader(text, schema, stripUnknown), graph);
  return body ? `${header}\n\n${body}` : `${header}\n`;
}

export function stripExistingHeader(text: string, schema: ResolvedHeaderSchema, stripUnknown: boolean): string {
  const lines = splitLines(text);
  const removable = new Set<number>();

  const consecutive = extractConsecutiveHeaderBlock(text, schema);
  if (consecutive.length > 0) {
    const unknownIndices = new Set(consecutive.filter((e) => e.unknown).map((e) => e.lineIndex));
    const lastIdx = consecutive[consecutive.length - 1].lineIndex;
    for (let i = 0; i <= lastIdx; i += 1) {
      if (unknownIndices.has(i)) {
        if (stripUnknown) {
          removable.add(i);
        }
      } else {
        removable.add(i);
      }
    }

    const sepIdx = lastIdx + 1;
    if (lines[sepIdx]?.trim() === "") {
      removable.add(sepIdx);
    }
  }

  const canonicalNames = new Set(schema.fields.map((f) => f.name));

  const scanLimit = Math.min(lines.length, SCAN_LIMIT);
  for (let index = 0; index < scanLimit; index += 1) {
    if (removable.has(index)) {
      continue;
    }

    const match = /^(?:-\s+)?([^:]+):\s*(.*)$/.exec(lines[index]);
    if (!match) {
      continue;
    }

    const rawName = match[1].trim();
    const canon = resolveCanonicalFieldName(schema, rawName);
    if (canon && canonicalNames.has(canon)) {
      removable.add(index);
    } else if (stripUnknown && canon === undefined) {
      removable.add(index);
    }
  }

  const remaining = lines.filter((_line, index) => !removable.has(index));
  while (remaining.length > 0 && remaining[0].trim() === "") {
    remaining.shift();
  }

  while (remaining.length > 1 && remaining[0].trim() === "" && remaining[1].trim() === "") {
    remaining.shift();
  }

  return remaining.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\s*\n/, "").replace(/\s+$/, "");
}

function defaultPlaceholderForField(field: ResolvedField): string {
  if (field.defaultFixValue !== undefined) {
    return field.defaultFixValue;
  }
  switch (field.type) {
    case "enum":
      return field.enumValues?.[0] ?? "Draft";
    case "none-or-reference-list":
    case "reference-list":
      return "None";
    case "date":
      return todayIso();
    default:
      return "TODO";
  }
}

function normalizeEnumValue(value: string | undefined, allowed: string[]): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    return allowed[0] ?? "Draft";
  }
  const canonical = allowed.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  return canonical ?? (allowed[0] ?? "Draft");
}

export function normalizeReferenceValue(
  documentPath: string,
  value: string,
  graph: DocumentGraph,
  today: string = todayIso()
): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "None") {
    return "None";
  }

  const candidates = extractReferenceCandidates(trimmed);
  if (candidates.length === 0) {
    return "None";
  }

  const references = candidates
    .map((candidate) => {
      const resolvedTarget = resolveReferenceTarget(documentPath, candidate.target);
      const targetNode = resolvedTarget ? graph.documents[resolvedTarget] : undefined;

      if (resolvedTarget && !targetNode) {
        return undefined;
      }

      const targetLastUpdated = targetNode?.lastUpdated;
      const date = isValidIsoDate(targetLastUpdated)
        ? targetLastUpdated
        : isValidIsoDate(candidate.declaredLastUpdated)
          ? candidate.declaredLastUpdated
          : isExternalTarget(candidate.target)
            ? today
            : targetNode
              ? today
              : undefined;

      if (!date) {
        return undefined;
      }

      return formatReference(candidate.label, candidate.target, date);
    })
    .filter((reference): reference is string => Boolean(reference));

  return references.length > 0 ? references.join(", ") : "None";
}

export function recommendedReviewDate(documentPath: string, graph: DocumentGraph, fallbackToday: string = todayIso()): string {
  const relatedDates = graph.edges
    .filter((edge) => edge.from === documentPath)
    .map((edge) => edge.actualLastUpdated)
    .filter(isValidIsoDate);

  return [fallbackToday, ...relatedDates].sort().at(-1) ?? fallbackToday;
}

function previousLastUpdatedForSameContent(
  documentPath: string,
  graph: DocumentGraph,
  previousGraph: DocumentGraph | undefined
): string | undefined {
  const previousNode = previousGraph?.documents[documentPath];
  const currentHash = graph.documents[documentPath]?.contentHashSha256;
  if (!previousNode?.contentHashSha256 || !currentHash || !isValidIsoDate(previousNode.lastUpdated)) {
    return undefined;
  }

  return previousNode.contentHashSha256 === currentHash ? previousNode.lastUpdated : undefined;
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
