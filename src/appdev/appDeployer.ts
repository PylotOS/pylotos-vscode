import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import type { PylotDevice } from "../types";

/**
 * Resolve PylotOS 3-layer config template placeholders (`{{hostname}}`, `{{ip}}`, `{{board_id}}`, `{{index1}}`).
 */
export function resolveConfigTemplates(
  baseConfig: Record<string, unknown>,
  vars: { hostname: string; ip: string; boardId: string; index1: number },
): Record<string, unknown> {
  const subst = (val: unknown): unknown => {
    if (typeof val === "string") {
      return val
        .replace(/\{\{hostname\}\}/g, vars.hostname)
        .replace(/\{\{ip\}\}/g, vars.ip)
        .replace(/\{\{board_id\}\}/g, vars.boardId)
        .replace(/\{\{index1\}\}/g, String(vars.index1));
    }
    if (Array.isArray(val)) return val.map(subst);
    if (val && typeof val === "object") {
      const rec = val as Record<string, unknown>;
      if ("$int" in rec && Object.keys(rec).length === 1) {
        return parseInt(String(subst(rec.$int)), 10);
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) out[k] = subst(v);
      return out;
    }
    return val;
  };
  return subst(baseConfig) as Record<string, unknown>;
}

/**
 * Package a local MicroPython file or directory into a `pylot-app-v1` `.pylot-app` JSON bundle.
 */
export function buildPylotAppBundle(opts: {
  id: string;
  name: string;
  version: string;
  sourcePath: string;
  caps?: string[];
  requiresModules?: string[];
}): { bundleJson: string; sha256: string; fileCount: number } {
  const stat = fs.statSync(opts.sourcePath);
  const files: Array<{ path: string; sha256: string; content_b64: string }> = [];
  let entry = `${opts.id}.py`;

  if (stat.isFile()) {
    const raw = fs.readFileSync(opts.sourcePath);
    files.push({
      path: `${opts.id}.py`,
      sha256: crypto.createHash("sha256").update(raw).digest("hex"),
      content_b64: raw.toString("base64"),
    });
  } else {
    entry = `${opts.id}/main.py`;
    const walk = (dir: string, rel: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.name === "__pycache__" || ent.name.startsWith(".")) continue;
        const abs = path.join(dir, ent.name);
        const relPath = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          walk(abs, relPath);
        } else {
          const raw = fs.readFileSync(abs);
          files.push({
            path: `${opts.id}/${relPath}`,
            sha256: crypto.createHash("sha256").update(raw).digest("hex"),
            content_b64: raw.toString("base64"),
          });
        }
      }
    };
    walk(opts.sourcePath, "");
  }

  const bundle = {
    format: "pylot-app-v1",
    id: opts.id,
    name: opts.name,
    version: opts.version,
    entry,
    caps: opts.caps ?? ["display"],
    requires_modules: opts.requiresModules ?? [],
    files,
  };
  const bundleJson = JSON.stringify(bundle, null, 2) + "\n";
  const sha256 = crypto.createHash("sha256").update(bundleJson, "utf8").digest("hex");
  return { bundleJson, sha256, fileCount: files.length };
}

export class AppDeployer {
  private watchEnabled = false;
  private watchDisposable?: vscode.Disposable;

  constructor(private readonly deviceManager: DeviceManager) {}

  isWatching(): boolean {
    return this.watchEnabled;
  }

  toggleWatchMode(): boolean {
    this.watchEnabled = !this.watchEnabled;
    if (this.watchEnabled) {
      this.watchDisposable = vscode.workspace.onDidSaveTextDocument(async (doc) => {
        if (doc.languageId !== "python") return;
        const dev = this.deviceManager.getActiveDevice();
        if (!dev) return;
        try {
          await this.deployFile(doc.uri.fsPath, { run: true, device: dev });
        } catch (err) {
          vscode.window.showErrorMessage(`PylotOS Watch Deploy failed: ${(err as Error).message}`);
        }
      });
      vscode.window.showInformationMessage("PylotOS Auto-Deploy on Save (Watch Mode) enabled.");
    } else {
      this.watchDisposable?.dispose();
      this.watchDisposable = undefined;
      vscode.window.showInformationMessage("PylotOS Auto-Deploy on Save disabled.");
    }
    return this.watchEnabled;
  }

  async deployFile(
    fsPath: string,
    opts?: { run?: boolean; debug?: boolean; stopOnEntry?: boolean; device?: PylotDevice },
  ): Promise<{ appPath: string; device: PylotDevice; response: Record<string, unknown> }> {
    const device = opts?.device ?? this.deviceManager.getActiveDevice();
    if (!device) {
      throw new Error("No active PylotOS device. Discover or add a device first.");
    }
    const client = await this.deviceManager.getClient(device);
    const content = fs.readFileSync(fsPath);
    const appPath = path.basename(fsPath);
    const response = await client.deployApp(appPath, content, {
      run: opts?.run ?? true,
      rollbackGuard: true,
      debug: opts?.debug,
      stopOnEntry: opts?.stopOnEntry,
    });
    return { appPath, device, response };
  }

