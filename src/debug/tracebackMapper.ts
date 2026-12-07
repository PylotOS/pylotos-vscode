import * as path from "node:path";
import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import type { PylotDevice } from "../types";

export interface MappedTracebackFrame {
  devicePath: string;
  line: number;
  funcName: string;
}

/**
 * Extract MicroPython traceback frames (`File "/apps/foo.py", line 42, in run`) from device logs.
 */
export function parseMicroPythonTraceback(logText: string): MappedTracebackFrame[] {
  const frames: MappedTracebackFrame[] = [];
  const re = /File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+([^\r\n]+))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(logText)) !== null) {
    frames.push({
      devicePath: m[1],
      line: parseInt(m[2], 10),
      funcName: (m[3] ?? "<module>").trim(),
    });
  }
  return frames;
}

export class TracebackLogStreamer implements vscode.Disposable {
  private readonly output = vscode.window.createOutputChannel("PylotOS Device Logs");
  private readonly errorDecoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: "rgba(239, 68, 68, 0.22)",
    isWholeLine: true,
    after: {
      color: "#FCA5A5",
      margin: "0 0 0 16px",
    },
  });
  private pollTimer?: NodeJS.Timeout;
  private lastSeq = 0;

  constructor(private readonly deviceManager: DeviceManager) {}

  start(device?: PylotDevice): void {
    const target = device ?? this.deviceManager.getActiveDevice();
    if (!target) {
      vscode.window.showErrorMessage("No active PylotOS device to stream logs from.");
      return;
    }
    this.stop();
    this.lastSeq = 0;
    this.output.show(true);
    this.output.appendLine(`[PylotOS] Streaming /api/apps/logs from ${target.host}:${target.port}...`);
    this.pollTimer = setInterval(() => void this.pollOnce(target), 800);
    void this.pollOnce(target);
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private async pollOnce(device: PylotDevice): Promise<void> {
    try {
      const client = await this.deviceManager.getClient(device);
      const data = await client.readLogs(this.lastSeq);
      for (const item of data.lines ?? []) {
        if (item.seq <= this.lastSeq) continue;
        this.lastSeq = item.seq;
        const txt = item.text ?? "";
        this.output.appendLine(txt);

        if (txt.includes("[ROLLBACK]")) {
          vscode.window.showWarningMessage(`PylotOS Crash Guard: ${txt}`);
        }
        const frames = parseMicroPythonTraceback(txt);
        if (frames.length > 0) {
          await this.highlightLocalFrame(frames[frames.length - 1], txt);
        }
      }
      if (typeof data.next_seq === "number" && data.next_seq > this.lastSeq) {
        this.lastSeq = data.next_seq;
      }
    } catch {
      // ignore transient network errors
    }
  }

  private async highlightLocalFrame(frame: MappedTracebackFrame, fullText: string): Promise<void> {
    const base = path.basename(frame.devicePath);
    const matches = await vscode.workspace.findFiles(`**/${base}`, "**/node_modules/**", 5);
    if (matches.length === 0) return;

    const uri = matches[0];
    this.output.appendLine(`  ↳ Local source: ${uri.fsPath}:${frame.line} (${frame.funcName})`);
    const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath === uri.fsPath);
    if (editor && frame.line > 0 && frame.line <= editor.document.lineCount) {
      const lineIdx = frame.line - 1;
      const errLine = fullText.split("\n").pop()?.trim() ?? "Device runtime exception";
      editor.setDecorations(this.errorDecoration, [
        {
          range: new vscode.Range(lineIdx, 0, lineIdx, editor.document.lineAt(lineIdx).text.length),
          renderOptions: { after: { contentText: `⚡ ${errLine}` } },
        },
      ]);
    }
  }

  dispose(): void {
    this.stop();
    this.errorDecoration.dispose();
    this.output.dispose();
  }
}
