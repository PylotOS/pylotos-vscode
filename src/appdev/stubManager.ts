import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

/**
 * Registers bundled PEP 561 `.pyi` type stubs into both BasedPyright (Open VSX) and
 * Pyright/Pylance `extraPaths` so `import hal` and `import pylotos.ui as ui` get
 * immediate zero-setup IntelliSense in VSCodium, Cursor, Windsurf, Theia, and VS Code.
 */
export async function configurePythonStubs(extensionPath: string, interactive = false): Promise<string | undefined> {
  const stubsDir = path.join(extensionPath, "stubs");
  if (!fs.existsSync(stubsDir)) {
    if (interactive) {
      vscode.window.showWarningMessage("Bundled PylotOS stubs/ directory not found.");
    }
    return undefined;
  }

  const target = vscode.workspace.workspaceFolders?.length
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;

  const keys = [
    { section: "basedpyright.analysis", key: "extraPaths" },
    { section: "python.analysis", key: "extraPaths" },
  ];

  for (const { section, key } of keys) {
    try {
      const cfg = vscode.workspace.getConfiguration(section);
      const cur = cfg.get<string[]>(key, []);
      if (!cur.includes(stubsDir)) {
        await cfg.update(key, [...cur, stubsDir], target);
      }
    } catch {
      // Ignore if neither python nor basedpyright schema is registered in current IDE
    }
  }

  if (interactive) {
    vscode.window.showInformationMessage(`PylotOS IntelliSense stubs configured (${stubsDir}).`);
  }
  return stubsDir;
}
