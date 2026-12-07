import * as vscode from "vscode";
import {
  formatPythonTerminalCommand,
  resolvePythonInterpreter,
  type ResolvedPython,
} from "./pythonResolver";

export function getWorkspacePython(): ResolvedPython {
  const pylotCfg = vscode.workspace.getConfiguration("pylotos");
  const configured = pylotCfg.get<string>("pythonPath", "").trim();
  const pyExtPath = vscode.workspace
    .getConfiguration("python")
    .get<string>("defaultInterpreterPath", "")
    .trim();
  const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  return resolvePythonInterpreter({
    configuredPath: configured || pyExtPath,
    workspaceRoots,
  });
}

export function buildPythonTerminalLine(args: string[]): string {
  return formatPythonTerminalCommand(getWorkspacePython(), args);
}
