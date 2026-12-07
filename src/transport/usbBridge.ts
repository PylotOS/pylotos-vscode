import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { UsbSerialPortInfo } from "../types";
import { buildPythonTerminalLine, getWorkspacePython } from "../utils/vscodePython";
import { patchFullBinaryWithNvs } from "./nvsProvisioner";

export class UsbSerialBridge {
  constructor(private readonly extensionPath: string) {}

  private get helperScript(): string {
    return path.join(this.extensionPath, "python_helpers", "usb_serial_bridge.py");
  }

  async listPorts(): Promise<UsbSerialPortInfo[]> {
    return new Promise((resolve) => {
      const py = getWorkspacePython();
      const proc = spawn(py.command, [...py.prefixArgs, this.helperScript, "list"], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      proc.stdout.on("data", (d: Buffer) => {
        out += d.toString("utf8");
      });
      proc.on("error", () => resolve([]));
      proc.on("close", () => {
        try {
          const parsed = JSON.parse(out) as { ports?: UsbSerialPortInfo[] };
          resolve(parsed.ports ?? []);
        } catch {
          resolve([]);
        }
      });
    });
  }

  async execTtyCommand(port: string, command: string, baud = 115200): Promise<string> {
    return new Promise((resolve, reject) => {
      const py = getWorkspacePython();
      const proc = spawn(
        py.command,
        [...py.prefixArgs, this.helperScript, "exec", "--port", port, "--baud", String(baud), "--command", command],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let out = "";
      let err = "";
      proc.stdout.on("data", (d: Buffer) => {
        out += d.toString("utf8");
      });
      proc.stderr.on("data", (d: Buffer) => {
        err += d.toString("utf8");
      });
      proc.on("close", (code) => {
        if (code !== 0) {
          reject(new Error(err.trim() || `USB TTY exec exited with code ${code}`));
          return;
        }
        try {
          const parsed = JSON.parse(out) as { output?: string };
          resolve(parsed.output ?? "");
        } catch {
          resolve(out);
        }
      });
    });
  }

  openInteractiveTerminal(port: string, baud = 115200): vscode.Terminal {
    const writeEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<number>();
    let child: ChildProcessWithoutNullStreams | undefined;

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        writeEmitter.fire(`\x1b[36m[PylotOS USB TTY]\x1b[0m Connecting to ${port} @ ${baud} baud...\r\n`);
        writeEmitter.fire(`\x1b[90mType 'help' for pylot> CLI, 'repl' for MicroPython >>>, or 'icd hw' for live hardware JSON.\x1b[0m\r\n\r\n`);
        const py = getWorkspacePython();
        child = spawn(
          py.command,
          [...py.prefixArgs, this.helperScript, "terminal", "--port", port, "--baud", String(baud)],
          { stdio: ["pipe", "pipe", "pipe"] },
        );
        child.stdout.on("data", (buf: Buffer) => {
          writeEmitter.fire(buf.toString("utf8").replace(/\r?\n/g, "\r\n"));
        });
        child.stderr.on("data", (buf: Buffer) => {
          writeEmitter.fire(`\x1b[31m${buf.toString("utf8").replace(/\r?\n/g, "\r\n")}\x1b[0m`);
        });
        child.on("close", (code) => {
          writeEmitter.fire(`\r\n\x1b[33m[PylotOS USB TTY closed (exit ${code ?? 0})]\x1b[0m\r\n`);
          closeEmitter.fire(code ?? 0);
        });
      },
      close: () => {
        if (child && !child.killed) {
          child.kill();
        }
      },
      handleInput: (data: string) => {
        if (child && !child.killed) {
          child.stdin.write(data);
        }
      },
    };

    const term = vscode.window.createTerminal({
      name: `PylotOS USB (${path.basename(port)})`,
      pty,
    });
    term.show();
    return term;
  }

  async flashFullBinary(opts: {
    port: string;
    chip: string;
    flashOffset: "0x0" | "0x1000";
    binPath: string;
    nvsConfig?: Record<string, unknown>;
  }): Promise<void> {
    let targetBin = opts.binPath;
    if (opts.nvsConfig && Object.keys(opts.nvsConfig).length > 0) {
      const orig = fs.readFileSync(opts.binPath);
      const patched = patchFullBinaryWithNvs(orig, opts.nvsConfig, parseInt(opts.flashOffset, 16));
      const tmpPath = path.join(os.tmpdir(), `pylotos-provisioned-${Date.now()}.bin`);
      fs.writeFileSync(tmpPath, patched);
      targetBin = tmpPath;
    }

    const term = vscode.window.createTerminal({ name: `PylotOS Flash (${opts.chip})` });
    term.show();
    term.sendText(
      buildPythonTerminalLine([
        this.helperScript,
        "flash",
        "--port",
        opts.port,
        "--chip",
        opts.chip,
        "--offset",
        opts.flashOffset,
        "--bin",
        targetBin,
      ]),
    );
  }
}
