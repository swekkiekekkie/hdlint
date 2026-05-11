import path from "node:path";
import * as vscode from "vscode";
import { CONFIG_FILE_NAME, addIgnorePattern, loadWorkspaceConfig, shouldIgnorePath } from "./config";
import { markdownFixOptionsForCli } from "./diagnostics";
import { buildDocumentGraph, normalizeWorkspacePath, readGraphState, writeGraphState } from "./graph";
import { parseHeader } from "./header";
import { DEFAULT_LINT_OPTIONS, fixMarkdownDocument, lintMarkdownDocument } from "./linter";
import type { ResolvedHeaderSchema } from "./schema";
import { DocumentGraph, DocumentInput, LintDiagnostic, LintOptions, RuntimeConfig } from "./types";

const SOURCE = "hdlinter";

interface ExtensionSettings {
  enabled: boolean;
  workspaceRoot: string;
  configFound: boolean;
  include: string[];
  exclude: string[];
  stateFile: string;
  lintOptions: LintOptions;
  runtimeConfig: RuntimeConfig;
  schemaErrors: string[];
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
  private readonly output = vscode.window.createOutputChannel("hdlinter");
  private readonly graphByRoot = new Map<string, DocumentGraph>();
  private readonly previousGraphByRoot = new Map<string, DocumentGraph>();
  private disposed = false;

  constructor(private readonly context: vscode.ExtensionContext) {}

  activate(): void {
    this.context.subscriptions.push(this.diagnostics, this.output);
    this.context.subscriptions.push(
      vscode.languages.registerCodeActionsProvider(
        { language: "markdown", scheme: "file" },
        new HeaderCodeActionProvider(() => this.graphByRoot, () => this.previousGraphByRoot),
        { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.SourceFixAll] }
      )
    );

