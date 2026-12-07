import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { buildPythonTerminalLine, getWorkspacePython } from "../utils/vscodePython";

export interface ToolchainStatus {
  platform: string;
  idf_path: string;
  idf_ready: boolean;
  make_cmd: string;
  gcc_cmd: string;
  git_cmd: string;
  docker_ready: boolean;
  winget_ready: boolean;
  brew_ready: boolean;
  native_ready: boolean;
  missing: string[];
}

export function formatActivatedBuildCommand(
  idfPath: string,
  buildArgs: string[],
  platform: NodeJS.Platform = process.platform,
): string {
  const pyBuild = buildPythonTerminalLine(buildArgs);
  if (!idfPath) return pyBuild;
  if (platform === "win32") {
    const exportPs1 = path.join(idfPath, "export.ps1");
    return `& "${exportPs1}"; ${pyBuild}`;
  }
  const exportSh = path.join(idfPath, "export.sh");
  return `. "${exportSh}" && ${pyBuild}`;
}

export class ToolchainManager {
  constructor(private readonly extensionPath: string) {}

  private get helperScript(): string {
    return path.join(this.extensionPath, "python_helpers", "setup_toolchain.py");
  }

  private get configuredIdfPath(): string {
    return vscode.workspace.getConfiguration("pylotos").get<string>("espIdfPath", "").trim();
  }

  detect(): ToolchainStatus {
    const py = getWorkspacePython();
    const args = [...py.prefixArgs, this.helperScript, "--detect"];
    if (this.configuredIdfPath) {
      args.push("--configured-idf", this.configuredIdfPath);
    }
    try {
      const out = execFileSync(py.command, args, { encoding: "utf8", timeout: 5000 });
      return JSON.parse(out) as ToolchainStatus;
    } catch {
      const fallbackIdf = this.findLocalIdfFallback();
      return {
        platform: process.platform,
        idf_path: fallbackIdf,
        idf_ready: Boolean(fallbackIdf),
        make_cmd: "",
        gcc_cmd: "",
        git_cmd: "",
        docker_ready: false,
        winget_ready: process.platform === "win32",
        brew_ready: process.platform === "darwin",
        native_ready: false,
        missing: fallbackIdf ? ["make", "gcc"] : ["esp-idf-v5.5.6", "make", "gcc"],
      };
    }
  }

