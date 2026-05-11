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
  const nodes: Record<string, DocumentNode> = {};

  for (const document of documents) {
    const documentPath = normalizeWorkspacePath(document.path);
    const header = parseHeader(document.text);
    const stableMetadata = stableMetadataForHash(document.text);
    nodes[documentPath] = {
      path: documentPath,
      hashSha256: hashSha256(document.text),
      contentHashSha256: contentHashForText(document.text),
      stableMetadataHashSha256: hashSha256(stableMetadata),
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
    generatedAt: "",
    workspaceRoot: ".",
    documents: nodes,
    edges
  };
}

export function bodyForHash(text: string): string {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let bodyStart = 0;

  for (const field of ["Status", "Owner", "Reviewers", "Last updated", "Milestone", "Depends on", "Supersedes"]) {
    const match = /^(?:-\s+)?([^:]+):\s*/.exec(lines[bodyStart] ?? "");
    if (!match || match[1].trim() !== field) {
      bodyStart = 0;
      break;
    }

    bodyStart += 1;
  }

  if (bodyStart > 0 && lines[bodyStart]?.trim() === "") {
    bodyStart += 1;
  }

  const remaining = lines.slice(bodyStart);
  while (remaining.length > 0 && remaining[0].trim() === "") {
    remaining.shift();
  }

  return remaining.join("\n").trimEnd();
}

export function contentHashForText(text: string): string {
  return hashSha256(`${stableMetadataForHash(text)}\n\n${bodyForHash(text)}`);
}

function stableMetadataForHash(text: string): string {
  const header = parseHeader(text);
  const stableValues = {
    Status: header.values.Status ?? "",
    Owner: header.values.Owner ?? "",
    Reviewers: header.values.Reviewers ?? "",
    Milestone: header.values.Milestone ?? "",
    "Depends on": stableReferenceTargets(header.values["Depends on"]),
    Supersedes: stableReferenceTargets(header.values.Supersedes)
  };

  return JSON.stringify(stableValues);
}

function stableReferenceTargets(value: string | undefined): string[] {
  return extractReferenceCandidates(value)
    .map((candidate) => candidate.target)
    .sort();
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