    this.context.subscriptions.push(
      vscode.commands.registerCommand("hdlinter.fixCurrentDocumentHeader", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== "markdown") {
          return;
        }

        await this.rebuildGraphsAndValidate();
        const graph = this.graphForDocument(editor.document);
        if (!graph) {
          return;
        }

        const settings = workspaceSettings(editor.document);
        await applyHeaderFix(editor.document, graph, this.previousGraphForDocument(editor.document), settings.lintOptions.schema);
      })
    );

    this.context.subscriptions.push(
      vscode.commands.registerCommand("hdlinter.fixWorkspaceHeaders", async () => {
        await this.fixWorkspaceHeaders();
      })
    );

    this.context.subscriptions.push(
      vscode.commands.registerCommand("hdlinter.addFileToIgnore", async (uri: vscode.Uri) => {
        await this.addFileToIgnore(uri);
      })
    );

    this.context.subscriptions.push(
      vscode.commands.registerCommand("hdlinter.rebuildGraphState", async () => {
        await this.rebuildGraphsAndValidate({ forceWriteState: true });
        vscode.window.showInformationMessage("hdlinter graph state rebuilt.");
      })
    );

    this.context.subscriptions.push(
      vscode.workspace.onDidSaveTextDocument(async (document) => {
        if (document.languageId === "markdown" || isConfigDocument(document)) {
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
        if (event.affectsConfiguration("hdlinter")) {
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

  private async rebuildGraphsAndValidate(options: { forceWriteState?: boolean } = {}): Promise<void> {
    if (this.disposed) {
      return;
    }

    this.graphByRoot.clear();
    this.previousGraphByRoot.clear();
    const folders = vscode.workspace.workspaceFolders ?? [];

    for (const folder of folders) {
      const settings = getSettings(folder.uri.fsPath);
      if (!settings.enabled) {
        this.diagnostics.clear();
        continue;
      }

      if (settings.schemaErrors.length > 0) {
        this.output.appendLine(`hdlinter config errors (${folder.uri.fsPath}):`);
        for (const message of settings.schemaErrors) {
          this.output.appendLine(`  ${message}`);
        }
        this.output.show(true);
        continue;
      }

      const documents = await collectWorkspaceDocuments(settings);
      const graph = buildDocumentGraph(settings.workspaceRoot, documents, settings.lintOptions.schema);
      const previousGraph = await readGraphState(settings.workspaceRoot, settings.stateFile);
      this.graphByRoot.set(rootKey(settings.workspaceRoot), graph);
      if (previousGraph) {
        this.previousGraphByRoot.set(rootKey(settings.workspaceRoot), previousGraph);
      }

      const allDiagnostics: LintDiagnostic[] = [];
      for (const document of documents) {
        const uri = vscode.Uri.file(path.join(settings.workspaceRoot, document.path));
        const diagnostics = lintMarkdownDocument(document.path, document.text, graph, settings.lintOptions, previousGraph);
        allDiagnostics.push(...diagnostics);
        this.diagnostics.set(uri, diagnostics.map(toVsCodeDiagnostic));
      }

      if (!allDiagnostics.some((diagnostic) => diagnostic.severity === "error")) {
        try {
          await writeGraphState(settings.workspaceRoot, settings.stateFile, graph);
        } catch (error) {
          this.output.appendLine(`Failed to write graph state for ${settings.workspaceRoot}: ${String(error)}`);
        }
      } else if (options.forceWriteState) {
        vscode.window.showWarningMessage("hdlinter did not rebuild graph state because lint errors remain.");
      }
    }

    for (const document of vscode.workspace.textDocuments) {
      if (document.languageId === "markdown" && document.isDirty) {
        this.validateOpenDocument(document);
      }
    }
  }

  private validateOpenDocument(document: vscode.TextDocument): void {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return;
    }

    const settings = getSettings(folder.uri.fsPath);
    if (!settings.enabled || document.uri.scheme !== "file") {
      return;
    }

    if (settings.schemaErrors.length > 0) {
      return;
    }

    const graph = this.graphForDocument(document);
    if (!graph) {
      return;
    }

    const documentPath = normalizeWorkspacePath(path.relative(settings.workspaceRoot, document.uri.fsPath));
    if (shouldIgnorePath(documentPath, settings.runtimeConfig.ignore)) {
      this.diagnostics.delete(document.uri);
      return;
    }

    const previousGraph = this.previousGraphByRoot.get(rootKey(settings.workspaceRoot));
    const diagnostics = lintMarkdownDocument(documentPath, document.getText(), graph, settings.lintOptions, previousGraph);
    this.diagnostics.set(document.uri, diagnostics.map(toVsCodeDiagnostic));
  }

  private graphForDocument(document: vscode.TextDocument): DocumentGraph | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return undefined;
    }

    const settings = getSettings(folder.uri.fsPath);
    return this.graphByRoot.get(rootKey(settings.workspaceRoot));
  }

  private previousGraphForDocument(document: vscode.TextDocument): DocumentGraph | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return undefined;
    }

    const settings = getSettings(folder.uri.fsPath);
    return this.previousGraphByRoot.get(rootKey(settings.workspaceRoot));
  }

  private async fixWorkspaceHeaders(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    let changed = 0;

    for (const folder of folders) {
      const settings = getSettings(folder.uri.fsPath);
      if (!settings.enabled || settings.schemaErrors.length > 0) {
        continue;
      }

      const documents = await collectWorkspaceDocuments(settings);
      let graph = buildDocumentGraph(settings.workspaceRoot, documents, settings.lintOptions.schema);
      const previousGraph = await readGraphState(settings.workspaceRoot, settings.stateFile);
      const edit = new vscode.WorkspaceEdit();
      const markdownFixOptions = markdownFixOptionsForCli({ aggressiveFix: false });

      for (const document of documents) {
        if (settings.runtimeConfig.allowMissingHeaders && !parseHeader(document.text, settings.lintOptions.schema).hasHeaderStart) {
          continue;
        }

        const fixed = fixMarkdownDocument(
          document.path,
          document.text,
          graph,
          undefined,
          true,
          previousGraph,
          settings.lintOptions.schema,
          markdownFixOptions
        );
        if (fixed !== document.text) {
          const uri = vscode.Uri.file(path.join(settings.workspaceRoot, document.path));
          edit.replace(uri, fullDocumentRangeFromText(document.text), fixed);
          document.text = fixed;
          changed += 1;
        }
      }

      if (changed > 0) {
        await vscode.workspace.applyEdit(edit);
      }

      graph = buildDocumentGraph(settings.workspaceRoot, documents, settings.lintOptions.schema);
      const diagnostics = documents.flatMap((document) =>
        lintMarkdownDocument(document.path, document.text, graph, settings.lintOptions, previousGraph)
      );
      if (!diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
        await writeGraphState(settings.workspaceRoot, settings.stateFile, graph);
      }
    }

    await this.rebuildGraphsAndValidate();
    vscode.window.showInformationMessage(`hdlinter fixed ${changed} Markdown file${changed === 1 ? "" : "s"}.`);
  }

  private async addFileToIgnore(uri: vscode.Uri): Promise<void> {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) {
      return;
    }

    const settings = getSettings(folder.uri.fsPath);
    if (!settings.enabled) {
      return;
    }

    const relativePath = normalizeWorkspacePath(path.relative(settings.workspaceRoot, uri.fsPath));
    try {
      addIgnorePattern(settings.workspaceRoot, relativePath, { searchUp: true, createIfMissing: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      vscode.window.showErrorMessage(`hdlinter: could not update config (${message}).`);
      return;
    }
    this.diagnostics.delete(uri);
    await this.rebuildGraphsAndValidate({ forceWriteState: true });
    vscode.window.showInformationMessage(`hdlinter ignored ${relativePath}.`);
  }
}

