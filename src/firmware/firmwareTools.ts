import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import type { EspChip } from "../types";
import {
  buildMcpBridgeConfig,
  checkCModuleStubParity,
  generateBoardFiles,
} from "./firmwareCore";
import { buildPythonTerminalLine, getWorkspacePython } from "../utils/vscodePython";

export async function runBoardPortingWizard(firmwareRepoPath?: string): Promise<void> {
  if (!firmwareRepoPath) {
    vscode.window.showErrorMessage("Open the PylotOS/pylotos firmware repository first.");
    return;
  }

  const boardId = await vscode.window.showInputBox({
    prompt: "New Board ID (snake_case, e.g. lilygo_t_display_s3)",
    validateInput: (v) => (/^[a-z0-9_]+$/.test(v) ? null : "Use lowercase letters, digits, and underscores"),
  });
  if (!boardId) return;

  const boardName = await vscode.window.showInputBox({
    prompt: "Human-readable Board Name",
    value: boardId.replace(/_/g, " "),
  });
  if (!boardName) return;

  const vendor = (await vscode.window.showInputBox({ prompt: "Board Vendor / Brand", value: "Custom" })) || "Custom";
  const chip = (await vscode.window.showQuickPick(["esp32s3", "esp32", "esp32c3", "esp32c6", "esp32p4"], {
    placeHolder: "Select Espressif SoC Architecture",
  })) as EspChip | undefined;
  if (!chip) return;

  const flashChoice = await vscode.window.showQuickPick(["4", "8", "16"], { placeHolder: "SPI Flash Size (MiB)" });
  if (!flashChoice) return;
  const flashMb = parseInt(flashChoice, 10) as 4 | 8 | 16;

  const psramChoice = await vscode.window.showQuickPick(["0", "2", "4", "8"], { placeHolder: "PSRAM Size (MiB)" });
  if (!psramChoice) return;
  const psramMb = parseInt(psramChoice, 10);

  const targetDir = path.join(firmwareRepoPath, "boards", boardId);
  if (fs.existsSync(targetDir)) {
    vscode.window.showErrorMessage(`Board directory already exists: ${targetDir}`);
    return;
  }

  const files = generateBoardFiles({ boardId, boardName, vendor, chip, flashMb, psramMb });
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [fname, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(targetDir, fname), content, "utf8");
  }

  // Bind clangd compile_commands.json path if build dir exists
  const clangdCfg = vscode.workspace.getConfiguration("clangd");
  const curArgs = clangdCfg.get<string[]>("arguments", []);
  const ccArg = `--compile-commands-dir=${path.join(firmwareRepoPath, "build", boardId)}`;
  if (!curArgs.some((a) => a.startsWith("--compile-commands-dir="))) {
    try {
      await clangdCfg.update("arguments", [...curArgs, ccArg], vscode.ConfigurationTarget.Workspace);
    } catch {
      // ignore if clangd extension is not installed
    }
  }

  const doc = await vscode.workspace.openTextDocument(path.join(targetDir, "board.json"));
  await vscode.window.showTextDocument(doc);
  vscode.window.showInformationMessage(`Scaffolded 6 board profile files under boards/${boardId}/`);
}

export async function runQemuSmokeTest(firmwareRepoPath?: string): Promise<void> {
  if (!firmwareRepoPath) {
    vscode.window.showErrorMessage("Open the PylotOS/pylotos firmware repository first.");
    return;
  }
  const boardId = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
  const term = vscode.window.createTerminal({ name: `PylotOS QEMU Smoke (${boardId})`, cwd: firmwareRepoPath });
  term.show();
  term.sendText(buildPythonTerminalLine(["tools/qemu_smoke.py", "--board", boardId]));
}

export async function runStubParityCheck(firmwareRepoPath?: string, sdkRepoPath?: string): Promise<void> {
  if (!firmwareRepoPath || !sdkRepoPath) {
    vscode.window.showErrorMessage(
      "Both PylotOS/pylotos and PylotOS/pylotos-sdk paths are required (auto-detected when open as sibling folders or set via pylotos.firmwareRepoPath / pylotos.sdkRepoPath).",
    );
    return;
  }
  const results = checkCModuleStubParity(firmwareRepoPath, path.join(sdkRepoPath, "src"));
  const out = vscode.window.createOutputChannel("PylotOS Stub Parity");
  out.show(true);
  let totalMissing = 0;

  for (const r of results) {
    totalMissing += r.missingInPyi.length;
    out.appendLine(`[${r.module}] ${r.missingInPyi.length === 0 ? "OK" : `MISSING ${r.missingInPyi.length} symbol(s)`}`);
    if (r.missingInPyi.length > 0) {
      out.appendLine(`  Missing in ${r.pyiPath}: ${r.missingInPyi.join(", ")}`);
    }
  }

  if (totalMissing === 0) {
    vscode.window.showInformationMessage("C-HAL <-> pylotos-sdk .pyi stub parity is 100% synced!");
  } else {
    const fix = await vscode.window.showWarningMessage(
      `${totalMissing} C export(s) missing from pylotos-sdk .pyi stubs. Append placeholder stubs?`,
      "Append Missing Stubs",
    );
    if (fix === "Append Missing Stubs") {
      for (const r of results) {
        if (r.missingInPyi.length === 0) continue;
        const additions = r.missingInPyi.map((s) => `def ${s}(*args: Any, **kwargs: Any) -> Any: ...`).join("\n");
        fs.appendFileSync(r.pyiPath, `\n# Auto-synced missing C-HAL exports\n${additions}\n`, "utf8");
      }
      vscode.window.showInformationMessage("Appended missing C-HAL stub definitions.");
    }
  }
}

export async function configureMcpBridgeFile(
  firmwareRepoPath: string | undefined,
  deviceManager: DeviceManager,
): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!folder) {
    vscode.window.showErrorMessage("Open a workspace folder first to write .mcp.json.");
    return;
  }
  const repoPath = firmwareRepoPath || folder;
  const hosts = deviceManager.getDevices().map((d) => `${d.host}:${d.port}`);
  const mcpPath = path.join(folder, ".mcp.json");
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(mcpPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  const py = getWorkspacePython();
  const generated = buildMcpBridgeConfig(repoPath, hosts, py.command, py.prefixArgs);
  const merged = {
    ...existing,
    mcpServers: {
      ...((existing.mcpServers as Record<string, unknown>) ?? {}),
      ...(generated.mcpServers as Record<string, unknown>),
    },
  };
  fs.writeFileSync(mcpPath, JSON.stringify(merged, null, 2) + "\n", "utf8");
  const doc = await vscode.workspace.openTextDocument(mcpPath);
  await vscode.window.showTextDocument(doc);
  vscode.window.showInformationMessage("Configured PylotOS LAN AI MCP Bridge in .mcp.json");
}
