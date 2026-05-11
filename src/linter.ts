import { compareIsoDate, extractHeaderValuesLoose, extractReferenceCandidates, formatReference, isExternalTarget, isValidIsoDate, parseHeader, parseReferenceValue, resolveReferenceTarget, splitLines, todayIso } from "./header";
import { contentHashForText } from "./graph";
import { DocumentGraph, HEADER_FIELDS, HeaderField, HeaderValues, LintDiagnostic, LintOptions } from "./types";

const EMPTY_RANGE = { character: 0, endCharacter: 1 };

export function lintMarkdownDocument(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  options: LintOptions,
  previousGraph?: DocumentGraph,
  today: string = todayIso()
): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  const lines = splitLines(text);
  const header = parseHeader(text);

  if (!header.hasHeaderStart) {
    if (options.allowMissingHeaders) {
      return diagnostics;
    }

    diagnostics.push(diagnostic("missing-header", "error", "Markdown file must start with a document metadata header.", 0, 0, 1));
  }

  for (const headerLine of header.lines) {
    const expected = headerLine.expectedField;
    const rawLength = headerLine.raw.length || 1;
    if (headerLine.actualField !== expected) {
      diagnostics.push(
        diagnostic(
          "invalid-field-order",
          "error",
          `Expected header field \`${expected}:\` on line ${headerLine.line + 1}.`,
          headerLine.line,
          0,
          rawLength
        )
      );
      continue;
    }

    if ((headerLine.value ?? "").trim() === "") {
      diagnostics.push(
        diagnostic(
          "empty-header-field",
          "error",
          `Header field \`${expected}\` must not be empty.`,
          headerLine.line,
          0,
          rawLength
        )
      );
    }

    if (options.requireListHeader && headerLine.actualField === expected && !headerLine.isListItem) {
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

  if (lines.length > HEADER_FIELDS.length && lines[HEADER_FIELDS.length].trim() !== "") {
    diagnostics.push(
      diagnostic(
        "missing-header-separator",
        "warning",
        "Header should be followed by one blank line before document content.",
        HEADER_FIELDS.length,
        0,
        lines[HEADER_FIELDS.length].length || 1
      )
    );
  }

  const status = header.values.Status;
  if (status && !options.allowedStatuses.includes(status)) {
    diagnostics.push(
      diagnostic(
        "invalid-status",
        "error",
        `Status must be one of: ${options.allowedStatuses.join(", ")}.`,
        fieldLine("Status"),
        0,
        lines[fieldLine("Status")]?.length || 1
      )
    );
  }

  const lastUpdated = header.values["Last updated"];
  if (lastUpdated && !isValidIsoDate(lastUpdated)) {
    diagnostics.push(
      diagnostic(
        "invalid-last-updated",
        "error",
        "`Last updated` must be a valid YYYY-MM-DD date.",
        fieldLine("Last updated"),
        0,
        lines[fieldLine("Last updated")]?.length || 1
      )
    );
  }

  validateContentFreshness(documentPath, text, lastUpdated, graph, previousGraph, today, diagnostics);

  validateReferences("Depends on", "dependsOn", documentPath, header.values["Depends on"], lastUpdated, graph, options, diagnostics);
  validateReferences("Supersedes", "supersedes", documentPath, header.values.Supersedes, lastUpdated, graph, options, diagnostics);

  return diagnostics;

  function fieldLine(field: HeaderField): number {
    return HEADER_FIELDS.indexOf(field);
  }
}

function validateContentFreshness(
  documentPath: string,
  text: string,
  currentLastUpdated: string | undefined,
  graph: DocumentGraph,
  previousGraph: DocumentGraph | undefined,
  today: string,
  diagnostics: LintDiagnostic[]
): void {
  const previousNode = previousGraph?.documents[documentPath];
  const currentHash = graph.documents[documentPath]?.contentHashSha256 ?? contentHashForText(text);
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
          HEADER_FIELDS.indexOf("Last updated"),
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
        HEADER_FIELDS.indexOf("Last updated"),
        0,
        1
      )
    );
  }
}