class HeaderCodeActionProvider implements vscode.CodeActionProvider {
  constructor(
    private readonly graphByRoot: () => Map<string, DocumentGraph>,
    private readonly previousGraphByRoot: () => Map<string, DocumentGraph>
  ) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
    token: vscode.CancellationToken
  ): vscode.ProviderResult<vscode.CodeAction[]> {
    void token;
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      return [];
    }

    const settings = getSettings(folder.uri.fsPath);
    if (!settings.enabled || settings.schemaErrors.length > 0) {
      return [];
    }

    const graph = this.graphByRoot().get(rootKey(settings.workspaceRoot));
    if (!graph) {
      return [];
    }
    const previousGraph = this.previousGraphByRoot().get(rootKey(settings.workspaceRoot));

    const diagnostics = context.diagnostics.filter((diagnostic) => diagnostic.source === SOURCE);
    if (diagnostics.length === 0) {
      return [];
    }

    const schema = settings.lintOptions.schema;
    const actions = [
      createPreferredFixAction(document, graph, previousGraph, schema),
      createStripUnknownHeaderAction(document, graph, previousGraph, schema),
      createSourceFixAllAction(document, graph, previousGraph, schema)
    ];

    if (diagnostics.some((diagnostic) => String(diagnostic.code) === "missing-header")) {
      actions.push(createIgnoreFileAction(document));
    }

    return actions;
  }
}

async function collectWorkspaceDocuments(settings: ExtensionSettings): Promise<DocumentInput[]> {
  const seen = new Set<string>();
  const documents: DocumentInput[] = [];
  const exclude = toGlobUnion(settings.exclude);
  const baseUri = vscode.Uri.file(settings.workspaceRoot);

  for (const include of settings.include) {
    const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(baseUri, include), exclude);
    for (const uri of uris) {
      if (seen.has(uri.fsPath)) {
        continue;
      }

      seen.add(uri.fsPath);
      const relativePath = normalizeWorkspacePath(path.relative(settings.workspaceRoot, uri.fsPath));
      if (shouldIgnorePath(relativePath, settings.runtimeConfig.ignore)) {
        continue;
      }

      const bytes = await vscode.workspace.fs.readFile(uri);
      const text = Buffer.from(bytes).toString("utf8");
      if (settings.runtimeConfig.allowMissingHeaders && !parseHeader(text, settings.lintOptions.schema).hasHeaderStart) {
        continue;
      }

      documents.push({
        path: relativePath,
        text
      });
    }
  }

  documents.sort((a, b) => a.path.localeCompare(b.path));
  return documents;
}

function getSettings(workspaceRoot: string): ExtensionSettings {
  const config = vscode.workspace.getConfiguration("hdlinter");
  const workspaceConfig = loadWorkspaceConfig(workspaceRoot, { searchUp: true, createIfMissing: false });
  const extensionEnabled = config.get("enabled", true);
  return {
    enabled: extensionEnabled && workspaceConfig.configFound,
    workspaceRoot: workspaceConfig.workspaceRoot,
    configFound: workspaceConfig.configFound,
    include: config.get("include", ["**/*.md"]),
    exclude: config.get("exclude", ["**/.git/**", "**/node_modules/**", "**/.hdlinter/**"]),
    stateFile: config.get("stateFile", ".hdlinter/state.json"),
    lintOptions: {
      allowedStatuses: config.get("allowedStatuses", DEFAULT_LINT_OPTIONS.allowedStatuses),
      requireReferenceDates: config.get("requireReferenceDates", DEFAULT_LINT_OPTIONS.requireReferenceDates),
      warnWhenDependencyNewer: config.get("warnWhenDependencyNewer", DEFAULT_LINT_OPTIONS.warnWhenDependencyNewer),
      validateSupersedesNotNewer: config.get("validateSupersedesNotNewer", DEFAULT_LINT_OPTIONS.validateSupersedesNotNewer),
      requireListHeader: config.get("requireListHeader", DEFAULT_LINT_OPTIONS.requireListHeader),
      allowMissingHeaders: workspaceConfig.runtime.allowMissingHeaders,
      schema: workspaceConfig.schema
    },
    runtimeConfig: workspaceConfig.runtime,
    schemaErrors: workspaceConfig.schemaErrors
  };
}

