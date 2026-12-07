import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import { addr2lineBinaryForChip, gdbBinaryForChip, parseBacktraceAddresses } from "./firmwareCore";

export async function decodeCoredumpInteractive(
  deviceManager: DeviceManager,
  firmwareRepoPath?: string,
): Promise<void> {
  const mode = await vscode.window.showQuickPick(
    [
      { label: "Download Flash ELF CoreDump from Active Device (:8266/api/diag/coredump)", id: "device" },
      { label: "Paste Guru Meditation Backtrace or PYLOT-CRASH|... QR Payload", id: "paste" },
    ],
    { placeHolder: "Select Crash / CoreDump Source" },
  );
  if (!mode) return;

  const dev = deviceManager.getActiveDevice();
  const chip = dev?.chip || "esp32s3";
  const boardId = dev?.boardId || vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
  let elfPath = firmwareRepoPath ? path.join(firmwareRepoPath, "build", boardId, "firmware.elf") : "";
  if (!elfPath || !fs.existsSync(elfPath)) {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: "Select Matching firmware.elf (Optional for addr2line / GDB)",
      filters: { ELF: ["elf"] },
    });
    elfPath = picked?.[0]?.fsPath ?? "";
  }

  if (mode.id === "device") {
    const client = await deviceManager.getClient();
    const summary = await client.coredumpSummary();
    const out = vscode.window.createOutputChannel("PylotOS CoreDump");
    out.show(true);
    out.appendLine("=== Flash ELF CoreDump Summary ===");
    out.appendLine(JSON.stringify(summary, null, 2));

    if (summary.present) {
      const elfBytes = await client.downloadCoredumpElf();
      const dumpFile = path.join(os.tmpdir(), `pylotos-coredump-${boardId}-${Date.now()}.elf`);
      fs.writeFileSync(dumpFile, elfBytes);
      out.appendLine(`\nSaved ${elfBytes.length} bytes raw CoreDump ELF -> ${dumpFile}`);

      if (elfPath) {
        const gdbBin = gdbBinaryForChip(chip);
        const action = await vscode.window.showInformationMessage(
          `Downloaded ${elfBytes.length} B Flash ELF CoreDump. Launch post-mortem GDB / esp-coredump?`,
          "Open esp-coredump GDB Terminal",
          "Erase Device CoreDump",
        );
        if (action === "Open esp-coredump GDB Terminal") {
          const term = vscode.window.createTerminal({ name: `PylotOS CoreDump GDB (${boardId})`, cwd: firmwareRepoPath });
          term.show();
          term.sendText(`esp-coredump info_corefile --gdb ${gdbBin} --core "${dumpFile}" --core-format elf "${elfPath}"`);
        } else if (action === "Erase Device CoreDump") {
          await client.eraseCoredump();
          vscode.window.showInformationMessage("Device Flash CoreDump erased.");
        }
      }
    } else {
      vscode.window.showInformationMessage("No crash CoreDump present in device Flash (0x13000).");
    }
    return;
  }

  const pasted = await vscode.window.showInputBox({
    prompt: "Paste ESP-IDF Backtrace (`Backtrace: 0x42...:0x3f...`) or `PYLOT-CRASH|...` string",
  });
  if (!pasted) return;
  const addrs = parseBacktraceAddresses(pasted);
  if (addrs.length === 0) {
    vscode.window.showWarningMessage("No hex PC addresses found in pasted text.");
    return;
  }

  const out = vscode.window.createOutputChannel("PylotOS CoreDump");
  out.show(true);
  out.appendLine(`=== Decoded Backtrace (${addrs.length} frames) ===`);
  if (!elfPath) {
    for (const a of addrs) out.appendLine(`  ${a}  (select firmware.elf to resolve C symbols)`);
    return;
  }

  const tool = addr2lineBinaryForChip(chip);
  try {
    const stdout = execFileSync(tool, ["-pfiaC", "-e", elfPath, ...addrs], { encoding: "utf8" });
    out.appendLine(stdout);
  } catch (err) {
    out.appendLine(`Failed to execute ${tool}: ${(err as Error).message}`);
    out.appendLine("Make sure ESP-IDF v5.5.6 toolchain is on PATH.");
  }
}
