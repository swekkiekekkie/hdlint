import { HEADER_FIELDS } from "./types";

export type SchemaFieldType =
  | "string"
  | "enum"
  | "date"
  | "string-list"
  | "person-list"
  | "reference-list"
  | "none-or-reference-list";

export type FieldFreshness = "stable" | "volatile" | "stable-targets" | "ignored";

export interface ResolvedField {
  name: string;
  type: SchemaFieldType;
  required: boolean;
  enumValues?: string[];
  role?: "lastUpdated";
  freshness: FieldFreshness;
  edgeKind?: "dependsOn" | "supersedes";
  defaultFixValue?: string;
}

export interface ResolvedHeaderSchema {
  /** 0 = implicit legacy (no schemaVersion in config); 1 = explicit schema DSL */
  schemaVersion: number;
  fields: ResolvedField[];
  /** Raw alias key → canonical field name present in `fields` */
  aliasToCanonical: Map<string, string>;
  stripUnknownHeaderFields: boolean;
}

export interface RawHeaderField {
  name?: unknown;
  type?: unknown;
  required?: unknown;
  values?: unknown;
  role?: unknown;
  freshness?: unknown;
  edgeKind?: unknown;
  defaultFixValue?: unknown;
}

export interface RawHeaderSection {
  format?: unknown;
  fields?: unknown;
}

const DEFAULT_STATUSES = ["Draft", "In Review", "Approved", "Superseded"];

function legacyFields(statusEnum: string[]): ResolvedField[] {
  return [
    { name: "Status", type: "enum", required: true, enumValues: [...statusEnum], freshness: "stable" },
    { name: "Owner", type: "string", required: true, freshness: "stable", defaultFixValue: "TODO" },
    { name: "Reviewers", type: "string-list", required: true, freshness: "stable", defaultFixValue: "TODO" },
    {
      name: "Last updated",
      type: "date",
      required: true,
      role: "lastUpdated",
      freshness: "volatile"
    },
    { name: "Milestone", type: "string", required: true, freshness: "stable", defaultFixValue: "M0" },
    {
      name: "Depends on",
      type: "none-or-reference-list",
      required: true,
      freshness: "stable-targets",
      edgeKind: "dependsOn",
      defaultFixValue: "None"
    },
    {
      name: "Supersedes",
      type: "none-or-reference-list",
      required: true,
      freshness: "stable-targets",
      edgeKind: "supersedes",
      defaultFixValue: "None"
    }
  ];
}

function fieldNameSet(fields: ResolvedField[]): Set<string> {
  return new Set(fields.map((f) => f.name));
}

function mergeAliases(
  fields: ResolvedField[],
  rawAliases: Record<string, string> | undefined,
  errors: string[]
): Map<string, string> {
  const names = fieldNameSet(fields);
  const map = new Map<string, string>();
  for (const f of fields) {
    map.set(f.name, f.name);
  }
  if (!rawAliases || typeof rawAliases !== "object") {
    return map;
  }
  for (const [from, to] of Object.entries(rawAliases)) {
    if (typeof from !== "string" || typeof to !== "string") {
      errors.push("fieldAliases entries must be string keys and string values.");
      continue;
    }
    if (!names.has(to)) {
      errors.push(`fieldAliases target "${to}" is not a declared header field.`);
      continue;
    }
    map.set(from.trim(), to.trim());
  }
  return map;
}

function parseFreshness(raw: unknown, fieldName: string, errors: string[]): FieldFreshness {
  if (raw === undefined) {
    errors.push(`Field "${fieldName}" is missing freshness.`);
    return "stable";
  }
  if (
    raw === "stable" ||
    raw === "volatile" ||
    raw === "stable-targets" ||
    raw === "ignored"
  ) {
    return raw;
  }
  errors.push(`Field "${fieldName}" has invalid freshness "${String(raw)}".`);
  return "stable";
}

function parseFieldType(raw: unknown, fieldName: string, errors: string[]): SchemaFieldType {
  const allowed: SchemaFieldType[] = [
    "string",
    "enum",
    "date",
    "string-list",
    "person-list",
    "reference-list",
    "none-or-reference-list"
  ];
  if (typeof raw === "string" && (allowed as string[]).includes(raw)) {
    return raw as SchemaFieldType;
  }
  errors.push(`Field "${fieldName}" has unsupported type "${String(raw)}".`);
  return "string";
}

function rawFieldsFromConfig(parsed: Record<string, unknown>): RawHeaderField[] | undefined {
  const header = parsed.header as RawHeaderSection | undefined;
  if (!header || typeof header !== "object") {
    return undefined;
  }
  const fields = header.fields;
  if (!Array.isArray(fields)) {
    return undefined;
  }
  return fields as RawHeaderField[];
}

