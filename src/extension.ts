import path from "node:path";
import * as vscode from "vscode";
import { buildDocumentGraph, normalizeWorkspacePath, writeGraphState } from "./graph";
import { fixMarkdownDocument, lintMarkdownDocument } from "./linter";
import { DEFAULT_LINT_OPTIONS, DocumentGraph, DocumentInput, LintDiagnostic, LintOptions } from "./types";

const SOURCE = "hdlint";

interface ExtensionSettings {
  enabled: boolean;
  include: string[];
  exclude: string[];
  stateFile: string;
  lintOptions: LintOptions;
}

export function activate(context: vscode.ExtensionContext): void {
  const controller = new HeaderLintController(context);
  context.subscriptions.push(controller);
  controller.activate();
}

export function deactivate(): void {
  // VS Code disposes subscriptions registered in activate.
}

class HeaderLintController implements vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection(SOURCE);
  private readonly output = vscode.window.createOutputChannel("HDLint");
  private readonly graphByRoot = new Map<string, DocumentGraph>();
  private disposed = false;

  constructor(private readonly context: vscode.ExtensionContext) {}

  activate(): void {
    this.context.subscriptions.push(this.diagnostics, this.output);
    this.context.subscriptions.push(
      vscode.languages.registerCodeActionsProvider(
        { language: "markdown", scheme: "file" },
        new HeaderCodeActionProvider(() => this.graphByRoot),
        { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.SourceFixAll] }
      )
    );

    this.context.subscriptions.push(
      vscode.commands.registerCommand("hdlint.fixCurrentDocumentHeader", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== "markdown") {
          return;
        }

        await this.rebuildGraphsAndValidate();
        const graph = this.graphForDocument(editor.document);
        if (!graph) {
          return;
        }

        await applyHeaderFix(editor.document, graph);
      })
    );

    this.context.subscriptions.push(
      vscode.commands.registerCommand("hdlint.fixWorkspaceHeaders", async () => {
        await this.fixWorkspaceHeaders();
      })
    );

    this.context.subscriptions.push(
      vscode.commands.registerCommand("hdlint.rebuildGraphState", async () => {
        await this.rebuildGraphsAndValidate();
        vscode.window.showInformationMessage("HDLint graph state rebuilt.");
      })
    );

    this.context.subscriptions.push(
      vscode.workspace.onDidSaveTextDocument(async (document) => {
        if (document.languageId === "markdown") {
          await this.rebuildGraphsAndValidate();
        }
      })
    );

    this.context.subscriptions.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.languageId === "markdown") {
          this.validateOpenDocument(event.document);
        }
      })
    );

    this.context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("hdlint")) {
          void this.rebuildGraphsAndValidate();
        }
      })
    );

    void this.rebuildGraphsAndValidate();
  }

  dispose(): void {
    this.disposed = true;
    this.diagnostics.dispose();
    this.output.dispose();
  }

  private async rebuildGraphsAndValidate(): Promise<void> {
    if (this.disposed) {
      return;
    }

    const settings = getSettings();
    if (!settings.enabled) {
      this.diagnostics.clear();
      return;
    }

    this.graphByRoot.clear();
    const folders = vscode.workspace.workspaceFolders ?? [];

    for (const folder of folders) {
      const documents = await collectWorkspaceDocuments(folder, settings);
      const graph = buildDocumentGraph(folder.uri.fsPath, documents);
      this.graphByRoot.set(folder.uri.toString(), graph);

      try {
        await writeGraphState(folder.uri.fsPath, settings.stateFile, graph);
      } catch (error) {
        this.output.appendLine(`Failed to write graph state for ${folder.uri.fsPath}: ${String(error)}`);
      }

      for (const document of documents) {
        const uri = vscode.Uri.file(path.join(folder.uri.fsPath, document.path));
        const diagnostics = lintMarkdownDocument(document.path, document.text, graph, settings.lintOptions);
        this.diagnostics.set(uri, diagnostics.map(toVsCodeDiagnostic));
      }
    }

    for (const document of vscode.workspace.textDocuments) {
      if (document.languageId === "markdown" && document.isDirty) {
        this.validateOpenDocument(document);
      }
    }
  }

  private validateOpenDocument(document: vscode.TextDocument): void {
    const settings = getSettings();
    if (!settings.enabled || document.uri.scheme !== "file") {
      return;
    }

    const graph = this.graphForDocument(document);
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!graph || !folder) {
      return;
    }

    const documentPath = normalizeWorkspacePath(path.relative(folder.uri.fsPath, document.uri.fsPath));
    const diagnostics = lintMarkdownDocument(documentPath, document.getText(), graph, settings.lintOptions);
    this.diagnostics.set(document.uri, diagnostics.map(toVsCodeDiagnostic));
  }

  private graphForDocument(document: vscode.TextDocument): DocumentGraph | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return undefined;
    }

    return this.graphByRoot.get(folder.uri.toString());
  }

  private async fixWorkspaceHeaders(): Promise<void> {
    const settings = getSettings();
    const folders = vscode.workspace.workspaceFolders ?? [];
    let changed = 0;

    for (const folder of folders) {
      const documents = await collectWorkspaceDocuments(folder, settings);
      let graph = buildDocumentGraph(folder.uri.fsPath, documents);
      const edit = new vscode.WorkspaceEdit();

      for (const document of documents) {
        const fixed = fixMarkdownDocument(document.path, document.text, graph);
        if (fixed !== document.text) {
          const uri = vscode.Uri.file(path.join(folder.uri.fsPath, document.path));
          edit.replace(uri, fullDocumentRangeFromText(document.text), fixed);
          document.text = fixed;
          changed += 1;
        }
      }

      if (changed > 0) {
        await vscode.workspace.applyEdit(edit);
      }

      graph = buildDocumentGraph(folder.uri.fsPath, documents);
      await writeGraphState(folder.uri.fsPath, settings.stateFile, graph);
    }

    await this.rebuildGraphsAndValidate();
    vscode.window.showInformationMessage(`HDLint fixed ${changed} Markdown file${changed === 1 ? "" : "s"}.`);
  }
}

