import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import type { PylotDevice } from "../types";

/**
 * Live Physical Hardware ICD Inspector Webview:
 * - Non-intrusive GPIO pinout matrix (system-guarded vs interactive expansion/free toggle + ADC mV)
 * - Live I2C Bus Scanner + 16x16 (0x00..0xFF) Register Hex Dump with change highlighting & Register Writer
 * - Live PMIC Power, Memory Fragmentation, 56-key Input Matrix, IMU/RTC, Radios/CAN/RS-485 & FreeRTOS Tasks
 */
export class HardwareInspectorPanel {
  private static current?: HardwareInspectorPanel;
  private readonly panel: vscode.WebviewPanel;
  private pollTimer?: NodeJS.Timeout;
  private disposed = false;

  static open(deviceManager: DeviceManager, device?: PylotDevice): HardwareInspectorPanel {
    const target = device ?? deviceManager.getActiveDevice();
    if (!target) {
      throw new Error("No PylotOS device selected for Hardware ICD Inspector.");
    }
    if (HardwareInspectorPanel.current && !HardwareInspectorPanel.current.disposed) {
      HardwareInspectorPanel.current.panel.reveal(vscode.ViewColumn.Beside);
      return HardwareInspectorPanel.current;
    }
    const inst = new HardwareInspectorPanel(deviceManager, target);
    HardwareInspectorPanel.current = inst;
    return inst;
  }