  async scaffoldNewApp(): Promise<void> {
    const name = await vscode.window.showInputBox({
      prompt: "New PylotOS MicroPython app name (snake_case)",
      value: "my_pylot_app",
      validateInput: (v) => (/^[a-z0-9_]+$/.test(v) ? null : "Use lowercase letters, digits, and underscores"),
    });
    if (!name) return;

    const template = await vscode.window.showQuickPick(
      [
        { label: "Adaptive UI Dashboard (pylotos.ui + TELEMETRY/ACTIONS)", id: "ui" },
        { label: "Wireless Zero-Copy LoRa / ESP-NOW App", id: "wireless" },
        { label: "Background OS Service (/apps/services/)", id: "service" },
      ],
      { placeHolder: "Select app starter template" },
    );
    if (!template) return;

    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!folder) {
      vscode.window.showErrorMessage("Open a workspace folder first.");
      return;
    }

    const appsDir = path.join(folder, template.id === "service" ? "apps/services" : "apps");
    fs.mkdirSync(appsDir, { recursive: true });
    const filePath = path.join(appsDir, `${name}.py`);

    let code = "";
    if (template.id === "ui") {
      code = `"""${name} — PylotOS adaptive MicroPython UI application."""

import hal
import pylotos.ui as ui
from pylotos import app_config

cfg = app_config.load({"interval_ms": 1000, "title": "${name}"})
info = hal.board_info()
st = ui.State(
    clicks=0,
    board=info.get("board_id", "unknown"),
    heap_kb=hal.mem_info().get("heap_free_bytes", 0) // 1024,
)

TELEMETRY = lambda: {"clicks": st.clicks, "heap_kb": st.heap_kb}


def _on_pulse():
    st.clicks = st.clicks + 1
    st.heap_kb = hal.mem_info().get("heap_free_bytes", 0) // 1024
    hal.beep(1046, 30, 40)
    app.notify("Pulse #{}".format(st.clicks), level="ok", icon="bolt")
    return {"clicks": st.clicks}


ACTIONS = {"pulse": _on_pulse}

app = ui.App(
    cfg["title"],
    state=st,
    screens=[
        ui.Screen(
            "Dashboard",
            icon="home",
            children=[
                ui.Grid(
                    cols=2,
                    children=[
                        ui.Metric("Pulses", st.bind("clicks"), accent="cyan"),
                        ui.Metric("Free Heap", st.bind("heap_kb"), unit="KB", accent="gold"),
                    ],
                ),
                ui.Card(
                    "Device",
                    children=[
                        ui.KeyValue("Board", st.bind("board")),
                        ui.Button("Trigger Pulse", on_click=_on_pulse, shortcut="p"),
                    ],
                ),
            ],
        ),
    ],
)


@app.every(cfg["interval_ms"])
async def _refresh_metrics():
    st.heap_kb = hal.mem_info().get("heap_free_bytes", 0) // 1024


async def run(cv):
    await app.run_async(cv)
`;
    } else if (template.id === "wireless") {
      code = `"""${name} — Zero-copy PylotOS Wireless HAL application."""

import asyncio
import hal
import pylotos.ui as ui
from pylotos import wireless

st = ui.State(rx_count=0, last_rssi=0, last_msg="waiting...")
app = ui.App(
    "${name}",
    state=st,
    screens=[
        ui.Screen(
            "Radio",
            icon="wifi",
            children=[
                ui.Metric("Packets", st.bind("rx_count"), accent="cyan"),
                ui.Metric("RSSI", st.bind("last_rssi"), unit="dBm", accent="gold"),
                ui.KeyValue("Last", st.bind("last_msg")),
            ],
        )
    ],
)


async def _rx_loop():
    buf = bytearray(255)
    meta = {}
    hal.rf.set_region("EU868")
    hal.rf.set_freq(868100000)
    hal.rf.start_rx(0)
    while True:
        n = await wireless.recv_rf_into(buf, meta, timeout_ms=250)
        if n > 0:
            st.rx_count = st.rx_count + 1
            st.last_rssi = int(meta.get("rssi", 0))
            st.last_msg = bytes(memoryview(buf)[:n]).decode("utf-8", "ignore")
        await asyncio.sleep_ms(20)


async def run(cv):
    spawn_task(_rx_loop())
    await app.run_async(cv)
`;
    } else {
      code = `"""${name} — PylotOS background OS service."""

import asyncio
import hal
from pylotos.events import events
from pylotos.services import Service


class CustomService(Service):
    name = "${name}"

    async def run(self):
        while not self.should_stop():
            mem = hal.mem_info()
            events.publish("service.${name}", {"heap_free_kb": mem.get("heap_free_bytes", 0) // 1024})
            await asyncio.sleep(5)
`;
    }

    fs.writeFileSync(filePath, code, "utf8");
    const doc = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(doc);
  }
}
