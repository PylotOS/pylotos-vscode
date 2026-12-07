import * as vscode from "vscode";
import { analyzeMicroPythonSource } from "./micropythonLintCore";

export class MicroPythonDiagnosticsProvider implements vscode.CodeActionProvider, vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection("pylotos");
  private readonly disposables: vscode.Disposable[] = [];
  private activeModules: string[] | undefined;
  private activeChip: string | undefined;

  constructor() {
    this.disposables.push(
      this.collection,
      vscode.workspace.onDidOpenTextDocument((doc) => this.lintDocument(doc)),
      vscode.workspace.onDidChangeTextDocument((ev) => this.lintDocument(ev.document)),
      vscode.workspace.onDidCloseTextDocument((doc) => this.collection.delete(doc.uri)),
      vscode.languages.registerCodeActionsProvider({ language: "python" }, this, {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
      }),
    );

    for (const doc of vscode.workspace.textDocuments) {
      this.lintDocument(doc);
    }
  }

  updateTargetContext(chip?: string, modules?: string[]): void {
    this.activeChip = chip;
    this.activeModules = modules;
    for (const doc of vscode.workspace.textDocuments) {
      this.lintDocument(doc);
    }
  }

  private shouldLint(doc: vscode.TextDocument): boolean {
    if (doc.languageId !== "python") return false;
    const enabled = vscode.workspace.getConfiguration("pylotos").get<boolean>("enableMicroPythonLinter", true);
    if (!enabled) return false;
    // Skip host tools / tests directories inside firmware repo
    const p = doc.uri.fsPath.replace(/\\/g, "/");
    if (p.includes("/tests/") || p.includes("/tools/") || p.includes("/python_helpers/")) {
      return false;
    }
    const text = doc.getText();
    // Only lint files that appear to target PylotOS / MicroPython or live under apps/
    return (
      p.includes("/apps/") ||
      /\bimport\s+(hal|sys_ota|sys_web|pylotos|machine|framebuf)\b/.test(text) ||
      /\bfrom\s+pylotos\b/.test(text)
    );
  }

  lintDocument(doc: vscode.TextDocument): void {
    if (!this.shouldLint(doc)) {
      this.collection.delete(doc.uri);
      return;
    }
    const findings = analyzeMicroPythonSource(doc.getText(), {
      compiledModules: this.activeModules,
      boardChip: this.activeChip,
    });
    const diags = findings.map((f) => {
      const range = new vscode.Range(f.line, f.colStart, f.line, f.colEnd);
      const sev =
        f.severity === "error"
          ? vscode.DiagnosticSeverity.Error
          : f.severity === "warning"
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information;
      const d = new vscode.Diagnostic(range, f.message, sev);
      d.source = "PylotOS";
      d.code = f.code;
      return d;
    });
    this.collection.set(doc.uri, diags);
  }

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const diag of context.diagnostics) {
      if (diag.source !== "PylotOS") continue;
      if (diag.code === "MPY005") {
        const fix = new vscode.CodeAction('Replace `.splitlines()` with `.split("\\n")`', vscode.CodeActionKind.QuickFix);
        fix.edit = new vscode.WorkspaceEdit();
        fix.edit.replace(document.uri, diag.range, '.split("\\n")');
        fix.diagnostics = [diag];
        fix.isPreferred = true;
        actions.push(fix);
      } else if (diag.code === "MPY008") {
        const fix = new vscode.CodeAction('Replace `"latin-1"` with `"utf-8"`', vscode.CodeActionKind.QuickFix);
        fix.edit = new vscode.WorkspaceEdit();
        fix.edit.replace(document.uri, diag.range, '"utf-8"');
        fix.diagnostics = [diag];
        fix.isPreferred = true;
        actions.push(fix);
      } else if (diag.code === "MPY001") {
        const fix = new vscode.CodeAction("Remove `from __future__ import annotations`", vscode.CodeActionKind.QuickFix);
        fix.edit = new vscode.WorkspaceEdit();
        fix.edit.delete(document.uri, document.lineAt(diag.range.start.line).rangeIncludingLineBreak);
        fix.diagnostics = [diag];
        fix.isPreferred = true;
        actions.push(fix);
      }
    }
    return actions;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