  private constructor(
    private readonly deviceManager: DeviceManager,
    private readonly device: PylotDevice,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      "pylotosHardwareIcd",
      `PylotOS Hardware ICD — ${device.name || device.host}`,
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    this.panel.webview.html = this.buildHtml();
    this.panel.webview.onDidReceiveMessage((msg) => this.handleMessage(msg));
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.pollTimer) clearInterval(this.pollTimer);
      if (HardwareInspectorPanel.current === this) HardwareInspectorPanel.current = undefined;
    });

    void this.refreshSnapshot();
    this.pollTimer = setInterval(() => void this.refreshSnapshot(), 1500);
  }

  private async refreshSnapshot(): Promise<void> {
    if (this.disposed) return;
    try {
      const client = await this.deviceManager.getClient(this.device);
      const snap = await client.icdHardwareSnapshot();
      await this.panel.webview.postMessage({ type: "hw", snapshot: snap });
    } catch (err) {
      await this.panel.webview.postMessage({ type: "error", message: (err as Error).message });
    }
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    try {
      const client = await this.deviceManager.getClient(this.device);
      if (msg.type === "refresh") {
        await this.refreshSnapshot();
      } else if (msg.type === "setPolling") {
        if (this.pollTimer) clearInterval(this.pollTimer);
        const ms = Number(msg.intervalMs ?? 0);
        if (ms >= 250) {
          this.pollTimer = setInterval(() => void this.refreshSnapshot(), ms);
        }
      } else if (msg.type === "gpio") {
        const res = await client.icdGpioControl({
          action: String(msg.action) as "mode" | "write" | "toggle" | "adc",
          pin: Number(msg.pin),
          mode: msg.mode ? (String(msg.mode) as "in" | "out" | "od") : undefined,
          pull: msg.pull ? (String(msg.pull) as "none" | "up" | "down") : undefined,
          level: msg.level !== undefined ? (Number(msg.level) ? 1 : 0) : undefined,
        });
        await this.panel.webview.postMessage({ type: "gpioResult", result: res });
        await this.refreshSnapshot();
      } else if (msg.type === "i2c") {
        const res = await client.icdI2cInspect({
          action: String(msg.action) as "scan" | "dump" | "write" | "recover",
          port: Number(msg.port ?? 0),
          addr: msg.addr !== undefined ? Number(msg.addr) : undefined,
          reg: msg.reg !== undefined ? Number(msg.reg) : undefined,
          length: msg.length !== undefined ? Number(msg.length) : undefined,
          data: typeof msg.data === "string" ? msg.data : undefined,
        });
        await this.panel.webview.postMessage({ type: "i2cResult", action: msg.action, result: res });
      }
    } catch (err) {
      await this.panel.webview.postMessage({ type: "error", message: (err as Error).message });
    }
  }

  private buildHtml(): string {
    const devLabel = `${this.device.name || this.device.host} (${this.device.host}:${this.device.port})`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<title>PylotOS Hardware ICD</title>
<style>
  :root { --bg:#0B1120; --surf:#1E293B; --panel:#0F172A; --bdr:#334155; --cyan:#38BDF8; --gold:#F59E0B; --ok:#10B981; --err:#EF4444; --txt:#E2E8F0; --mut:#94A3B8; }
  * { box-sizing: border-box; }
  body { margin:0; padding:14px; background:var(--bg); color:var(--txt); font:13px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif; }
  .hdr { display:flex; justify-content:space-between; align-items:center; gap:12px; border-bottom:1px solid var(--bdr); padding-bottom:10px; margin-bottom:12px; }
  .title { font-weight:700; font-size:15px; color:#F8FAFC; }
  .sub { font-size:11px; color:var(--mut); }
  .tabs { display:flex; gap:6px; margin-bottom:12px; }
  .tab { background:var(--surf); color:var(--txt); border:1px solid var(--bdr); border-radius:8px; padding:6px 12px; cursor:pointer; font-weight:600; }
  .tab.active { border-color:var(--cyan); color:var(--cyan); }
  .panel { display:none; }
  .panel.active { display:block; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(132px,1fr)); gap:8px; }
  .pin { background:var(--panel); border:1px solid var(--bdr); border-radius:10px; padding:8px; }
  .pin.high { border-color:var(--ok); }
  .pin.sys { opacity:0.85; border-style:dashed; }
  .pin-top { display:flex; justify-content:space-between; align-items:center; font-weight:700; }
  .badge { font-size:10px; padding:1px 6px; border-radius:999px; border:1px solid var(--bdr); color:var(--mut); }
  .badge.hi { background:#064E3B; color:#6EE7B7; border-color:#10B981; }
  .badge.lo { background:#1E293B; color:#94A3B8; }
  .badge.sys { color:var(--gold); border-color:var(--gold); }
  .badge.exp { color:var(--cyan); border-color:var(--cyan); }
  .pin-btns { display:flex; gap:4px; margin-top:6px; flex-wrap:wrap; }
  button, input, select { background:var(--surf); color:var(--txt); border:1px solid var(--bdr); border-radius:6px; padding:4px 8px; font-size:11px; }
  button { cursor:pointer; }
  button:hover { border-color:var(--cyan); }
  .card { background:var(--panel); border:1px solid var(--bdr); border-radius:10px; padding:12px; margin-bottom:10px; }
  table { width:100%; border-collapse:collapse; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
  th, td { border-bottom:1px solid #1E293B; padding:5px 7px; text-align:left; }
  th { color:var(--mut); font-weight:600; }
  .hexgrid { display:grid; grid-template-columns:46px repeat(16, 1fr); gap:2px; font-family:ui-monospace,monospace; font-size:11px; margin-top:8px; }
  .hx { padding:4px 2px; text-align:center; background:var(--surf); border-radius:4px; }
  .hx.hdr { background:transparent; color:var(--mut); font-weight:700; }
  .hx.diff { background:#0C4A6E; color:#38BDF8; font-weight:700; }
  #errBanner { display:none; background:#450A0A; border:1px solid var(--err); color:#FCA5A5; border-radius:8px; padding:8px 10px; margin-bottom:10px; }
</style>
</head>
<body>
  <div class="hdr">
    <div>
      <div class="title">PylotOS Live Physical Hardware ICD</div>
      <div class="sub" id="devSub">${devLabel}</div>
    </div>
    <div style="display:flex;gap:6px;align-items:center">
      <select id="pollRate">
        <option value="500">500 ms</option>
        <option value="1500" selected>1.5 s</option>
        <option value="3000">3 s</option>
        <option value="0">Paused</option>
      </select>
      <button id="refreshBtn">Refresh</button>
    </div>
  </div>
  <div id="errBanner"></div>
  <div class="tabs">
    <button class="tab active" data-tab="gpio">GPIO & ADC Matrix</button>
    <button class="tab" data-tab="i2c">I2C Register Debugger</button>
    <button class="tab" data-tab="sys">Power, Radios & FreeRTOS Tasks</button>
  </div>

  <div class="panel active" id="tab-gpio">
    <div style="margin-bottom:8px;display:flex;gap:8px;align-items:center">
      <select id="gpioFilter">
        <option value="all">All GPIOs</option>
        <option value="writable">Writable (Expansion & Free)</option>
        <option value="expansion">Expansion Ports Only</option>
        <option value="system">System-Reserved</option>
      </select>
      <span class="sub" id="gpioMeta">Waiting for snapshot...</span>
    </div>
    <div class="grid" id="gpioGrid"></div>
  </div>

  <div class="panel" id="tab-i2c">
    <div class="card" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
      <label>Bus <select id="i2cPort"><option value="0">I2C0</option><option value="1">I2C1 / Grove</option></select></label>
      <button id="i2cScanBtn">Scan Bus</button>
      <button id="i2cRecoverBtn">9-Clock Bus Recovery</button>
      <label>Addr <input id="i2cAddr" value="0x34" style="width:62px" /></label>
      <label>Start Reg <input id="i2cReg" value="0x00" style="width:62px" /></label>
      <label>Len <input id="i2cLen" type="number" value="128" min="1" max="256" style="width:62px" /></label>
      <button id="i2cDumpBtn">Dump Regs</button>
    </div>
    <div class="card" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
      <span class="sub">Write Register:</span>
      <label>Reg <input id="i2cWReg" value="0x00" style="width:62px" /></label>
      <label>Hex Bytes <input id="i2cWData" value="00" style="width:140px" /></label>
      <button id="i2cWriteBtn">Write I2C</button>
      <span class="sub" id="i2cScanOut"></span>
    </div>
    <div class="card">
      <div class="sub" id="i2cDumpMeta">Click Scan Bus or Dump Regs to inspect live I2C registers.</div>
      <div class="hexgrid" id="i2cHexGrid"></div>
    </div>
  </div>

  <div class="panel" id="tab-sys">
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;color:var(--cyan)">Power, Memory & Buses</div>
      <pre id="sysSummary" style="margin:0;white-space:pre-wrap;font-size:12px;color:#CBD5E1">Loading...</pre>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;color:var(--gold)">FreeRTOS Tasks (Core 0 / Core 1 Stack High-Water Mark)</div>
      <table>
        <thead><tr><th>Task</th><th>Core</th><th>State</th><th>Prio</th><th>Stack Free (B)</th></tr></thead>
        <tbody id="tasksBody"></tbody>
      </table>
    </div>
  </div>

<script>
  const vscode = acquireVsCodeApi();
  let lastSnap = null;
  let lastI2cBytes = [];
  const adcValues = {};

  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  document.getElementById('refreshBtn').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
  document.getElementById('pollRate').addEventListener('change', e => vscode.postMessage({ type: 'setPolling', intervalMs: Number(e.target.value) }));
  document.getElementById('gpioFilter').addEventListener('change', () => renderGpio());

  document.getElementById('i2cScanBtn').addEventListener('click', () => {
    vscode.postMessage({ type: 'i2c', action: 'scan', port: Number(document.getElementById('i2cPort').value) });
  });
  document.getElementById('i2cRecoverBtn').addEventListener('click', () => {
    vscode.postMessage({ type: 'i2c', action: 'recover', port: Number(document.getElementById('i2cPort').value) });
  });
  document.getElementById('i2cDumpBtn').addEventListener('click', () => {
    vscode.postMessage({
      type: 'i2c', action: 'dump',
      port: Number(document.getElementById('i2cPort').value),
      addr: parseInt(document.getElementById('i2cAddr').value, 16),
      reg: parseInt(document.getElementById('i2cReg').value, 16),
      length: Number(document.getElementById('i2cLen').value)
    });
  });
  document.getElementById('i2cWriteBtn').addEventListener('click', () => {
    vscode.postMessage({
      type: 'i2c', action: 'write',
      port: Number(document.getElementById('i2cPort').value),
      addr: parseInt(document.getElementById('i2cAddr').value, 16),
      reg: parseInt(document.getElementById('i2cWReg').value, 16),
      data: document.getElementById('i2cWData').value
    });
  });

  function renderGpio() {
    if (!lastSnap || !lastSnap.gpio) return;
    const filter = document.getElementById('gpioFilter').value;
    const pins = (lastSnap.gpio.pins || []).filter(p => {
      if (filter === 'writable') return p.owner !== 'system';
      if (filter === 'expansion') return p.owner === 'expansion';
      if (filter === 'system') return p.owner === 'system';
      return true;
    });
    document.getElementById('gpioMeta').textContent =
      pins.length + ' pins shown (total ' + (lastSnap.gpio.pins || []).length + ' valid GPIOs)';
    const grid = document.getElementById('gpioGrid');
    grid.innerHTML = '';
    for (const p of pins) {
      const card = document.createElement('div');
      card.className = 'pin' + (p.level ? ' high' : '') + (p.owner === 'system' ? ' sys' : '');
      const adc = adcValues[p.pin] !== undefined ? (' · ' + adcValues[p.pin] + 'mV') : '';
      card.innerHTML =
        '<div class="pin-top"><span>GPIO' + p.pin + '</span><span class="badge ' + (p.level ? 'hi' : 'lo') + '">' + (p.level ? 'HIGH' : 'LOW') + '</span></div>' +
        '<div style="margin-top:4px;display:flex;gap:4px;align-items:center">' +
          '<span class="badge">' + p.dir.toUpperCase() + '</span>' +
          '<span class="badge ' + (p.owner === 'system' ? 'sys' : (p.owner === 'expansion' ? 'exp' : '')) + '">' + p.owner + '</span>' +
        '</div>' +
        '<div class="sub" style="margin-top:3px">' + (adc || '&nbsp;') + '</div>';
      if (p.owner !== 'system') {
        const btns = document.createElement('div');
        btns.className = 'pin-btns';
        const toggleBtn = document.createElement('button');
        toggleBtn.textContent = p.level ? 'Set 0' : 'Set 1';
        toggleBtn.onclick = () => {
          vscode.postMessage({ type: 'gpio', action: 'mode', pin: p.pin, mode: 'out' });
          vscode.postMessage({ type: 'gpio', action: 'write', pin: p.pin, level: p.level ? 0 : 1 });
        };
        const adcBtn = document.createElement('button');
        adcBtn.textContent = 'ADC';
        adcBtn.onclick = () => vscode.postMessage({ type: 'gpio', action: 'adc', pin: p.pin });
        btns.appendChild(toggleBtn);
        btns.appendChild(adcBtn);
        card.appendChild(btns);
      }
      grid.appendChild(card);
    }
  }

  function renderI2cDump(res) {
    const bytes = res.bytes || [];
    const start = Number(res.reg || 0);
    document.getElementById('i2cDumpMeta').textContent =
      'I2C' + res.port + ' @ 0x' + Number(res.addr).toString(16).toUpperCase().padStart(2, '0') +
      ' (' + bytes.length + ' bytes from 0x' + start.toString(16).toUpperCase().padStart(2, '0') + ')';
    const grid = document.getElementById('i2cHexGrid');
    grid.innerHTML = '<div class="hx hdr">REG</div>' + Array.from({ length: 16 }, (_, i) => '<div class="hx hdr">' + i.toString(16).toUpperCase() + '</div>').join('');
    for (let row = 0; row < bytes.length; row += 16) {
      grid.innerHTML += '<div class="hx hdr">0x' + (start + row).toString(16).toUpperCase().padStart(2, '0') + '</div>';
      for (let col = 0; col < 16; col++) {
        const idx = row + col;
        if (idx >= bytes.length) { grid.innerHTML += '<div class="hx">&nbsp;</div>'; continue; }
        const val = bytes[idx];
        const changed = lastI2cBytes.length === bytes.length && lastI2cBytes[idx] !== val;
        grid.innerHTML += '<div class="hx' + (changed ? ' diff' : '') + '">' + val.toString(16).toUpperCase().padStart(2, '0') + '</div>';
      }
    }
    lastI2cBytes = bytes.slice();
  }

  window.addEventListener('message', ev => {
    const msg = ev.data;
    const errEl = document.getElementById('errBanner');
    if (msg.type === 'error') {
      errEl.style.display = 'block';
      errEl.textContent = msg.message;
      return;
    }
    errEl.style.display = 'none';
    if (msg.type === 'hw') {
      lastSnap = msg.snapshot;
      renderGpio();
      document.getElementById('sysSummary').textContent = JSON.stringify({
        board: lastSnap.board,
        memory: lastSnap.memory,
        power: lastSnap.power,
        pm_locks: lastSnap.pm_locks,
        radios: lastSnap.radios,
        wired: lastSnap.wired,
        imu: lastSnap.imu,
        rtc: lastSnap.rtc
      }, null, 2);
      const tb = document.getElementById('tasksBody');
      tb.innerHTML = (lastSnap.tasks || []).map(t =>
        '<tr><td>' + t.name + '</td><td>Core ' + t.core + '</td><td>' + t.state + '</td><td>' + t.prio + '</td><td style="color:' + (t.stack_hwm_bytes < 1024 ? '#EF4444' : '#10B981') + '">' + t.stack_hwm_bytes + '</td></tr>'
      ).join('');
    } else if (msg.type === 'gpioResult' && msg.result && msg.result.action === 'adc') {
      adcValues[msg.result.pin] = msg.result.mv;
      renderGpio();
    } else if (msg.type === 'i2cResult') {
      if (msg.action === 'scan') {
        const devs = (msg.result.devices || []).map(d => d.hex + (d.name ? ' (' + d.name + ')' : '')).join(', ');
        document.getElementById('i2cScanOut').textContent = 'Found: ' + (devs || 'none');
        if (msg.result.devices && msg.result.devices.length > 0) {
          document.getElementById('i2cAddr').value = msg.result.devices[0].hex;
        }
      } else if (msg.action === 'dump') {
        renderI2cDump(msg.result);
      } else if (msg.action === 'write') {
        document.getElementById('i2cScanOut').textContent = 'Wrote ' + msg.result.written + ' byte(s)';
      } else if (msg.action === 'recover') {
        document.getElementById('i2cScanOut').textContent = 'I2C Bus Recovery: ' + (msg.result.ok ? 'OK' : 'failed');
      }
    }
  });
</script>
</body>
</html>`;
  }
}
