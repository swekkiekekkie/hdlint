import { resolveReferenceTarget, splitLines } from "./header";
import type { DocumentGraph, LintDiagnostic } from "./types";

const PATH_CHARS = String.raw`[A-Za-z0-9._~!$&'()*+,;=:@/%#-]`;
const BARE_MARKDOWN_PATH = new RegExp(String.raw`(?<![\w:/])-?(?:\.{1,2}/|/)?${PATH_CHARS}+\.md(?:#[A-Za-z0-9._~!$&'()*+,;=:@/%#-]+)?`, "g");
const EMPTY_RANGE = { character: 0, endCharacter: 1 };

interface InlineRange {
  start: number;
  end: number;
}

export function markdownPathDiagnostics(
  documentPath: string,
  text: string,
  graph: DocumentGraph,
  startLine: number = 0
): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  const lines = splitLines(text);
  let inFence = false;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (isFenceBoundary(line)) {
      inFence = !inFence;
      continue;
    }

    if (inFence) {
      continue;
    }

    for (const match of findBareMarkdownPathMatches(line)) {
      const target = match.target;
      const resolvedTarget = resolveReferenceTarget(documentPath, target);
      if (!resolvedTarget || !graph.documents[resolvedTarget]) {
        diagnostics.push(
          diagnostic(
            "raw-markdown-path",
            "error",
            `Markdown path \`${target}\` must be a clickable link, but the target was not found in the workspace graph.`,
            startLine + lineIndex,
            match.start,
            match.end
          )
        );
        continue;
      }

      diagnostics.push(
        diagnostic(
          "raw-markdown-path",
          "error",
          `Markdown path \`${target}\` must be a clickable link: [${target}](${target}).`,
          startLine + lineIndex,
          match.start,
          match.end
        )
      );
    }
  }

  return diagnostics;
}

export function fixBareMarkdownPaths(documentPath: string, text: string, graph: DocumentGraph): string {
  const lines = splitLines(text);
  let inFence = false;
  let changed = false;

  const fixedLines = lines.map((line) => {
    if (isFenceBoundary(line)) {
      inFence = !inFence;
      return line;
    }

    if (inFence) {
      return line;
    }

    const matches = findBareMarkdownPathMatches(line);
    if (matches.length === 0) {
      return line;
    }

    let fixed = "";
    let cursor = 0;
    for (const match of matches) {
      const resolvedTarget = resolveReferenceTarget(documentPath, match.target);
      if (!resolvedTarget || !graph.documents[resolvedTarget]) {
        continue;
      }

      fixed += line.slice(cursor, match.start);
      fixed += `[${match.target}](${match.target})`;
      cursor = match.end;
      changed = true;
    }

    if (cursor === 0) {
      return line;
    }

    fixed += line.slice(cursor);
    return fixed;
  });

  return changed ? fixedLines.join("\n") : text;
}

function findBareMarkdownPathMatches(line: string): Array<{ target: string; start: number; end: number }> {
  const ignoredRanges = [
    ...inlineCodeRanges(line),
    ...markdownLinkRanges(line),
    ...autolinkRanges(line)
  ];
  const matches: Array<{ target: string; start: number; end: number }> = [];

  BARE_MARKDOWN_PATH.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BARE_MARKDOWN_PATH.exec(line)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;
    const normalized = raw.startsWith("-") ? raw.slice(1) : raw;
    const normalizedStart = raw.startsWith("-") ? start + 1 : start;

    if (isInsideRange(normalizedStart, end, ignoredRanges)) {
      continue;
    }

    if (hasUrlSchemePrefix(line, normalizedStart) || isLikelyOption(line, start, raw)) {
      continue;
    }

    matches.push({ target: normalized, start: normalizedStart, end });
  }

  return matches;
}

function isFenceBoundary(line: string): boolean {
  return /^\s*(```+|~~~+)/.test(line);
}

function inlineCodeRanges(line: string): InlineRange[] {
  const ranges: InlineRange[] = [];
  let cursor = 0;

  while (cursor < line.length) {
    const start = line.indexOf("`", cursor);
    if (start === -1) {
      break;
    }

    let tickCount = 1;
    while (line[start + tickCount] === "`") {
      tickCount += 1;
    }

    const fence = "`".repeat(tickCount);
    const end = line.indexOf(fence, start + tickCount);
    if (end === -1) {
      break;
    }

    ranges.push({ start, end: end + tickCount });
    cursor = end + tickCount;
  }

  return ranges;
}

function markdownLinkRanges(line: string): InlineRange[] {
  const ranges: InlineRange[] = [];
  const linkPattern = /!?\[[^\]]*]\([^)]+\)/g;
  let match: RegExpExecArray | null;

  while ((match = linkPattern.exec(line)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }

  return ranges;
}

function autolinkRanges(line: string): InlineRange[] {
  const ranges: InlineRange[] = [];
  const autolinkPattern = /https?:\/\/\S+|mailto:\S+/gi;
  let match: RegExpExecArray | null;

  while ((match = autolinkPattern.exec(line)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }

  return ranges;
}

function isInsideRange(start: number, end: number, ranges: InlineRange[]): boolean {
  return ranges.some((range) => start >= range.start && end <= range.end);
}

function hasUrlSchemePrefix(line: string, start: number): boolean {
  const prefix = line.slice(Math.max(0, start - 12), start).toLowerCase();
  return /(?:https?|mailto):\/\/?$/.test(prefix) || prefix.endsWith("mailto:");
}

function isLikelyOption(line: string, start: number, raw: string): boolean {
  return raw.startsWith("-") && line[start - 1] !== undefined && /\S/.test(line[start - 1]);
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