function validateReferences(
  field: "Depends on" | "Supersedes",
  kind: "dependsOn" | "supersedes",
  documentPath: string,
  value: string | undefined,
  currentLastUpdated: string | undefined,
  graph: DocumentGraph,
  options: LintOptions,
  diagnostics: LintDiagnostic[]
): void {
  const line = HEADER_FIELDS.indexOf(field);
  const parsed = parseReferenceValue(value);

  if (!value || value.trim() === "") {
    diagnostics.push(diagnostic("empty-reference-field", "error", `\`${field}\` must be \`None\` or one or more dated Markdown links.`, line, 0, 1));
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
        value.length || 1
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

    if (kind === "dependsOn" && options.warnWhenDependencyNewer) {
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

    if (kind === "supersedes" && options.validateSupersedesNotNewer) {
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
  previousGraph?: DocumentGraph
): string {
  const loose = extractHeaderValuesLoose(text);
  const previousLastUpdated = previousLastUpdatedForSameContent(documentPath, text, previousGraph);
  const lastUpdated = previousLastUpdated ??
    (forceLastUpdated
      ? recommendedReviewDate(documentPath, graph, today)
      : isValidIsoDate(loose["Last updated"])
        ? loose["Last updated"]!
        : today);

  const values: Record<HeaderField, string> = {
    Status: normalizeStatus(loose.Status),
    Owner: loose.Owner || "TODO",
    Reviewers: loose.Reviewers || "TODO",
    "Last updated": lastUpdated,
    Milestone: loose.Milestone || "M0",
    "Depends on": normalizeReferenceValue(documentPath, loose["Depends on"] || "None", graph, today),
    Supersedes: normalizeReferenceValue(documentPath, loose.Supersedes || "None", graph, today)
  };

  return HEADER_FIELDS.map((field) => `- ${field}: ${values[field]}`).join("\n");
}

export function fixMarkdownDocument(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  today: string = todayIso(),
  forceLastUpdated: boolean = true,
  previousGraph?: DocumentGraph
): string {
  const header = buildNormalizedHeaderText(documentPath, text, graph, today, forceLastUpdated, previousGraph);
  const body = stripExistingHeader(text);

  return body ? `${header}\n\n${body}` : `${header}\n`;
}

function normalizeStatus(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    return "Draft";
  }

  const canonical = DEFAULT_STATUSES.find((status) => status.toLowerCase() === trimmed.toLowerCase());
  return canonical ?? "Draft";
}

export function normalizeReferenceValue(documentPath: string, value: string, graph: DocumentGraph, today: string = todayIso()): string {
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

export function headerReplacementRange(text: string): { startLine: number; endLineExclusive: number } {
  const loose = extractHeaderValuesLoose(text);
  const hasAnyHeaderField = Object.keys(loose).length > 0;

  if (!hasAnyHeaderField) {
    return { startLine: 0, endLineExclusive: 0 };
  }

  const lines = splitLines(text);
  const includeSeparator = lines[HEADER_FIELDS.length]?.trim() === "";

  return {
    startLine: 0,
    endLineExclusive: HEADER_FIELDS.length + (includeSeparator ? 1 : 0)
  };
}

export function recommendedReviewDate(documentPath: string, graph: DocumentGraph, fallbackToday: string = todayIso()): string {
  const relatedDates = graph.edges
    .filter((edge) => edge.from === documentPath)
    .map((edge) => edge.actualLastUpdated)
    .filter(isValidIsoDate);

  return [fallbackToday, ...relatedDates].sort().at(-1) ?? fallbackToday;
}

function previousLastUpdatedForSameContent(documentPath: string, text: string, previousGraph: DocumentGraph | undefined): string | undefined {
  const previousNode = previousGraph?.documents[documentPath];
  if (!previousNode?.contentHashSha256 || !isValidIsoDate(previousNode.lastUpdated)) {
    return undefined;
  }

  return previousNode.contentHashSha256 === contentHashForText(text) ? previousNode.lastUpdated : undefined;
}

function stripExistingHeader(text: string): string {
  const lines = splitLines(text);
  const removable = new Set<number>();
  const scanLimit = Math.min(lines.length, 30);

  for (let index = 0; index < scanLimit; index += 1) {
    const match = /^(?:-\s+)?([^:]+):\s*(.*)$/.exec(lines[index]);
    if (match && HEADER_FIELDS.includes(match[1].trim() as HeaderField)) {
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

const DEFAULT_STATUSES = ["Draft", "In Review", "Approved", "Superseded"];
