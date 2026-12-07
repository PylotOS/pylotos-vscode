import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import type { PylotLanClient } from "../transport/lanClient";
import type { PylotDevice } from "../types";

interface DapMessage {
  seq?: number;
  type: "request" | "response" | "event";
  command?: string;
  request_seq?: number;
  success?: boolean;
  message?: string;
  arguments?: Record<string, unknown>;
  body?: unknown;
  event?: string;
}

const SCOPE_LOCALS = 1;
const SCOPE_GLOBALS = 2;
const SCOPE_UI_STATE = 3;
const SCOPE_HARDWARE = 4;

/**
 * Pure DAP session handler talking to a physical PylotOS device over `/api/icd/*`.
 * Decoupled from VS Code UI construction so it can be unit-tested end-to-end against a mock `:8266` server.
 */
export class PylotDeviceDebugSession {
  private seq = 1;
  private lastEventSeq = 0;
  private pollTimer?: NodeJS.Timeout;
  private disposed = false;
  private localProgramPath = "";
  private deviceFilePath = "";

  constructor(
    private readonly client: PylotLanClient,
    private readonly sendMessage: (msg: DapMessage) => void,
    private readonly onOpenAuxPanels?: (opts: { screenMirror: boolean; hwInspector: boolean }) => void,
  ) {}

  private sendResponse(req: DapMessage, body?: unknown, success = true, message?: string): void {
    this.sendMessage({
      seq: this.seq++,
      type: "response",
      request_seq: req.seq ?? 0,
      command: req.command ?? "",
      success,
      message,
      body,
    });
  }

  private sendEvent(event: string, body?: unknown): void {
    this.sendMessage({
      seq: this.seq++,
      type: "event",
      event,
      body,
    });
  }

