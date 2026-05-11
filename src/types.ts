export const HEADER_FIELDS = [
  "Status",
  "Owner",
  "Reviewers",
  "Last updated",
  "Milestone",
  "Depends on",
  "Supersedes"
] as const;

export type HeaderField = (typeof HEADER_FIELDS)[number];

export type HeaderValues = Partial<Record<HeaderField, string>>;

export type Severity = "error" | "warning" | "info";

export interface HeaderLine {
  expectedField: string;
  actualField?: string;
  value?: string;
  line: number;
  raw: string;
  isListItem: boolean;
}

export interface ParsedHeader {
  /** Canonical field names → values (from the fixed-prefix header lines, same merge rules as legacy parseHeader). */
  values: Record<string, string>;
  lines: HeaderLine[];
  hasHeaderStart: boolean;
  headerLineCount: number;
}

export interface HeaderReference {
  label: string;
  target: string;
  declaredLastUpdated?: string;
  raw: string;
  start: number;
  end: number;
}

export interface ReferenceParseResult {
  none: boolean;
  references: HeaderReference[];
  invalidFragments: string[];
}

export interface DocumentInput {
  path: string;
  text: string;
}

export interface DocumentNode {
  path: string;
  hashSha256: string;
  contentHashSha256: string;
  stableMetadataHashSha256: string;
  status?: string;
  owner?: string;
  reviewers?: string;
  lastUpdated?: string;
  milestone?: string;
  title?: string;
}

export type GraphEdgeKind = "dependsOn" | "supersedes";

export interface GraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
  label: string;
  declaredLastUpdated?: string;
  actualLastUpdated?: string;
  targetExists: boolean;
}

export interface DocumentGraph {
  version: 1;
  generatedAt: string;
  workspaceRoot: string;
  documents: Record<string, DocumentNode>;
  edges: GraphEdge[];
}

export interface LintOptions {
  allowedStatuses: string[];
  requireReferenceDates: boolean;
  warnWhenDependencyNewer: boolean;
  validateSupersedesNotNewer: boolean;
  requireListHeader: boolean;
  allowMissingHeaders: boolean;
  /** Resolved header schema (defaults to built-in legacy seven-field schema). */
  schema: import("./schema").ResolvedHeaderSchema;
}

export interface LintDiagnostic {
  code: string;
  severity: Severity;
  message: string;
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
}

export interface HdlinterConfig {
  ignore: string[];
  allowMissingHeaders: boolean;
  schemaVersion?: number;
  statuses?: string[];
  fieldAliases?: Record<string, string>;
  stripUnknownHeaderFields?: boolean;
  header?: {
    format?: string;
    fields?: unknown[];
  };
}

export interface RuntimeConfig extends HdlinterConfig {
  configPath?: string;
}

export interface LoadedWorkspaceConfig {
  runtime: RuntimeConfig;
  schema: import("./schema").ResolvedHeaderSchema;
  schemaErrors: string[];
  workspaceRoot: string;
  configFound: boolean;
  createdConfig: boolean;
}
