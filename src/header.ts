import path from "node:path";
import { HEADER_FIELDS, HeaderField, HeaderReference, HeaderValues, ParsedHeader, ReferenceParseResult } from "./types";

const REFERENCE_TOKEN = /^\[([^\]]+)\]\(([^)]+)\)(?:\s+\[(\d{4}-\d{2}-\d{2})\])?/;
const MARKDOWN_LINK_CANDIDATE = /^\[([^\]]+)\]\(([^)]+)\)(?:\s+\[([^\]]+)\])?$/;

export function splitLines(text: string): string[] {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/);
}

export function parseHeader(text: string): ParsedHeader {
  const lines = splitLines(text);
  const values: HeaderValues = {};
  const parsedLines = HEADER_FIELDS.map((expectedField, index) => {
    const raw = lines[index] ?? "";
    const cleaned = index === 0 ? raw.replace(/^\uFEFF/, "") : raw;
    const match = /^(?:-\s+)?([^:]+):\s*(.*)$/.exec(cleaned);
    const actualField = match?.[1]?.trim();
    const value = match?.[2]?.trim();

    if (actualField && HEADER_FIELDS.includes(actualField as HeaderField)) {
      values[actualField as HeaderField] = value ?? "";
    }

    return {
      expectedField,
      actualField,
      value,
      line: index,
      raw,
      isListItem: /^-\s+/.test(cleaned)
    };
  });

  return {
    values,
    lines: parsedLines,
    hasHeaderStart: parsedLines[0]?.actualField === "Status",
    headerLineCount: HEADER_FIELDS.length
  };
}

export function extractHeaderValuesLoose(text: string): HeaderValues {
  const lines = splitLines(text).slice(0, 20);
  const values: HeaderValues = {};

  for (const line of lines) {
    const match = /^(?:-\s+)?([^:]+):\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }

    const field = match[1].trim();
    if (HEADER_FIELDS.includes(field as HeaderField)) {
      values[field as HeaderField] = match[2].trim();
    }
  }

  return values;
}

export function isValidIsoDate(value: string | undefined): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }

  return parsed.toISOString().slice(0, 10) === value;
}

export function todayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function compareIsoDate(a: string | undefined, b: string | undefined): number | undefined {
  if (!a || !b || !isValidIsoDate(a) || !isValidIsoDate(b)) {
    return undefined;
  }

  const left = a;
  const right = b;
  return left === right ? 0 : left < right ? -1 : 1;
}

export function parseReferenceValue(value: string | undefined): ReferenceParseResult {
  const rawValue = (value ?? "").trim();
  if (!rawValue || rawValue === "None") {
    return { none: rawValue === "None", references: [], invalidFragments: rawValue ? [] : [""] };
  }

  const references: HeaderReference[] = [];
  const invalidFragments: string[] = [];
  let cursor = 0;

  while (cursor < rawValue.length) {
    while (cursor < rawValue.length && /[\s,]/.test(rawValue[cursor])) {
      cursor += 1;
    }

    if (cursor >= rawValue.length) {
      break;
    }

    const remainder = rawValue.slice(cursor);
    const match = REFERENCE_TOKEN.exec(remainder);
    if (match) {
      const raw = match[0];
      references.push({
        label: match[1],
        target: match[2],
        declaredLastUpdated: match[3],
        raw,
        start: cursor,
        end: cursor + raw.length
      });
      cursor += raw.length;
      continue;
    }

    const nextComma = rawValue.indexOf(",", cursor);
    const end = nextComma === -1 ? rawValue.length : nextComma;
    const fragment = rawValue.slice(cursor, end).trim();
    if (fragment) {
      invalidFragments.push(fragment);
    }
    cursor = end + 1;
  }

  return { none: false, references, invalidFragments };
}

export interface ReferenceCandidate {
  label: string;
  target: string;
  declaredLastUpdated?: string;
}

export function extractReferenceCandidates(value: string | undefined): ReferenceCandidate[] {
  const rawValue = (value ?? "").trim();
  if (!rawValue || rawValue === "None") {
    return [];
  }

  const parsed = parseReferenceValue(rawValue);
  if (parsed.invalidFragments.length === 0 && parsed.references.length > 0) {
    return parsed.references.map((reference) => ({
      label: reference.label,
      target: reference.target,
      declaredLastUpdated: reference.declaredLastUpdated
    }));
  }

  return rawValue
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const cleaned = part.replace(/^`|`$/g, "");
      const linkMatch = MARKDOWN_LINK_CANDIDATE.exec(cleaned);
      if (linkMatch) {
        return {
          label: linkMatch[1],
          target: linkMatch[2],
          declaredLastUpdated: /^\d{4}-\d{2}-\d{2}$/.test(linkMatch[3] ?? "") ? linkMatch[3] : undefined
        };
      }

      return {
        label: path.posix.basename(cleaned) || cleaned,
        target: cleaned
      };
    });
}

export function isExternalTarget(target: string): boolean {
  return /^(https?:|mailto:|#)/i.test(target);
}

export function stripAnchor(target: string): string {
  return target.split("#", 1)[0];
}

export function resolveReferenceTarget(currentDocumentPath: string, target: string): string | undefined {
  if (isExternalTarget(target)) {
    return undefined;
  }

  const targetWithoutAnchor = stripAnchor(target);
  if (!targetWithoutAnchor) {
    return undefined;
  }

  if (targetWithoutAnchor.startsWith("/")) {
    return path.posix.normalize(targetWithoutAnchor.slice(1));
  }

  return path.posix.normalize(path.posix.join(path.posix.dirname(currentDocumentPath), targetWithoutAnchor));
}

export function formatReference(label: string, target: string, lastUpdated: string): string {
  return `[${label}](${target}) [${lastUpdated}]`;
}

export function titleFromMarkdown(text: string): string | undefined {
  for (const line of splitLines(text)) {
    const match = /^#\s+(.+?)\s*$/.exec(line);
    if (match) {
      return match[1];
    }
  }

  return undefined;
}
