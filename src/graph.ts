import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { extractReferenceCandidates, parseHeader, resolveReferenceTarget, titleFromMarkdown } from "./header";
import { DocumentGraph, DocumentInput, DocumentNode, GraphEdge, GraphEdgeKind } from "./types";

export function normalizeWorkspacePath(filePath: string): string {
  return filePath.split(path.sep).join(path.posix.sep).replace(/^\.\//, "");
}

export function hashSha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function buildDocumentGraph(workspaceRoot: string, documents: DocumentInput[]): DocumentGraph {
  const normalizedRoot = path.resolve(workspaceRoot);
  const nodes: Record<string, DocumentNode> = {};

  for (const document of documents) {
    const documentPath = normalizeWorkspacePath(document.path);
    const header = parseHeader(document.text);
    nodes[documentPath] = {
      path: documentPath,
      hashSha256: hashSha256(document.text),
      status: header.values.Status,
      owner: header.values.Owner,
      reviewers: header.values.Reviewers,
      lastUpdated: header.values["Last updated"],
      milestone: header.values.Milestone,
      title: titleFromMarkdown(document.text)
    };
  }

  const edges: GraphEdge[] = [];
  for (const document of documents) {
    const from = normalizeWorkspacePath(document.path);
    const header = parseHeader(document.text);
    collectEdges("dependsOn", from, header.values["Depends on"], nodes, edges);
    collectEdges("supersedes", from, header.values.Supersedes, nodes, edges);
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    workspaceRoot: normalizedRoot,
    documents: nodes,
    edges
  };
}

function collectEdges(
  kind: GraphEdgeKind,
  from: string,
  value: string | undefined,
  nodes: Record<string, DocumentNode>,
  edges: GraphEdge[]
): void {
  const candidates = extractReferenceCandidates(value);
  for (const reference of candidates) {
    const to = resolveReferenceTarget(from, reference.target) ?? reference.target;
    const targetNode = nodes[to];
    edges.push({
      from,
      to,
      kind,
      label: reference.label,
      declaredLastUpdated: reference.declaredLastUpdated,
      actualLastUpdated: targetNode?.lastUpdated,
      targetExists: Boolean(targetNode)
    });
  }
}

export async function writeGraphState(workspaceRoot: string, stateFile: string, graph: DocumentGraph): Promise<void> {
  const absolutePath = path.resolve(workspaceRoot, stateFile);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, `${JSON.stringify(graph, null, 2)}\n`, "utf8");
}

export async function readGraphState(workspaceRoot: string, stateFile: string): Promise<DocumentGraph | undefined> {
  try {
    const absolutePath = path.resolve(workspaceRoot, stateFile);
    const raw = await fs.readFile(absolutePath, "utf8");
    return JSON.parse(raw) as DocumentGraph;
  } catch {
    return undefined;
  }
}