/** Resolve header schema from merged config JSON (hdlinter.conf.json). */
export function resolveHeaderSchema(parsed: Record<string, unknown>): {
  schema: ResolvedHeaderSchema;
  errors: string[];
} {
  const errors: string[] = [];
  const statusesFromFile = Array.isArray(parsed.statuses)
    ? parsed.statuses.filter((s): s is string => typeof s === "string")
    : undefined;
  const statusEnum = statusesFromFile && statusesFromFile.length > 0 ? statusesFromFile : [...DEFAULT_STATUSES];

  const stripUnknownHeaderFields = parsed.stripUnknownHeaderFields === true;

  const rawAliases =
    parsed.fieldAliases && typeof parsed.fieldAliases === "object"
      ? (parsed.fieldAliases as Record<string, string>)
      : undefined;

  const sv = parsed.schemaVersion;
  if (sv === undefined || sv === null) {
    const fields = legacyFields(statusEnum);
    const aliasToCanonical = mergeAliases(fields, rawAliases, errors);
    return {
      schema: {
        schemaVersion: 0,
        fields,
        aliasToCanonical,
        stripUnknownHeaderFields
      },
      errors
    };
  }

  if (sv !== 1) {
    errors.push(`Unsupported schemaVersion ${String(sv)} (expected 1).`);
    const fields = legacyFields(statusEnum);
    const aliasToCanonical = mergeAliases(fields, rawAliases, errors);
    return {
      schema: {
        schemaVersion: 0,
        fields,
        aliasToCanonical,
        stripUnknownHeaderFields
      },
      errors
    };
  }

  const configured = rawFieldsFromConfig(parsed);
  const fields: ResolvedField[] =
    configured && configured.length > 0
      ? configured.map((raw, index) => parseRawField(raw, index, errors))
      : legacyFields(statusEnum);

  validateFieldSet(fields, errors);
  const aliasToCanonical = mergeAliases(fields, rawAliases, errors);

  return {
    schema: {
      schemaVersion: 1,
      fields,
      aliasToCanonical,
      stripUnknownHeaderFields
    },
    errors
  };
}

function parseRawField(raw: RawHeaderField, index: number, errors: string[]): ResolvedField {
  const fieldName =
    typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : `field[${index}]`;
  if (fieldName === `field[${index}]`) {
    errors.push(`header.fields[${index}] is missing a valid name.`);
  }

  const type = parseFieldType(raw.type, fieldName, errors);
  const required = raw.required !== false;
  const freshness = parseFreshness(raw.freshness, fieldName, errors);

  let enumValues: string[] | undefined;
  if (type === "enum") {
    if (Array.isArray(raw.values) && raw.values.every((v): v is string => typeof v === "string")) {
      enumValues = raw.values;
    } else {
      errors.push(`Enum field "${fieldName}" requires a string array "values".`);
      enumValues = [];
    }
  }

  let role: "lastUpdated" | undefined;
  if (raw.role !== undefined) {
    if (raw.role === "lastUpdated") {
      role = "lastUpdated";
    } else {
      errors.push(`Field "${fieldName}" has invalid role "${String(raw.role)}".`);
    }
  }

  let edgeKind: "dependsOn" | "supersedes" | undefined;
  if (raw.edgeKind !== undefined) {
    if (raw.edgeKind === "dependsOn" || raw.edgeKind === "supersedes") {
      edgeKind = raw.edgeKind;
    } else {
      errors.push(`Field "${fieldName}" has invalid edgeKind "${String(raw.edgeKind)}".`);
    }
  }

  const defaultFixValue = typeof raw.defaultFixValue === "string" ? raw.defaultFixValue : undefined;

  return {
    name: fieldName,
    type,
    required,
    enumValues,
    role,
    freshness,
    edgeKind,
    defaultFixValue
  };
}

function validateFieldSet(fields: ResolvedField[], errors: string[]): void {
  const seen = new Set<string>();
  for (const f of fields) {
    if (seen.has(f.name)) {
      errors.push(`Duplicate header field name "${f.name}".`);
    }
    seen.add(f.name);
  }

  const lastUpdated = fields.filter((f) => f.role === "lastUpdated");
  if (lastUpdated.length !== 1) {
    errors.push(
      lastUpdated.length === 0
        ? "Schema requires exactly one field with role \"lastUpdated\"."
        : "Schema must not declare more than one field with role \"lastUpdated\"."
    );
  } else if (lastUpdated[0].type !== "date") {
    errors.push(`Field "${lastUpdated[0].name}" has role lastUpdated but must use type "date".`);
  }

  const depends = fields.filter((f) => f.edgeKind === "dependsOn");
  const supersedes = fields.filter((f) => f.edgeKind === "supersedes");
  if (depends.length > 1) {
    errors.push("At most one field may declare edgeKind \"dependsOn\".");
  }
  if (supersedes.length > 1) {
    errors.push("At most one field may declare edgeKind \"supersedes\".");
  }
}

/** Built-in default matching HEADER_FIELDS without reading config. */
export function defaultResolvedSchema(): ResolvedHeaderSchema {
  const fields = legacyFields(DEFAULT_STATUSES);
  return {
    schemaVersion: 0,
    fields,
    aliasToCanonical: mergeAliases(fields, undefined, []),
    stripUnknownHeaderFields: false
  };
}

export function fieldIndex(schema: ResolvedHeaderSchema, name: string): number {
  return schema.fields.findIndex((f) => f.name === name);
}

export function canonicalHeaderLineNames(schema: ResolvedHeaderSchema): string[] {
  return schema.fields.map((f) => f.name);
}

/** True when schema matches the historic fixed HEADER_FIELDS order and names. */
export function isBuiltinLegacySchema(schema: ResolvedHeaderSchema): boolean {
  if (schema.fields.length !== HEADER_FIELDS.length) {
    return false;
  }
  return schema.fields.every((f, i) => f.name === HEADER_FIELDS[i]);
}