class HeaderCodeActionProvider implements vscode.CodeActionProvider {
  constructor(private readonly graphByRoot: () => Map<string, DocumentGraph>) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return [];
    }

    const graph = this.graphByRoot().get(folder.uri.toString());
    if (!graph) {
      return [];
    }

    const diagnostics = context.diagnostics.filter((diagnostic) => diagnostic.source === SOURCE);
    if (diagnostics.length === 0) {
      return [];
    }

    return [createFixDocumentAction(document, graph)];
  }
}

async function collectWorkspaceDocuments(folder: vscode.WorkspaceFolder, settings: ExtensionSettings): Promise<DocumentInput[]> {
  const seen = new Set<string>();
  const documents: DocumentInput[] = [];
  const exclude = toGlobUnion(settings.exclude);

  for (const include of settings.include) {
    const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, include), exclude);
    for (const uri of uris) {
      if (seen.has(uri.fsPath)) {
        continue;
      }

      seen.add(uri.fsPath);
      const bytes = await vscode.workspace.fs.readFile(uri);
      documents.push({
        path: normalizeWorkspacePath(path.relative(folder.uri.fsPath, uri.fsPath)),
        text: Buffer.from(bytes).toString("utf8")
      });
    }
  }

  documents.sort((a, b) => a.path.localeCompare(b.path));
  return documents;
}

function getSettings(): ExtensionSettings {
  const config = vscode.workspace.getConfiguration("hdlint");
  return {
    enabled: config.get("enabled", true),
    include: config.get("include", ["**/*.md"]),
    exclude: config.get("exclude", ["**/.git/**", "**/node_modules/**", "**/.hdlint/**"]),
    stateFile: config.get("stateFile", ".hdlint/state.json"),
    lintOptions: {
      allowedStatuses: config.get("allowedStatuses", DEFAULT_LINT_OPTIONS.allowedStatuses),
      requireReferenceDates: config.get("requireReferenceDates", DEFAULT_LINT_OPTIONS.requireReferenceDates),
      warnWhenDependencyNewer: config.get("warnWhenDependencyNewer", DEFAULT_LINT_OPTIONS.warnWhenDependencyNewer),
      validateSupersedesNotNewer: config.get("validateSupersedesNotNewer", DEFAULT_LINT_OPTIONS.validateSupersedesNotNewer)
    }
  };
}

function toGlobUnion(patterns: string[]): string {
  if (patterns.length === 0) {
    return "";
  }

  if (patterns.length === 1) {
    return patterns[0];
  }

  return `{${patterns.join(",")}}`;
}

function toVsCodeDiagnostic(diagnostic: LintDiagnostic): vscode.Diagnostic {
  const range = new vscode.Range(
    new vscode.Position(diagnostic.line, diagnostic.character),
    new vscode.Position(diagnostic.endLine, diagnostic.endCharacter)
  );
  const severity = diagnostic.severity === "error"
    ? vscode.DiagnosticSeverity.Error
    : diagnostic.severity === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : vscode.DiagnosticSeverity.Information;

  const vscodeDiagnostic = new vscode.Diagnostic(range, diagnostic.message, severity);
  vscodeDiagnostic.source = SOURCE;
  vscodeDiagnostic.code = diagnostic.code;
  return vscodeDiagnostic;
}

function createFixDocumentAction(document: vscode.TextDocument, graph: DocumentGraph): vscode.CodeAction {
  const action = new vscode.CodeAction("Fix document header lint issues", vscode.CodeActionKind.QuickFix);
  action.edit = new vscode.WorkspaceEdit();
  action.edit.replace(document.uri, fullDocumentRange(document), fixMarkdownDocument(documentPath(document), document.getText(), graph));
  action.diagnostics = [];
  action.isPreferred = true;
  return action;
}

async function applyHeaderFix(document: vscode.TextDocument, graph: DocumentGraph): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, fullDocumentRange(document), fixMarkdownDocument(documentPath(document), document.getText(), graph));
  await vscode.workspace.applyEdit(edit);
}

function fullDocumentRange(document: vscode.TextDocument): vscode.Range {
  const lastLine = document.lineAt(Math.max(0, document.lineCount - 1));
  return new vscode.Range(new vscode.Position(0, 0), lastLine.range.end);
}

function fullDocumentRangeFromText(text: string): vscode.Range {
  const lines = text.split(/\r?\n/);
  const lastLineIndex = Math.max(0, lines.length - 1);
  return new vscode.Range(new vscode.Position(0, 0), new vscode.Position(lastLineIndex, lines[lastLineIndex].length));
}

function documentPath(document: vscode.TextDocument): string {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) {
    return normalizeWorkspacePath(path.basename(document.uri.fsPath));
  }

  return normalizeWorkspacePath(path.relative(folder.uri.fsPath, document.uri.fsPath));
}