  private findLocalIdfFallback(): string {
    const candidates = [
      this.configuredIdfPath,
      process.env.IDF_PATH ?? "",
      path.join(os.homedir(), ".pylotos", "esp-idf"),
      path.join(os.homedir(), "esp", "esp-idf"),
      "C:\\Espressif\\frameworks\\esp-idf-v5.5.6",
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(path.join(c, "tools", "idf.py"))) return c;
    }
    return "";
  }

  async runSetupWizard(firmwareRepoPath?: string): Promise<void> {
    const st = this.detect();
    const defaultIdf = path.join(os.homedir(), ".pylotos", "esp-idf");
    const statusSummary = st.native_ready
      ? `Native ESP-IDF ready (${st.idf_path})`
      : `Missing for local build: ${st.missing.join(", ")}`;

    const pick = await vscode.window.showQuickPick(
      [
        {
          label: "$(tools) Auto-Install Native Toolchain (ESP-IDF v5.5.6 + make/gcc + Submodules)",
          description: `Installs into ${defaultIdf} (${process.platform === "win32" ? "winget WinLibs + ESP-IDF" : "apt/brew + ESP-IDF"})`,
          id: "native",
        },
        {
          label: "$(package) Auto-Install Docker Desktop + espressif/idf:v5.5.6 Image",
          description: st.docker_ready
            ? "Docker detected — pulls espressif/idf:v5.5.6 container"
            : "Installs Docker Desktop (winget/brew) for zero-conflict local container builds",
          id: "docker",
        },
        {
          label: "$(folder-opened) Select Existing Local ESP-IDF v5.5.6 Directory",
          description: st.idf_path ? `Currently detected: ${st.idf_path}` : "Point pylotos.espIdfPath to an existing install",
          id: "select-idf",
        },
      ],
      { placeHolder: `PylotOS Local Firmware Toolchain Setup — ${statusSummary}` },
    );
    if (!pick) return;

    if (pick.id === "select-idf") {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: "Select ESP-IDF v5.5.6 Root Folder",
      });
      if (!picked || picked.length === 0) return;
      const dir = picked[0].fsPath;
      await vscode.workspace.getConfiguration("pylotos").update("espIdfPath", dir, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`Saved pylotos.espIdfPath = ${dir}`);
      return;
    }

    const term = vscode.window.createTerminal({
      name: "PylotOS Toolchain Setup",
      cwd: firmwareRepoPath,
    });
    term.show();

    if (pick.id === "native") {
      const args = [this.helperScript, "--install-native", "--idf-dir", defaultIdf];
      if (firmwareRepoPath) args.push("--repo", firmwareRepoPath);
      await vscode.workspace.getConfiguration("pylotos").update("espIdfPath", defaultIdf, vscode.ConfigurationTarget.Global);
      term.sendText(buildPythonTerminalLine(args));
      vscode.window.showInformationMessage(
        `Installing ESP-IDF v5.5.6 + build tools into ${defaultIdf}. Watch the 'PylotOS Toolchain Setup' terminal for progress.`,
      );
      return;
    }

    if (pick.id === "docker") {
      term.sendText(buildPythonTerminalLine([this.helperScript, "--install-docker"]));
    }
  }

  /**
   * Ensure a local build environment exists before running `tools/build.py`.
   * If missing, offers immediate 1-click auto-installation instead of failing in the terminal.
   */
  async launchLocalBuild(firmwareRepoPath: string, buildArgs: string[], title: string): Promise<void> {
    const st = this.detect();

    if (st.native_ready) {
      const term = vscode.window.createTerminal({ name: title, cwd: firmwareRepoPath });
      term.show();
      term.sendText(formatActivatedBuildCommand(st.idf_path, buildArgs));
      return;
    }

    if (st.docker_ready) {
      const choice = await vscode.window.showInformationMessage(
        `Native ESP-IDF/make missing (${st.missing.join(", ")}), but Docker is ready! Build locally in Docker container (espressif/idf:v5.5.6) or install native toolchain?`,
        "Build Locally in Docker",
        "Auto-Install Native ESP-IDF + make",
      );
      if (choice === "Build Locally in Docker") {
        const term = vscode.window.createTerminal({ name: `${title} [Docker]`, cwd: firmwareRepoPath });
        term.show();
        const mountSrc = process.platform === "win32" ? '"${PWD}:/work"' : '"$PWD:/work"';
        term.sendText(
          `docker run --rm -v ${mountSrc} -w /work espressif/idf:v5.5.6 bash -lc "git config --global --add safe.directory '*' && python3 ${buildArgs.join(" ")}"`,
        );
        return;
      }
      if (choice === "Auto-Install Native ESP-IDF + make") {
        await this.runSetupWizard(firmwareRepoPath);
      }
      return;
    }

    const action = await vscode.window.showWarningMessage(
      `Local firmware build prerequisites are missing (${st.missing.join(", ")}). Would you like PylotOS IDE to install the local build environment automatically?`,
      "Auto-Install Native (ESP-IDF v5.5.6 + make/gcc)",
      "Auto-Install Docker (espressif/idf:v5.5.6)",
      "Run Anyway",
    );
    if (action === "Auto-Install Native (ESP-IDF v5.5.6 + make/gcc)") {
      const defaultIdf = path.join(os.homedir(), ".pylotos", "esp-idf");
      await vscode.workspace.getConfiguration("pylotos").update("espIdfPath", defaultIdf, vscode.ConfigurationTarget.Global);
      const term = vscode.window.createTerminal({ name: "PylotOS Toolchain Setup", cwd: firmwareRepoPath });
      term.show();
      term.sendText(
        buildPythonTerminalLine([
          this.helperScript,
          "--install-native",
          "--idf-dir",
          defaultIdf,
          "--repo",
          firmwareRepoPath,
        ]),
      );
    } else if (action === "Auto-Install Docker (espressif/idf:v5.5.6)") {
      const term = vscode.window.createTerminal({ name: "PylotOS Docker Setup", cwd: firmwareRepoPath });
      term.show();
      term.sendText(buildPythonTerminalLine([this.helperScript, "--install-docker"]));
    } else if (action === "Run Anyway") {
      const term = vscode.window.createTerminal({ name: title, cwd: firmwareRepoPath });
      term.show();
      term.sendText(formatActivatedBuildCommand(st.idf_path, buildArgs));
    }
  }
}