function workspaceSettings(document: vscode.TextDocument): ExtensionSettings {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  const root = folder?.uri.fsPath ?? path.dirname(document.uri.fsPath);
  return getSettings(root);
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
  const severity =
    diagnostic.severity === "error"
      ? vscode.DiagnosticSeverity.Error
      : diagnostic.severity === "warning"
        ? vscode.DiagnosticSeverity.Warning
        : vscode.DiagnosticSeverity.Information;

  const vscodeDiagnostic = new vscode.Diagnostic(range, diagnostic.message, severity);
  vscodeDiagnostic.source = SOURCE;
  vscodeDiagnostic.code = diagnostic.code;
  return vscodeDiagnostic;
}

function createPreferredFixAction(
  document: vscode.TextDocument,
  graph: DocumentGraph,
  previousGraph: DocumentGraph | undefined,
  schema: ResolvedHeaderSchema
): vscode.CodeAction {
  const action = new vscode.CodeAction("Fix document header lint issues", vscode.CodeActionKind.QuickFix);
  action.edit = new vscode.WorkspaceEdit();
  action.edit.replace(
    document.uri,
    fullDocumentRange(document),
    fixMarkdownDocument(
      documentPath(document),
      document.getText(),
      graph,
      undefined,
      true,
      previousGraph,
      schema,
      markdownFixOptionsForCli({ aggressiveFix: false })
    )
  );
  action.diagnostics = [];
  action.isPreferred = true;
  return action;
}

function createStripUnknownHeaderAction(
  document: vscode.TextDocument,
  graph: DocumentGraph,
  previousGraph: DocumentGraph | undefined,
  schema: ResolvedHeaderSchema
): vscode.CodeAction {
  const action = new vscode.CodeAction("Remove header fields not in schema", vscode.CodeActionKind.QuickFix);
  action.edit = new vscode.WorkspaceEdit();
  action.edit.replace(
    document.uri,
    fullDocumentRange(document),
    fixMarkdownDocument(
      documentPath(document),
      document.getText(),
      graph,
      undefined,
      true,
      previousGraph,
      schema,
      markdownFixOptionsForCli({ aggressiveFix: true })
    )
  );
  return action;
}

function createSourceFixAllAction(
  document: vscode.TextDocument,
  graph: DocumentGraph,
  previousGraph: DocumentGraph | undefined,
  schema: ResolvedHeaderSchema
): vscode.CodeAction {
  const action = new vscode.CodeAction("Fix all (safe + placeholders)", vscode.CodeActionKind.SourceFixAll);
  action.edit = new vscode.WorkspaceEdit();
  action.edit.replace(
    document.uri,
    fullDocumentRange(document),
    fixMarkdownDocument(
      documentPath(document),
      document.getText(),
      graph,
      undefined,
      true,
      previousGraph,
      schema,
      markdownFixOptionsForCli({ aggressiveFix: false })
    )
  );
  return action;
}

function createIgnoreFileAction(document: vscode.TextDocument): vscode.CodeAction {
  const action = new vscode.CodeAction("Add file to hdlinter ignore list", vscode.CodeActionKind.QuickFix);
  action.command = {
    title: "Add file to hdlinter ignore list",
    command: "hdlinter.addFileToIgnore",
    arguments: [document.uri]
  };
  return action;
}

async function applyHeaderFix(
  document: vscode.TextDocument,
  graph: DocumentGraph,
  previousGraph: DocumentGraph | undefined,
  schema: ResolvedHeaderSchema
): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    document.uri,
    fullDocumentRange(document),
    fixMarkdownDocument(
      documentPath(document),
      document.getText(),
      graph,
      undefined,
      true,
      previousGraph,
      schema,
      markdownFixOptionsForCli({ aggressiveFix: false })
    )
  );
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

  const settings = getSettings(folder.uri.fsPath);
  return normalizeWorkspacePath(path.relative(settings.workspaceRoot, document.uri.fsPath));
}

function isConfigDocument(document: vscode.TextDocument): boolean {
  return path.basename(document.uri.fsPath) === CONFIG_FILE_NAME;
}

function rootKey(workspaceRoot: string): string {
  return vscode.Uri.file(workspaceRoot).toString();
}
