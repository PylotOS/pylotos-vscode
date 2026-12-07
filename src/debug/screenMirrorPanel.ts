import * as fs from "node:fs";
import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import type { PylotDevice } from "../types";

/**
 * Live physical ESP32 LCD Mirror (`@@PYFB` RLE-565), remote key/UI input injector,
 * PNG screenshot saver, and live `pylotos.ui` state inspector.
 */
export class ScreenMirrorPanel {
  private static current?: ScreenMirrorPanel;
  private readonly panel: vscode.WebviewPanel;
  private timer?: NodeJS.Timeout;
  private disposed = false;
  private lastPng?: Buffer;

  static open(deviceManager: DeviceManager, device?: PylotDevice): ScreenMirrorPanel {
    const target = device ?? deviceManager.getActiveDevice();
    if (!target) {
      throw new Error("No PylotOS device selected for Screen Mirror.");
    }
    if (ScreenMirrorPanel.current && !ScreenMirrorPanel.current.disposed) {
      ScreenMirrorPanel.current.panel.reveal(vscode.ViewColumn.Beside);
      return ScreenMirrorPanel.current;
    }
    const inst = new ScreenMirrorPanel(deviceManager, target);
    ScreenMirrorPanel.current = inst;
    return inst;
  }

  private constructor(
    private readonly deviceManager: DeviceManager,
    private readonly device: PylotDevice,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      "pylotosScreenMirror",
      `PylotOS Live LCD — ${device.name || device.host}`,
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    this.panel.webview.html = this.buildHtml();
    this.panel.webview.onDidReceiveMessage((msg) => this.handleMessage(msg));
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.timer) clearInterval(this.timer);
      if (ScreenMirrorPanel.current === this) ScreenMirrorPanel.current = undefined;
    });

    void this.pollFrame();
    this.timer = setInterval(() => void this.pollFrame(), 450);
  }

  private async pollFrame(): Promise<void> {
    if (this.disposed) return;
    try {
      const client = await this.deviceManager.getClient(this.device);
      const [{ frame, seq }, uiState] = await Promise.all([
        client.captureScreenFrame(true),
        client.uiState().catch(() => ({})),
      ]);
      this.lastPng = frame.png;
      await this.panel.webview.postMessage({
        type: "frame",
        seq,
        width: frame.width,
        height: frame.height,
        pngB64: frame.png.toString("base64"),
        uiState,
      });
    } catch (err) {
      await this.panel.webview.postMessage({ type: "status", text: (err as Error).message });
    }
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    try {
      const client = await this.deviceManager.getClient(this.device);
      if (msg.type === "key" && typeof msg.key === "string") {
        await client.sendDisplayKey(msg.key);
        await this.pollFrame();
      } else if (msg.type === "savePng" && this.lastPng) {
        const uri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(`${this.device.boardId || "pylotos"}-screen.png`),
          filters: { PNG: ["png"] },
        });
        if (uri) {
          fs.writeFileSync(uri.fsPath, this.lastPng);
          vscode.window.showInformationMessage(`Saved screenshot to ${uri.fsPath}`);
        }
      }
    } catch (err) {
      vscode.window.showErrorMessage(`Screen Mirror action failed: ${(err as Error).message}`);
    }
  }

  private buildHtml(): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<style>
  body { margin:0; padding:14px; background:#0B1120; color:#E2E8F0; font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif; }
  .bezel { display:inline-block; padding:12px; background:#020617; border:2px solid #334155; border-radius:12px; }
  img { display:block; image-rendering:pixelated; max-width:100%; }
  .bar { display:flex; flex-wrap:wrap; gap:6px; margin:12px 0; }
  button { background:#1E293B; color:#F8FAFC; border:1px solid #334155; border-radius:8px; padding:6px 10px; cursor:pointer; font-size:12px; }
  button:hover { border-color:#38BDF8; }
  pre { background:#0F172A; border:1px solid #334155; border-radius:10px; padding:10px; max-height:260px; overflow:auto; font-size:11px; color:#CBD5E1; }
  .sub { font-size:11px; color:#94A3B8; margin-bottom:8px; }
</style>
</head>
<body>
  <div class="sub" id="meta">Connecting to ${this.device.host}:${this.device.port}...</div>
  <div class="bezel"><img id="lcd" alt="Live ESP32 LCD" /></div>
  <div class="bar">
    <button data-key="up">Up</button>
    <button data-key="down">Down</button>
    <button data-key="left">Left</button>
    <button data-key="right">Right</button>
    <button data-key="enter">Enter / OK</button>
    <button data-key="esc">Esc / Back</button>
    <button data-key="home">Home</button>
    <button data-key="tab">Tab</button>
    <button id="saveBtn">Save PNG</button>
  </div>
  <div class="sub">Live pylotos.ui State Tree</div>
  <pre id="uiTree">{}</pre>
<script>
  const vscode = acquireVsCodeApi();
  document.querySelectorAll('[data-key]').forEach(b => b.addEventListener('click', () => vscode.postMessage({ type: 'key', key: b.dataset.key })));
  document.getElementById('saveBtn').addEventListener('click', () => vscode.postMessage({ type: 'savePng' }));
  window.addEventListener('message', ev => {
    const m = ev.data;
    if (m.type === 'frame') {
      const img = document.getElementById('lcd');
      const zoom = m.width <= 160 ? 3 : 2;
      img.width = m.width * zoom;
      img.height = m.height * zoom;
      img.src = 'data:image/png;base64,' + m.pngB64;
      document.getElementById('meta').textContent = 'Frame #' + m.seq + ' · ' + m.width + '×' + m.height + ' RGB565';
      document.getElementById('uiTree').textContent = JSON.stringify(m.uiState || {}, null, 2);
    } else if (m.type === 'status') {
      document.getElementById('meta').textContent = m.text;
    }
  });
</script>
</body>
</html>`;
  }
}
