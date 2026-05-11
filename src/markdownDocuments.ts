import fs from "node:fs/promises";
import path from "node:path";
import { shouldIgnorePath } from "./config";
import { normalizeWorkspacePath } from "./graph";
import { parseHeader } from "./header";
import type { ResolvedHeaderSchema } from "./schema";
import type { DocumentInput } from "./types";

const EXCLUDED_DIRS = new Set([".git", "node_modules", ".hdlinter", "dist"]);

export interface MarkdownDocumentCollection {
  documents: DocumentInput[];
  ignoredCount: number;
  headerlessAllowedCount: number;
}

export async function collectMarkdownDocuments(
  workspaceRoot: string,
  ignorePatterns: string[],
  allowMissingHeaders: boolean,
  schema: ResolvedHeaderSchema
): Promise<MarkdownDocumentCollection> {
  const absolutePaths = await walk(workspaceRoot);
  const documents: DocumentInput[] = [];
  let ignoredCount = 0;
  let headerlessAllowedCount = 0;

  for (const absolutePath of absolutePaths) {
    if (!absolutePath.endsWith(".md")) {
      continue;
    }

    const workspacePath = normalizeWorkspacePath(path.relative(workspaceRoot, absolutePath));
    if (shouldIgnorePath(workspacePath, ignorePatterns)) {
      ignoredCount += 1;
      continue;
    }

    const text = await fs.readFile(absolutePath, "utf8");
    if (allowMissingHeaders && !parseHeader(text, schema).hasHeaderStart) {
      headerlessAllowedCount += 1;
      continue;
    }

    documents.push({
      path: workspacePath,
      text
    });
  }

  documents.sort((a, b) => a.path.localeCompare(b.path));
  return { documents, ignoredCount, headerlessAllowedCount };
}

async function walk(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const results: string[] = [];

  for (const entry of entries) {
    if (EXCLUDED_DIRS.has(entry.name)) {
      continue;
    }

    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walk(absolutePath)));
    } else if (entry.isFile()) {
      results.push(absolutePath);
    }
  }

  return results;
}
