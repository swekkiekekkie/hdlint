#!/usr/bin/env node
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { loadRuntimeConfig, shouldIgnorePath } from "./config";
import { buildDocumentGraph, normalizeWorkspacePath, readGraphState, writeGraphState } from "./graph";
import { parseHeader, todayIso } from "./header";
import { fixMarkdownDocument, lintMarkdownDocument } from "./linter";
import { DEFAULT_LINT_OPTIONS, DocumentInput, LintDiagnostic } from "./types";

const DEFAULT_STATE_FILE = ".hdlinter/state.json";
const EXCLUDED_DIRS = new Set([".git", "node_modules", ".hdlinter", "dist"]);
const VALID_FLAGS = new Set(["--fix", "--write-state", "--help", "-h", "--version", "-v"]);

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }

  if (args.includes("--version") || args.includes("-v")) {
    console.log(readPackageVersion());
    return;
  }

  const unknownFlag = args.find((arg) => arg.startsWith("-") && !VALID_FLAGS.has(arg));
  if (unknownFlag) {
    console.error(`Unknown option: ${unknownFlag}`);
    console.error("Run `hdlinter --help` for usage.");
    process.exitCode = 2;
    return;
  }

  const writeState = args.includes("--write-state");
  const fix = args.includes("--fix");
  const workspaceArg = args.find((arg) => !arg.startsWith("--")) ?? process.cwd();
  const workspaceRoot = path.resolve(workspaceArg);
  const today = todayIso();
  const runtimeConfig = loadRuntimeConfig(workspaceRoot);
  const lintOptions = {
    ...DEFAULT_LINT_OPTIONS,
    allowMissingHeaders: runtimeConfig.allowMissingHeaders
  };

  const documents = await collectMarkdownDocuments(workspaceRoot, runtimeConfig.ignore, runtimeConfig.allowMissingHeaders);
  const previousGraph = await readGraphState(workspaceRoot, DEFAULT_STATE_FILE);
  let graph = buildDocumentGraph(workspaceRoot, documents);

  if (fix) {
    const changed = await fixDocuments(workspaceRoot, documents, graph, runtimeConfig.allowMissingHeaders, previousGraph, today);
    graph = buildDocumentGraph(workspaceRoot, documents);
    console.log(`Fixed ${changed} Markdown file${changed === 1 ? "" : "s"}.`);
  }

  let errorCount = 0;
  let warningCount = 0;

  for (const document of documents) {
    const diagnostics = lintMarkdownDocument(document.path, document.text, graph, lintOptions, previousGraph, today);
    for (const diagnostic of diagnostics) {
      printDiagnostic(document.path, diagnostic);
      if (diagnostic.severity === "error") {
        errorCount += 1;
      } else if (diagnostic.severity === "warning") {
        warningCount += 1;
      }
    }
  }

  if (writeState || fix) {
    if (errorCount === 0) {
      await writeGraphState(workspaceRoot, DEFAULT_STATE_FILE, graph);
    } else {
      console.error(`\nSkipped writing ${DEFAULT_STATE_FILE} because lint errors remain.`);
    }
  }

  console.log(`\nChecked ${documents.length} Markdown files: ${errorCount} errors, ${warningCount} warnings.`);
  process.exitCode = errorCount > 0 ? 1 : 0;
}

async function fixDocuments(
  workspaceRoot: string,
  documents: DocumentInput[],
  initialGraph: ReturnType<typeof buildDocumentGraph>,
  allowMissingHeaders: boolean,
  previousGraph: ReturnType<typeof buildDocumentGraph> | undefined,
  today: string
): Promise<number> {
  let graph = initialGraph;
  const changedPaths = new Set<string>();

  for (let pass = 0; pass < 3; pass += 1) {
    let passChanged = 0;

    for (const document of documents) {
      if (allowMissingHeaders && !parseHeader(document.text).hasHeaderStart) {
        continue;
      }

      const fixed = fixMarkdownDocument(document.path, document.text, graph, today, true, previousGraph);
      if (fixed !== document.text) {
        document.text = fixed;
        changedPaths.add(document.path);
        passChanged += 1;
      }
    }

    graph = buildDocumentGraph(workspaceRoot, documents);
    if (passChanged === 0) {
      break;
    }
  }

  for (const documentPath of changedPaths) {
    const document = documents.find((candidate) => candidate.path === documentPath);
    if (!document) {
      continue;
    }

    await fs.writeFile(path.join(workspaceRoot, document.path), document.text, "utf8");
  }

  return changedPaths.size;
}

async function collectMarkdownDocuments(workspaceRoot: string, ignorePatterns: string[], allowMissingHeaders: boolean): Promise<DocumentInput[]> {
  const absolutePaths = await walk(workspaceRoot);
  const documents: DocumentInput[] = [];

  for (const absolutePath of absolutePaths) {
    if (!absolutePath.endsWith(".md")) {
      continue;
    }

    const workspacePath = normalizeWorkspacePath(path.relative(workspaceRoot, absolutePath));
    if (shouldIgnorePath(workspacePath, ignorePatterns)) {
      continue;
    }

    const text = await fs.readFile(absolutePath, "utf8");
    if (allowMissingHeaders && !parseHeader(text).hasHeaderStart) {
      continue;
    }

    documents.push({
      path: workspacePath,
      text
    });
  }

  documents.sort((a, b) => a.path.localeCompare(b.path));
  return documents;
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

function printDiagnostic(documentPath: string, diagnostic: LintDiagnostic): void {
  const severity = diagnostic.severity.toUpperCase();
  console.log(`${documentPath}:${diagnostic.line + 1}:${diagnostic.character + 1} ${severity} ${diagnostic.code} ${diagnostic.message}`);
}

function printHelp(): void {
  console.log(`hdlinter

Usage:
  hdlinter [workspace] [options]

Options:
  --fix          Autofix Markdown header issues and write state if clean
  --write-state  Rebuild .hdlinter/state.json after a clean lint
  -v, --version  Print version
  -h, --help     Print this help

Examples:
  hdlinter
  hdlinter docs --write-state
  hdlinter ../aicompliance --fix`);
}

function readPackageVersion(): string {
  const require = createRequire(__filename);
  const packageJson = require("../package.json") as { version?: string };
  return packageJson.version ?? "0.0.0";
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
