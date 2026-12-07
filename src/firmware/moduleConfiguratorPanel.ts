import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  estimateOtaBytes,
  FIRMWARE_MODULES,
  FIRMWARE_PROFILES,
  isModuleCompatible,
  loadBoardsFromFirmwareRepo,
  resolveProfileModules,
} from "../catalog/boards";
import type { DeviceManager } from "../deviceManager";
import type { BoardCatalogEntry } from "../types";
import { commandExists } from "../utils/pythonResolver";
import { buildPythonTerminalLine } from "../utils/vscodePython";

export class ModuleConfiguratorPanel {
  static open(firmwareRepoPath: string | undefined, deviceManager: DeviceManager, initialBoardId?: string): void {
    const boards = loadBoardsFromFirmwareRepo(firmwareRepoPath);
    const selectedBoard =
      boards.find((b) => b.boardId === initialBoardId) ??
      boards.find((b) => b.boardId === "m5stack_cardputer_adv") ??
      boards[0];

    const panel = vscode.window.createWebviewPanel(
      "pylotosModuleConfigurator",
      "PylotOS Custom Firmware & Module Configurator",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    const payload = {
      boards,
      modules: FIRMWARE_MODULES,
      profiles: FIRMWARE_PROFILES,
      initialBoardId: selectedBoard.boardId,
      hasLocalRepo: Boolean(firmwareRepoPath),
    };

    panel.webview.html = ModuleConfiguratorPanel.buildHtml(payload);
    panel.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
      const boardId = String(msg.boardId || selectedBoard.boardId);
      const profile = String(msg.profile || "default");
      const enabled = Array.isArray(msg.enabledModules) ? msg.enabledModules.map(String) : [];
      const securityProfile = String(msg.securityProfile || "none");
      const usbMode = String(msg.usbMode || "jtag");
      const debugSanitizers = Boolean(msg.debugSanitizers);

      const boardObj = boards.find((b) => b.boardId === boardId) ?? selectedBoard;
      const baseMods = new Set(resolveProfileModules(boardObj, profile));
      const enabledSet = new Set(enabled);
      const deltas: string[] = [];
      for (const id of enabledSet) {
        if (!baseMods.has(id)) deltas.push(`+${id}`);
      }
      for (const id of baseMods) {
        if (!enabledSet.has(id)) deltas.push(`-${id}`);
      }
      const deltaStr = deltas.join(",");

      if (msg.type === "buildLocal") {
        if (!firmwareRepoPath) {
          vscode.window.showErrorMessage("Open the PylotOS/pylotos firmware repo (or configure pylotos.firmwareRepoPath) to build locally.");
          return;
        }
        const args = ["tools/build.py", "--board", boardId, "--profile", profile];
        if (deltaStr) args.push("--modules", deltaStr);
        if (securityProfile !== "none") args.push("--security-profile", securityProfile);
        if (debugSanitizers) args.push("--debug-sanitizers");
        const term = vscode.window.createTerminal({ name: `PylotOS Build (${boardId})`, cwd: firmwareRepoPath });
        term.show();
        term.sendText(buildPythonTerminalLine(args));
      } else if (msg.type === "buildDocker") {
        if (!firmwareRepoPath) {
          vscode.window.showErrorMessage("Open the PylotOS/pylotos firmware repo (or configure pylotos.firmwareRepoPath) to build with Docker.");
          return;
        }
        if (!commandExists("docker")) {
          const act = await vscode.window.showWarningMessage(
            "Docker is not installed or not on PATH. Use Cloud Build (GitHub Actions) instead, or install Docker Desktop.",
            "Use Cloud Build",
            "Download Docker Desktop",
          );
          if (act === "Download Docker Desktop") {
            await vscode.env.openExternal(vscode.Uri.parse("https://www.docker.com/products/docker-desktop/"));
            return;
          }
          if (act !== "Use Cloud Build") return;
          msg.type = "buildCloud";
        } else {
          const pyArgs = ["tools/build.py", "--board", boardId, "--profile", profile];
          if (deltaStr) pyArgs.push("--modules", deltaStr);
          if (securityProfile !== "none") pyArgs.push("--security-profile", securityProfile);
          if (debugSanitizers) pyArgs.push("--debug-sanitizers");
          const term = vscode.window.createTerminal({ name: `PylotOS Docker Build (${boardId})`, cwd: firmwareRepoPath });
          term.show();
          const mountSrc = process.platform === "win32" ? '"${PWD}:/work"' : '"$PWD:/work"';
          term.sendText(
            `docker run --rm -v ${mountSrc} -w /work espressif/idf:v5.5.6 bash -lc "git config --global --add safe.directory '*' && python3 ${pyArgs.join(" ")}"`,
          );
          return;
        }
      }
      if (msg.type === "buildCloud") {
        if (!commandExists("gh")) {
          const summary = `board=${boardId} | profile=${profile}${deltaStr ? ` | modules=${deltaStr}` : ""} | security=${securityProfile} | usb=${usbMode}`;
          await vscode.env.clipboard.writeText(deltaStr || boardId);
          await vscode.env.openExternal(
            vscode.Uri.parse("https://github.com/PylotOS/pylotos/actions/workflows/custom-firmware.yml"),
          );
          vscode.window.showInformationMessage(
            `Opened GitHub Actions Custom Firmware Builder (${summary}). Click 'Run workflow' to build in the cloud!`,
          );
          return;
        }
        const ghArgs = [
          "gh workflow run custom-firmware.yml -R PylotOS/pylotos",
          `-f board=${boardId}`,
          `-f profile=${profile}`,
          `-f security_profile=${securityProfile}`,
          `-f usb_mode=${usbMode}`,
        ];
        if (deltaStr) ghArgs.push(`-f modules=${deltaStr}`);
        const term = vscode.window.createTerminal({ name: `PylotOS Cloud Build (${boardId})`, cwd: firmwareRepoPath });
        term.show();
        term.sendText(ghArgs.join(" "));
      } else if (msg.type === "saveConfig") {
        const uri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(`${boardId}-${profile}.pylot-build.json`),
          filters: { JSON: ["json"] },
        });
        if (uri) {
          fs.writeFileSync(
            uri.fsPath,
            JSON.stringify(
              {
                board: boardId,
                profile,
                modules: deltaStr || enabled,
                security_profile: securityProfile,
                usb_mode: usbMode,
                debug_sanitizers: debugSanitizers,
              },
              null,
              2,
            ) + "\n",
            "utf8",
          );
          vscode.window.showInformationMessage(`Saved PylotOS build profile to ${uri.fsPath}`);
        }
      } else if (msg.type === "pushOta") {
        await ModuleConfiguratorPanel.pushBuiltOta(firmwareRepoPath, boardId, deviceManager);
      }
    });
  }

  static async pushBuiltOta(
    firmwareRepoPath: string | undefined,
    boardId: string,
    deviceManager: DeviceManager,
  ): Promise<void> {
    let defaultDir = firmwareRepoPath ? path.join(firmwareRepoPath, "dist", boardId) : undefined;
    if (defaultDir && !fs.existsSync(defaultDir)) defaultDir = undefined;

    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri: defaultDir ? vscode.Uri.file(defaultDir) : undefined,
      filters: { "PylotOS OTA Binary": ["bin"] },
      openLabel: "Select *-ota.bin to Push via LAN :8266",
    });
    if (!picked || picked.length === 0) return;

    const otaBytes = fs.readFileSync(picked[0].fsPath);
    const client = await deviceManager.getClient();
    const res = await client.pushFirmwareOta(otaBytes);
    if (!res.ok && res.drift) {
      const missing = (res.drift.missing_modules ?? []).join(", ") || "none";
      const affected = (res.drift.affected_apps ?? []).join(", ") || "none";
      const confirm = await vscode.window.showWarningMessage(
        `Module Drift Guard (HTTP 409): Target firmware drops modules [${missing}] (affected /apps: ${affected}). Force update anyway?`,
        { modal: true },
        "Force Module Change",
      );
      if (confirm === "Force Module Change") {
        await client.pushFirmwareOta(otaBytes, { forceModuleChange: true });
        vscode.window.showInformationMessage("LAN OTA firmware update staged & rebooting device!");
      }
      return;
    }
    vscode.window.showInformationMessage("LAN OTA firmware update pushed successfully!");
  }

  private static buildHtml(data: {
    boards: BoardCatalogEntry[];
    modules: typeof FIRMWARE_MODULES;
    profiles: typeof FIRMWARE_PROFILES;
    initialBoardId: string;
    hasLocalRepo: boolean;
  }): string {
    const initialBoard = data.boards.find((b) => b.boardId === data.initialBoardId) ?? data.boards[0];
    const initialEnabled = resolveProfileModules(initialBoard, "default");
    const initialEst = estimateOtaBytes(initialBoard, initialEnabled);
    const jsonData = JSON.stringify({
      ...data,
      initialEnabled,
      initialEst,
      compatMap: Object.fromEntries(
        data.boards.map((b) => [
          b.boardId,
          Object.fromEntries(data.modules.map((m) => [m.id, isModuleCompatible(m, b)])),
        ]),
      ),
      profileMap: Object.fromEntries(
        data.boards.map((b) => [
          b.boardId,
          Object.fromEntries(Object.keys(data.profiles).map((p) => [p, resolveProfileModules(b, p)])),
        ]),
      ),
    });

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<style>
  :root { --bg:#0B1120; --panel:#0F172A; --surf:#1E293B; --bdr:#334155; --cyan:#38BDF8; --gold:#F59E0B; --ok:#10B981; --err:#EF4444; --txt:#E2E8F0; --mut:#94A3B8; }
  body { margin:0; padding:16px; background:var(--bg); color:var(--txt); font:13px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif; }
  .top { display:flex; flex-wrap:wrap; gap:10px; align-items:center; background:var(--panel); border:1px solid var(--bdr); border-radius:12px; padding:12px; margin-bottom:14px; }
  select, button { background:var(--surf); color:#F8FAFC; border:1px solid var(--bdr); border-radius:8px; padding:6px 10px; font-size:12px; }
  button { cursor:pointer; font-weight:600; }
  button.primary { background:#0284C7; border-color:var(--cyan); }
  button.gold { background:#B45309; border-color:var(--gold); }
  .meter-wrap { background:var(--panel); border:1px solid var(--bdr); border-radius:10px; padding:10px 12px; margin-bottom:14px; }
  .bar { height:10px; background:#1E293B; border-radius:999px; overflow:hidden; margin-top:6px; }
  .fill { height:100%; transition:width .2s; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:8px; }
  .mod { background:var(--panel); border:1px solid var(--bdr); border-radius:10px; padding:9px; display:flex; gap:8px; align-items:flex-start; }
  .mod.disabled { opacity:0.45; }
  .mod-title { font-weight:700; color:#F8FAFC; }
  .sub { font-size:11px; color:var(--mut); }
  .cat { font-size:12px; font-weight:700; color:var(--cyan); text-transform:uppercase; margin:14px 0 6px; letter-spacing:0.05em; }
</style>
</head>
<body>
  <h2 style="margin:0 0 10px;color:#F8FAFC">PylotOS Custom Firmware & Module Configurator (33 Modules)</h2>
  <div class="top">
    <label>Board <select id="boardSel"></select></label>
    <label>Preset <select id="profileSel"></select></label>
    <label>Security
      <select id="secSel">
        <option value="none">none</option>
        <option value="hmac_nvs">hmac_nvs</option>
        <option value="virtual_efuse">virtual_efuse</option>
        <option value="prod">prod (Secure Boot v2)</option>
        <option value="tee_c6">tee_c6 (ESP-TEE)</option>
      </select>
    </label>
    <label>USB Mode
      <select id="usbSel">
        <option value="jtag">jtag (USB-JTAG / CDC)</option>
        <option value="cdc_msc_hid">cdc_msc_hid</option>
        <option value="host">host</option>
        <option value="ncm">ncm (USB-NCM Ethernet)</option>
      </select>
    </label>
    <label><input type="checkbox" id="sanChk" /> --debug-sanitizers</label>
  </div>

  <div class="meter-wrap">
    <div style="display:flex;justify-content:space-between">
      <strong id="budgetLabel">ota_0 Flash Budget</strong>
      <span class="sub" id="budgetDetail"></span>
    </div>
    <div class="bar"><div class="fill" id="budgetFill"></div></div>
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
      <button class="primary" id="buildDockerBtn">Docker Build (espressif/idf:v5.5.6)</button>
      <button class="gold" id="buildCloudBtn">Cloud Build (GitHub Actions)</button>
      <button id="buildLocalBtn">Local Shell (ESP-IDF + make)</button>
      <button id="saveBtn">Save .pylot-build.json</button>
      <button id="otaBtn">Push *-ota.bin via LAN :8266</button>
    </div>
  </div>

  <div id="modulesRoot"></div>

<script>
  const vscode = acquireVsCodeApi();
  const DATA = ${jsonData};
  const BASE_CORE_KB = { esp32: 1120, esp32s3: 1160, esp32c3: 1060, esp32c6: 1140, esp32p4: 1180 };
  let boardId = DATA.initialBoardId;
  let profile = 'default';
  let enabled = new Set(DATA.initialEnabled);

  const boardSel = document.getElementById('boardSel');
  DATA.boards.forEach(b => {
    const o = document.createElement('option');
    o.value = b.boardId;
    o.textContent = b.boardName + ' (' + b.chip + ' · ' + b.flashMb + 'MB/' + b.psramMb + 'MB PSRAM)';
    if (b.boardId === boardId) o.selected = true;
    boardSel.appendChild(o);
  });

  const profileSel = document.getElementById('profileSel');
  Object.entries(DATA.profiles).forEach(([id, p]) => {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = p.title;
    profileSel.appendChild(o);
  });

  function currentBoard() { return DATA.boards.find(b => b.boardId === boardId) || DATA.boards[0]; }

  function render() {
    const b = currentBoard();
    const limit = b.ota0SizeBytes - 32768;
    const baseKb = BASE_CORE_KB[b.chip] || 1140;
    let modKb = 0;
    DATA.modules.forEach(m => { if (enabled.has(m.id)) modKb += m.estFlashKb; });
    const estBytes = (baseKb + modKb) * 1024;
    const pct = Math.min(100, Math.round((estBytes / limit) * 100));
    const over = estBytes > limit;
    document.getElementById('budgetLabel').textContent =
      'Estimated ota_0: ' + Math.round(estBytes / 1024) + ' KiB / ' + Math.round(limit / 1024) + ' KiB (' + pct + '%)';
    document.getElementById('budgetDetail').textContent =
      'Protected Core (' + baseKb + ' KiB) + ' + enabled.size + ' modules (' + modKb + ' KiB) · Recovery ota_1 <= 736 KiB';
    const fill = document.getElementById('budgetFill');
    fill.style.width = pct + '%';
    fill.style.background = over ? '#EF4444' : (pct > 85 ? '#F59E0B' : '#10B981');

    const root = document.getElementById('modulesRoot');
    root.innerHTML = '';
    const cats = ['ui_media', 'web_net', 'wireless', 'storage_sensors', 'wired_industrial', 'coproc_ai'];
    const compat = DATA.compatMap[b.boardId] || {};
    for (const cat of cats) {
      const items = DATA.modules.filter(m => m.category === cat);
      const h = document.createElement('div');
      h.className = 'cat';
      h.textContent = cat.replace('_', ' / ');
      root.appendChild(h);
      const grid = document.createElement('div');
      grid.className = 'grid';
      for (const m of items) {
        const c = compat[m.id] || { ok: true };
        const card = document.createElement('label');
        card.className = 'mod' + (c.ok ? '' : ' disabled');
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = c.ok && enabled.has(m.id);
        chk.disabled = !c.ok;
        chk.onchange = () => {
          if (chk.checked) {
            enabled.add(m.id);
            (m.dependsOn || []).forEach(dep => enabled.add(dep));
          } else {
            enabled.delete(m.id);
          }
          render();
        };
        const txt = document.createElement('div');
        txt.innerHTML =
          '<div class="mod-title">' + m.title + ' <span class="sub">(~' + m.estFlashKb + ' KiB)</span></div>' +
          '<div class="sub">' + (c.ok ? m.description : ('Locked: ' + c.reason)) + '</div>';
        card.appendChild(chk);
        card.appendChild(txt);
        grid.appendChild(card);
      }
      root.appendChild(grid);
    }
  }

  boardSel.onchange = () => {
    boardId = boardSel.value;
    enabled = new Set((DATA.profileMap[boardId] && DATA.profileMap[boardId][profile]) || []);
    render();
  };
  profileSel.onchange = () => {
    profile = profileSel.value;
    enabled = new Set((DATA.profileMap[boardId] && DATA.profileMap[boardId][profile]) || []);
    render();
  };

  function post(type) {
    vscode.postMessage({
      type,
      boardId,
      profile,
      enabledModules: Array.from(enabled),
      securityProfile: document.getElementById('secSel').value,
      usbMode: document.getElementById('usbSel').value,
      debugSanitizers: document.getElementById('sanChk').checked
    });
  }
  document.getElementById('buildDockerBtn').onclick = () => post('buildDocker');
  document.getElementById('buildLocalBtn').onclick = () => post('buildLocal');
  document.getElementById('buildCloudBtn').onclick = () => post('buildCloud');
  document.getElementById('saveBtn').onclick = () => post('saveConfig');
  document.getElementById('otaBtn').onclick = () => post('pushOta');
  render();
</script>
</body>
</html>`;
  }
}
