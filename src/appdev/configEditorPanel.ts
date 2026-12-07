import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import { resolveConfigTemplates } from "./appDeployer";

export class ConfigEditorPanel {
  static open(deviceManager: DeviceManager, appName: string): void {
    const panel = vscode.window.createWebviewPanel(
      "pylotosAppConfig",
      `PylotOS App Config — ${appName}`,
      vscode.ViewColumn.Beside,
      { enableScripts: true },
    );
    const dev = deviceManager.getActiveDevice();
    panel.webview.html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  body { margin:0; padding:16px; background:#0B1120; color:#E2E8F0; font:13px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif; }
  textarea { width:100%; height:220px; background:#0F172A; color:#F8FAFC; border:1px solid #334155; border-radius:8px; padding:10px; font-family:ui-monospace,monospace; font-size:12px; }
  .row { display:flex; gap:8px; margin-top:10px; align-items:center; flex-wrap:wrap; }
  button, select { background:#1E293B; color:#F8FAFC; border:1px solid #334155; border-radius:8px; padding:6px 12px; cursor:pointer; }
  button.primary { background:#0284C7; border-color:#38BDF8; }
  .sub { font-size:11px; color:#94A3B8; margin-bottom:8px; }
</style>
</head>
<body>
  <h3 style="margin-top:0;color:#38BDF8">3-Layer App Config Editor — ${appName}</h3>
  <div class="sub">Supports template variables: <code>{{hostname}}</code>, <code>{{ip}}</code>, <code>{{board_id}}</code>, <code>{{index1}}</code> and <code>{"$int": "{{index1}}"}</code>.</div>
  <textarea id="cfgJson">{\n  "node": "{{hostname}}",\n  "board": "{{board_id}}",\n  "interval_ms": 1000\n}</textarea>
  <div class="row">
    <select id="mode">
      <option value="merge">Merge onto Device Config</option>
      <option value="overwrite">Overwrite Device Config</option>
    </select>
    <label><input type="checkbox" id="restart" checked /> Restart app after update</label>
    <button class="primary" id="pushBtn">Push Config to ${dev ? dev.name || dev.host : "Active Device"}</button>
  </div>
  <pre id="status" class="sub" style="margin-top:10px"></pre>
<script>
  const vscode = acquireVsCodeApi();
  document.getElementById('pushBtn').addEventListener('click', () => {
    vscode.postMessage({
      type: 'push',
      raw: document.getElementById('cfgJson').value,
      mode: document.getElementById('mode').value,
      restart: document.getElementById('restart').checked
    });
  });
  window.addEventListener('message', ev => {
    document.getElementById('status').textContent = ev.data.text || '';
  });
</script>
</body>
</html>`;

    panel.webview.onDidReceiveMessage(async (msg: { type: string; raw?: string; mode?: "merge" | "overwrite"; restart?: boolean }) => {
      if (msg.type !== "push") return;
      try {
        const target = deviceManager.getActiveDevice();
        if (!target) throw new Error("No active PylotOS device selected.");
        const parsed = JSON.parse(msg.raw ?? "{}") as Record<string, unknown>;
        const resolved = resolveConfigTemplates(parsed, {
          hostname: target.hostname || target.name || target.host,
          ip: target.host,
          boardId: target.boardId || "unknown",
          index1: 1,
        });
        const client = await deviceManager.getClient(target);
        const resp = await client.setAppConfig(appName, resolved, {
          mode: msg.mode ?? "merge",
          restart: Boolean(msg.restart),
        });
        await panel.webview.postMessage({ text: `Success: ${JSON.stringify(resp)}` });
      } catch (err) {
        await panel.webview.postMessage({ text: `Error: ${(err as Error).message}` });
      }
    });
  }
}
