import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { extractReferenceCandidates, resolveReferenceTarget, splitLines, titleFromMarkdown } from "./header";
import { headerBlockEndLineExclusive, mergeCanonicalHeaderValues } from "./reconcile";
import type { ResolvedHeaderSchema } from "./schema";
import { DocumentGraph, DocumentInput, DocumentNode, GraphEdge, GraphEdgeKind } from "./types";

export function normalizeWorkspacePath(filePath: string): string {
  return filePath.split(path.sep).join(path.posix.sep).replace(/^\.\//, "");
}

export function hashSha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function buildDocumentGraph(
  workspaceRoot: string,
  documents: DocumentInput[],
  schema: ResolvedHeaderSchema
): DocumentGraph {
  const nodes: Record<string, DocumentNode> = {};

  const dependsField = schema.fields.find((f) => f.edgeKind === "dependsOn");
  const supersedesField = schema.fields.find((f) => f.edgeKind === "supersedes");
  const lastUpdatedField = schema.fields.find((f) => f.role === "lastUpdated");

  for (const document of documents) {
    const documentPath = normalizeWorkspacePath(document.path);
    const merged = mergeCanonicalHeaderValues(document.text, schema);
    const stableMetadata = stableMetadataForHash(document.text, schema);

    nodes[documentPath] = {
      path: documentPath,
      hashSha256: hashSha256(document.text),
      contentHashSha256: contentHashForText(document.text, schema),
      stableMetadataHashSha256: hashSha256(stableMetadata),
      status: merged.Status,
      owner: merged.Owner,
      reviewers: merged.Reviewers,
      lastUpdated: lastUpdatedField ? merged[lastUpdatedField.name] : merged["Last updated"],
      milestone: merged.Milestone,
      title: titleFromMarkdown(document.text)
    };
  }

  const edges: GraphEdge[] = [];
  for (const document of documents) {
    const from = normalizeWorkspacePath(document.path);
    const merged = mergeCanonicalHeaderValues(document.text, schema);
    if (dependsField) {
      collectEdges("dependsOn", from, merged[dependsField.name], nodes, edges);
    }
    if (supersedesField) {
      collectEdges("supersedes", from, merged[supersedesField.name], nodes, edges);
    }
  }

  return {
    version: 1,
    generatedAt: "",
    workspaceRoot: ".",
    documents: nodes,
    edges
  };
}

export function bodyForHash(text: string, schema: ResolvedHeaderSchema): string {
  const bodyStart = headerBlockEndLineExclusive(text, schema);
  const lines = splitLines(text);
  const remaining = lines.slice(bodyStart);
  while (remaining.length > 0 && remaining[0].trim() === "") {
    remaining.shift();
  }

  return remaining.join("\n").trimEnd();
}

export function contentHashForText(text: string, schema: ResolvedHeaderSchema): string {
  return hashSha256(`${stableMetadataForHash(text, schema)}\n\n${bodyForHash(text, schema)}`);
}

export function stableMetadataForHash(text: string, schema: ResolvedHeaderSchema): string {
  const merged = mergeCanonicalHeaderValues(text, schema);
  const stableValues: Record<string, string | string[]> = {};
  for (const field of schema.fields) {
    if (field.freshness === "stable") {
      stableValues[field.name] = merged[field.name] ?? "";
    } else if (field.freshness === "stable-targets") {
      stableValues[field.name] = stableReferenceTargets(merged[field.name]);
    }
  }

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
