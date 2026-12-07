import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import * as vscode from "vscode";

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 8080;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function detectSdkSrcPath(): string {
  const configured = vscode.workspace.getConfiguration("pylotos").get<string>("sdkRepoPath", "").trim();
  if (configured) {
    const candidate = path.join(configured, "src");
    return fs.existsSync(candidate) ? candidate : configured;
  }
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const direct = path.join(folder.uri.fsPath, "src", "pylotos_sim");
    if (fs.existsSync(direct)) return path.join(folder.uri.fsPath, "src");
    const submod = path.join(folder.uri.fsPath, "libs", "pylotos-sdk", "src", "pylotos_sim");
    if (fs.existsSync(submod)) return path.join(folder.uri.fsPath, "libs", "pylotos-sdk", "src");
    const sibling = path.resolve(folder.uri.fsPath, "..", "pylotos-sdk", "src", "pylotos_sim");
    if (fs.existsSync(sibling)) return path.resolve(folder.uri.fsPath, "..", "pylotos-sdk", "src");
  }
  return "";
}

export function openSimulatorWebview(url: string, boardId: string): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(
    "pylotosSimulator",
    `PylotOS Simulator — ${boardId}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  panel.webview.html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  html, body { margin:0; padding:0; width:100%; height:100%; background:#0B1120; overflow:hidden; }
  iframe { border:0; width:100%; height:100%; display:block; }
</style>
</head>
<body>
  <iframe src="${url}" sandbox="allow-scripts allow-same-origin allow-downloads allow-forms"></iframe>
</body>
</html>`;
  return panel;
}

export class SimulatorDebugProvider implements vscode.DebugConfigurationProvider {
  private previewProc?: ChildProcessWithoutNullStreams;

  constructor(private readonly extensionPath: string) {}

  private get pythonCmd(): string {
    return vscode.workspace.getConfiguration("pylotos").get<string>("pythonPath", "python3") || "python3";
  }

  private get launcherScript(): string {
    return path.join(this.extensionPath, "python_helpers", "sim_debug_launcher.py");
  }

  async launchPreview(scriptPath: string, boardId: string, theme = "dark"): Promise<void> {
    if (this.previewProc && !this.previewProc.killed) {
      this.previewProc.kill();
    }
    const port = await findFreePort();
    const sdkSrc = detectSdkSrcPath();
    const args = [this.launcherScript, scriptPath, "--board", boardId, "--port", String(port), "--theme", theme];
    if (sdkSrc) args.push("--sdk-path", sdkSrc);

    const proc = spawn(this.pythonCmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.previewProc = proc;
    const outChan = vscode.window.createOutputChannel("PylotOS Simulator");
    outChan.show(true);

    let opened = false;
    proc.stdout.on("data", (buf: Buffer) => {
      const txt = buf.toString("utf8");
      outChan.append(txt);
      const match = txt.match(/@@PYLOT_SIM_READY:(\{[^\n]+\})/);
      if (match && !opened) {
        opened = true;
        try {
          const info = JSON.parse(match[1]) as { url: string; board_id: string };
          const panel = openSimulatorWebview(info.url, info.board_id);
          panel.onDidDispose(() => {
            if (this.previewProc === proc && !proc.killed) proc.kill();
          });
        } catch {
          // ignore
        }
      }
    });
    proc.stderr.on("data", (buf: Buffer) => outChan.append(buf.toString("utf8")));
  }

  async resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
  ): Promise<vscode.DebugConfiguration | undefined> {
    const program =
      (config.program as string | undefined) || vscode.window.activeTextEditor?.document.uri.fsPath || "";
    if (!program) {
      vscode.window.showErrorMessage("Open a MicroPython .py app file before starting Simulator Debug.");
      return undefined;
    }

    const board =
      (config.board as string | undefined) ||
      vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    const theme = (config.theme as string | undefined) || "dark";
    const port = Number(config.port || 0) || (await findFreePort());
    const sdkSrc = detectSdkSrcPath();

    const launcherArgs = [program, "--board", board, "--port", String(port), "--theme", theme];
    if (sdkSrc) launcherArgs.push("--sdk-path", sdkSrc);

    // Schedule opening the embedded simulator preview once debugpy binds the local HTTP server
    setTimeout(() => {
      openSimulatorWebview(`http://127.0.0.1:${port}`, board);
    }, 1200);

    // Delegate actual breakpoint stepping to Python debugpy (supported in VS Code / VSCodium / Cursor / Antigravity)
    const delegated: vscode.DebugConfiguration = {
      name: config.name || `PylotOS Sim (${board})`,
      type: "debugpy",
      request: "launch",
      program: this.launcherScript,
      args: launcherArgs,
      console: "integratedTerminal",
      justMyCode: false,
      stopOnEntry: Boolean(config.stopOnEntry),
      env: sdkSrc ? { PYTHONPATH: sdkSrc } : undefined,
    };

    await vscode.debug.startDebugging(folder, delegated);
    return undefined;
  }

  dispose(): void {
    if (this.previewProc && !this.previewProc.killed) {
      this.previewProc.kill();
    }
  }
}
