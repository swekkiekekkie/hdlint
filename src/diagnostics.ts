import type { MarkdownFixOptions } from "./reconcile";
import type { Severity } from "./types";

export type FixSafety = "safe" | "placeholder" | "review";

export interface DiagnosticDefinition {
  code: string;
  severity: Severity;
  summary: string;
  fixKinds: string[];
  /** Highest CLI autofix level that may apply this fix without extra flags */
  defaultFixSafety: FixSafety;
}

export const DIAGNOSTIC_REGISTRY: DiagnosticDefinition[] = [
  {
    code: "missing-header",
    severity: "error",
    summary: "Document does not begin with the configured first metadata field.",
    fixKinds: ["insert-normalized-header", "add-file-to-ignore"],
    defaultFixSafety: "placeholder"
  },
  {
    code: "header-unknown-field",
    severity: "error",
    summary: "Header contains a field name that is not declared in the project schema.",
    fixKinds: ["strip-unknown-header-fields", "reconcile-header-review"],
    defaultFixSafety: "review"
  },
  {
    code: "header-missing-field",
    severity: "error",
    summary: "Required schema field is absent from the consecutive header block.",
    fixKinds: ["reconcile-header-placeholder"],
    defaultFixSafety: "placeholder"
  },
  {
    code: "invalid-field-order",
    severity: "error",
    summary: "Metadata fields are out of schema order or duplicated.",
    fixKinds: ["reconcile-header-safe"],
    defaultFixSafety: "safe"
  },
  {
    code: "empty-header-field",
    severity: "error",
    summary: "A header field value is empty.",
    fixKinds: ["reconcile-header-placeholder"],
    defaultFixSafety: "placeholder"
  },
  {
    code: "header-not-list",
    severity: "warning",
    summary: "Header line should be an unordered list item.",
    fixKinds: ["reconcile-header-safe"],
    defaultFixSafety: "safe"
  },
  {
    code: "missing-header-separator",
    severity: "warning",
    summary: "Blank line missing between header and body.",
    fixKinds: ["reconcile-header-safe"],
    defaultFixSafety: "safe"
  },
  {
    code: "invalid-status",
    severity: "error",
    summary: "Enum header field value is not allowed.",
    fixKinds: ["reconcile-header-placeholder"],
    defaultFixSafety: "placeholder"
  },
  {
    code: "invalid-last-updated",
    severity: "error",
    summary: "Last updated date is not a valid ISO date.",
    fixKinds: ["reconcile-header-placeholder"],
    defaultFixSafety: "placeholder"
  },
  {
    code: "empty-reference-field",
    severity: "error",
    summary: "Reference field must be None or dated Markdown links.",
    fixKinds: ["reconcile-header-placeholder"],
    defaultFixSafety: "placeholder"
  },
  {
    code: "raw-header-reference",
    severity: "error",
    summary: "Reference field contains non-link fragments.",
    fixKinds: ["normalize-references"],
    defaultFixSafety: "safe"
  },
  {
    code: "raw-markdown-path",
    severity: "error",
    summary: "Body text contains a bare local Markdown path instead of a clickable link.",
    fixKinds: ["link-markdown-path"],
    defaultFixSafety: "safe"
  },
  {
    code: "missing-reference-date",
    severity: "error",
    summary: "Reference is missing a bracketed target date.",
    fixKinds: ["add-reference-date"],
    defaultFixSafety: "safe"
  },
  {
    code: "invalid-reference-date",
    severity: "error",
    summary: "Reference date is not YYYY-MM-DD.",
    fixKinds: ["fix-reference-date"],
    defaultFixSafety: "safe"
  },
  {
    code: "missing-reference-target",
    severity: "error",
    summary: "Local reference target is missing from the workspace.",
    fixKinds: ["drop-missing-reference"],
    defaultFixSafety: "review"
  },
  {
    code: "stale-reference-date",
    severity: "error",
    summary: "Bracketed reference date does not match target Last updated.",
    fixKinds: ["update-reference-date"],
    defaultFixSafety: "safe"
  },
  {
    code: "dependency-newer-than-document",
    severity: "warning",
    summary: "Dependency Last updated is newer than this document.",
    fixKinds: ["bump-last-updated"],
    defaultFixSafety: "review"
  },
  {
    code: "superseded-document-newer",
    severity: "warning",
    summary: "Superseded document Last updated is newer than this document.",
    fixKinds: ["bump-last-updated"],
    defaultFixSafety: "review"
  },
  {
    code: "unnecessary-last-updated-change",
    severity: "error",
    summary: "Last updated changed without stable metadata or body changes.",
    fixKinds: ["restore-last-updated"],
    defaultFixSafety: "safe"
  },
  {
    code: "stale-last-updated",
    severity: "error",
    summary: "Body or stable metadata changed but Last updated is behind.",
    fixKinds: ["bump-last-updated"],
    defaultFixSafety: "placeholder"
  }
];

export function markdownFixOptionsForCli(flags: { aggressiveFix?: boolean }): MarkdownFixOptions {
  return {
    forceLastUpdated: true,
    fixLevel: flags.aggressiveFix ? "review" : "safe"
  };
}