  async handleMessage(msg: DapMessage): Promise<void> {
    if (msg.type !== "request") return;
    const cmd = msg.command ?? "";
    const args = msg.arguments ?? {};

    try {
      if (cmd === "initialize") {
        this.sendResponse(msg, {
          supportsConfigurationDoneRequest: true,
          supportsConditionalBreakpoints: true,
          supportsLogPoints: true,
          supportsEvaluateForHovers: true,
          supportsStepBack: false,
          supportsTerminateRequest: true,
        });
        this.sendEvent("initialized");
        return;
      }

      if (cmd === "setBreakpoints") {
        const source = (args.source as { path?: string } | undefined) ?? {};
        const file = source.path ? path.basename(source.path) : path.basename(this.localProgramPath || "main.py");
        const bps = Array.isArray(args.breakpoints)
          ? (args.breakpoints as Array<{ line: number; condition?: string; logMessage?: string }>)
          : [];
        const resp = await this.client.icdCommand<{
          breakpoints?: Array<{ line: number; verified: boolean }>;
        }>({
          cmd: "set_breakpoints",
          file,
          breakpoints: bps.map((b) => ({
            line: b.line,
            condition: b.condition ?? "",
            log_message: b.logMessage ?? "",
          })),
        });
        this.sendResponse(msg, {
          breakpoints: (resp.breakpoints ?? []).map((b) => ({
            verified: Boolean(b.verified),
            line: b.line,
          })),
        });
        return;
      }

      if (cmd === "configurationDone") {
        this.sendResponse(msg);
        return;
      }

      if (cmd === "launch") {
        this.localProgramPath = String(args.program ?? "");
        const stopOnEntry = Boolean(args.stopOnEntry);
        if (!this.localProgramPath || !fs.existsSync(this.localProgramPath)) {
          throw new Error(`Program file not found: ${this.localProgramPath}`);
        }
        const remoteName = path.basename(this.localProgramPath);
        this.deviceFilePath = `/apps/${remoteName}`;
        const content = fs.readFileSync(this.localProgramPath);
        await this.client.deployApp(remoteName, content, {
          run: true,
          rollbackGuard: true,
          debug: true,
          stopOnEntry,
        });
        this.sendResponse(msg);
        this.startPolling();
        if (this.onOpenAuxPanels) {
          this.onOpenAuxPanels({
            screenMirror: args.openScreenMirror !== false,
            hwInspector: Boolean(args.openHardwareInspector),
          });
        }
        return;
      }

      if (cmd === "attach") {
        this.sendResponse(msg);
        this.startPolling();
        return;
      }

      if (cmd === "threads") {
        this.sendResponse(msg, {
          threads: [{ id: 1, name: `ESP32 MicroPython Core 1 (${this.client.host})` }],
        });
        return;
      }

      if (cmd === "stackTrace") {
        const res = await this.client.icdCommand<{
          stack?: Array<{ id: number; name: string; file: string; line: number; column: number }>;
        }>({ cmd: "stack" });
        const frames = (res.stack ?? []).map((f) => ({
          id: f.id,
          name: f.name,
          line: f.line,
          column: f.column || 1,
          source: {
            name: path.basename(f.file || this.localProgramPath || "app.py"),
            path: this.localProgramPath || f.file,
          },
        }));
        this.sendResponse(msg, { stackFrames: frames, totalFrames: frames.length });
        return;
      }

      if (cmd === "scopes") {
        this.sendResponse(msg, {
          scopes: [
            { name: "Locals", variablesReference: SCOPE_LOCALS, expensive: false },
            { name: "UI State (pylotos.ui)", variablesReference: SCOPE_UI_STATE, expensive: false },
            { name: "Globals", variablesReference: SCOPE_GLOBALS, expensive: false },
            { name: "Live Hardware (GPIO / Power / Heap)", variablesReference: SCOPE_HARDWARE, expensive: true },
          ],
        });
        return;
      }

      if (cmd === "variables") {
        const ref = Number(args.variablesReference ?? SCOPE_LOCALS);
        const scopeName =
          ref === SCOPE_UI_STATE
            ? "ui_state"
            : ref === SCOPE_GLOBALS
              ? "globals"
              : ref === SCOPE_HARDWARE
                ? "hardware"
                : "locals";
        const res = await this.client.icdCommand<{ variables?: Record<string, unknown> }>({
          cmd: "variables",
          scope: scopeName,
        });
        const vars = Object.entries(res.variables ?? {}).map(([name, val]) => ({
          name,
          value: typeof val === "string" ? val : JSON.stringify(val),
          type: typeof val,
          variablesReference: 0,
        }));
        this.sendResponse(msg, { variables: vars });
        return;
      }

      if (cmd === "continue") {
        await this.client.icdCommand({ cmd: "continue" });
        this.sendResponse(msg, { allThreadsContinued: true });
        return;
      }

      if (cmd === "next") {
        await this.client.icdCommand({ cmd: "next" });
        this.sendResponse(msg);
        return;
      }

      if (cmd === "stepIn") {
        await this.client.icdCommand({ cmd: "step_in" });
        this.sendResponse(msg);
        return;
      }

      if (cmd === "stepOut") {
        await this.client.icdCommand({ cmd: "step_out" });
        this.sendResponse(msg);
        return;
      }

      if (cmd === "pause") {
        await this.client.icdCommand({ cmd: "pause" });
        this.sendResponse(msg);
        return;
      }

      if (cmd === "evaluate") {
        const expression = String(args.expression ?? "");
        const res = await this.client.icdCommand<{ result?: string; type?: string }>({
          cmd: "evaluate",
          expression,
        });
        this.sendResponse(msg, {
          result: String(res.result ?? ""),
          type: String(res.type ?? "str"),
          variablesReference: 0,
        });
        return;
      }

      if (cmd === "disconnect" || cmd === "terminate") {
        this.stopPolling();
        if (args.terminateDebuggee !== false) {
          try {
            await this.client.stopApp();
          } catch {
            // ignore disconnect errors
          }
        }
        this.sendResponse(msg);
        return;
      }

      this.sendResponse(msg);
    } catch (err) {
      this.sendResponse(msg, undefined, false, (err as Error).message);
    }
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => void this.pollOnce(), 250);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  async pollOnce(): Promise<void> {
    if (this.disposed) return;
    try {
      const state = await this.client.icdState(this.lastEventSeq);
      for (const ev of state.events ?? []) {
        if (ev.seq <= this.lastEventSeq) continue;
        this.lastEventSeq = ev.seq;
        if (ev.type === "stopped") {
          this.sendEvent("stopped", {
            reason: ev.reason || "breakpoint",
            threadId: 1,
            allThreadsStopped: true,
          });
        } else if (ev.type === "logpoint") {
          this.sendEvent("output", {
            category: "console",
            output: `[Logpoint ${path.basename(ev.file || this.deviceFilePath)}:${ev.line}] ${ev.text}\n`,
          });
        } else if (ev.type === "output") {
          this.sendEvent("output", {
            category: ev.category || "stdout",
            output: `${ev.text ?? ""}\n`,
          });
        } else if (ev.type === "terminated") {
          this.stopPolling();
          this.sendEvent("terminated");
        }
      }
    } catch {
      // transient network hiccup during poll; retry on next tick
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopPolling();
  }
}

export class PylotDeviceDebugAdapterFactory implements vscode.DebugAdapterDescriptorFactory {
  constructor(
    private readonly deviceManager: DeviceManager,
    private readonly onOpenAuxPanels: (device: PylotDevice, opts: { screenMirror: boolean; hwInspector: boolean }) => void,
  ) {}

  async createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor> {
    const cfg = session.configuration;
    let targetDevice = this.deviceManager.getActiveDevice();
    if (typeof cfg.host === "string" && cfg.host.trim()) {
      const port = Number(cfg.port || 8266);
      targetDevice =
        this.deviceManager.getDevices().find((d) => d.host === cfg.host.trim() && d.port === port) ?? {
          id: `${cfg.host.trim()}:${port}`,
          host: cfg.host.trim(),
          port,
          scheme: "http",
          name: cfg.host.trim(),
          hostname: cfg.host.trim(),
          boardId: "",
          boardName: "",
          chip: "",
          version: "",
          otaSchema: "",
          authMode: "",
          source: "manual",
          online: true,
        };
    }
    if (!targetDevice) {
      throw new Error("No PylotOS device found. Discover or add a LAN device before starting Remote ICD.");
    }
    const client = await this.deviceManager.getClient(targetDevice);
    const devRef = targetDevice;
    const emitter = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
    const dapSession = new PylotDeviceDebugSession(
      client,
      (m) => emitter.fire(m as unknown as vscode.DebugProtocolMessage),
      (opts) => this.onOpenAuxPanels(devRef, opts),
    );

    const impl: vscode.DebugAdapter = {
      onDidSendMessage: emitter.event,
      handleMessage: (m) => {
        void dapSession.handleMessage(m as unknown as DapMessage);
      },
      dispose: () => {
        dapSession.dispose();
        emitter.dispose();
      },
    };
    return new vscode.DebugAdapterInlineImplementation(impl);
  }
}
