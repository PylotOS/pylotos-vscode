import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { gdbBinaryForChip } from "./firmwareCore";

function openOcdBoardCfgForChip(chip: string): string {
  const c = chip.toLowerCase();
  if (c === "esp32s3") return "board/esp32s3-builtin.cfg";
  if (c === "esp32c3") return "board/esp32c3-builtin.cfg";
  if (c === "esp32c6") return "board/esp32c6-builtin.cfg";
  return "board/esp32-wrover-kit-3.3v.cfg";
}

/**
 * Start a local or remote (SSH-tunneled TCP :3333) OpenOCD USB-JTAG C Firmware GDB debug session.
 * Uses vendor-neutral GDB / Eclipse `cdt-gdb-adapter` (Open VSX compatible) or integrated GDB CLI.
 */
export async function startJtagDebugSession(firmwareRepoPath?: string): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("pylotos");
  const boardId = cfg.get<string>("targetBoard", "m5stack_cardputer_adv");
  const defaultHost = cfg.get<string>("remoteJtagHost", "localhost");
  const defaultPort = cfg.get<number>("remoteJtagPort", 3333);

  const mode = await vscode.window.showQuickPick(
    [
      { label: "Local Builtin USB-JTAG (Start OpenOCD + Attach GDB)", id: "local" },
      { label: `Remote Lab JTAG Server (${defaultHost}:${defaultPort} via TCP / SSH Tunnel)`, id: "remote" },
    ],
    { placeHolder: "Select C Firmware JTAG Debugging Mode" },
  );
  if (!mode) return;

  const chip = boardId.includes("c6")
    ? "esp32c6"
    : boardId.includes("c3")
      ? "esp32c3"
      : boardId.includes("s3") || boardId.includes("cardputer") || boardId.includes("dial") || boardId.includes("t_deck")
        ? "esp32s3"
        : "esp32";

  const elfCandidate = firmwareRepoPath ? path.join(firmwareRepoPath, "build", boardId, "firmware.elf") : "";
  let elfPath = elfCandidate && fs.existsSync(elfCandidate) ? elfCandidate : "";
  if (!elfPath) {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: "Select firmware.elf for JTAG GDB",
      filters: { ELF: ["elf"] },
    });
    if (!picked || picked.length === 0) return;
    elfPath = picked[0].fsPath;
  }

  let host = defaultHost;
  let port = defaultPort;
  if (mode.id === "local") {
    host = "127.0.0.1";
    const ocdCfg = openOcdBoardCfgForChip(chip);
    const ocdTerm = vscode.window.createTerminal({ name: `OpenOCD (${chip})`, cwd: firmwareRepoPath });
    ocdTerm.show(true);
    ocdTerm.sendText(`openocd -f ${ocdCfg} -c "gdb_port ${port}"`);
  } else {
    const hostInput = await vscode.window.showInputBox({
      prompt: "Remote OpenOCD GDB server host:port (e.g. lab-pi.local:3333 or 127.0.0.1:3333 over SSH -L)",
      value: `${defaultHost}:${defaultPort}`,
    });
    if (!hostInput) return;
    const parts = hostInput.split(":");
    host = parts[0].trim();
    port = parseInt(parts[1] ?? String(defaultPort), 10) || defaultPort;
  }

  const gdbBin = gdbBinaryForChip(chip);
  const hasCdtGdb = Boolean(vscode.extensions.getExtension("eclipse-cdt.cdt-gdb-adapter"));

  if (hasCdtGdb) {
    await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], {
      name: `PylotOS JTAG C ICD (${boardId} @ ${host}:${port})`,
      type: "gdbtarget",
      request: "attach",
      program: elfPath,
      gdb: gdbBin,
      target: {
        type: "remote",
        parameters: [`${host}:${port}`],
      },
      initCommands: ["monitor reset halt", "flushregs", "thb app_main"],
    });
  } else {
    const gdbTerm = vscode.window.createTerminal({ name: `PylotOS GDB (${boardId})`, cwd: firmwareRepoPath });
    gdbTerm.show();
    gdbTerm.sendText(
      `${gdbBin} "${elfPath}" -ex "target extended-remote ${host}:${port}" -ex "monitor reset halt" -ex "flushregs"`,
    );
    vscode.window.showInformationMessage(
      "Launched interactive ESP-IDF GDB terminal. Install 'eclipse-cdt.cdt-gdb-adapter' from Open VSX for visual C breakpoint stepping.",
    );
  }
}
