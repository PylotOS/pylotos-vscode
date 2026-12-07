import * as vscode from "vscode";
import type { DeviceManager } from "../deviceManager";
import type { PylotDevice } from "../types";

export class PylotTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    public readonly device?: PylotDevice,
    public readonly appName?: string,
  ) {
    super(label, collapsibleState);
  }
}

export class DevicesTreeProvider implements vscode.TreeDataProvider<PylotTreeItem> {
  private readonly emitter = new vscode.EventEmitter<PylotTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly deviceManager: DeviceManager) {
    deviceManager.onDidChange(() => this.emitter.fire());
  }

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: PylotTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: PylotTreeItem): PylotTreeItem[] {
    if (element) return [];
    const active = this.deviceManager.getActiveDevice();
    const items: PylotTreeItem[] = [];

    for (const dev of this.deviceManager.getDevices()) {
      const isAct = active?.id === dev.id;
      const label = `${isAct ? "★ " : ""}${dev.name || dev.host}`;
      const item = new PylotTreeItem(label, vscode.TreeItemCollapsibleState.None, dev);
      item.contextValue = "pylotosDevice";
      item.description = dev.online
        ? `${dev.boardId || dev.chip || "online"} · ${dev.version || "v?"}`
        : `offline (${dev.host}:${dev.port})`;
      item.tooltip = `${dev.boardName || dev.boardId}\n${dev.scheme}://${dev.host}:${dev.port}\nOTA: ${dev.otaSchema || "asym-v1"} | Auth: ${dev.authMode || "confirm"}`;
      item.iconPath = new vscode.ThemeIcon(
        dev.online ? "radio-tower" : "circle-slash",
        dev.online ? new vscode.ThemeColor("charts.green") : new vscode.ThemeColor("charts.red"),
      );
      item.command = {
        command: "pylotos.selectActiveDevice",
        title: "Select Active Device",
        arguments: [dev.id],
      };
      items.push(item);
    }

    for (const port of this.deviceManager.getUsbPorts()) {
      const item = new PylotTreeItem(`USB: ${port.path}`);
      item.description = port.description || (port.is_esp32 ? "ESP32 USB-CDC" : "Serial");
      item.iconPath = new vscode.ThemeIcon("plug");
      item.command = {
        command: "pylotos.openUsbTerminal",
        title: "Open USB TTY",
        arguments: [port.path],
      };
      items.push(item);
    }

    if (items.length === 0) {
      const empty = new PylotTreeItem("Click Refresh to discover LAN/USB PylotOS devices...");
      empty.iconPath = new vscode.ThemeIcon("search");
      empty.command = { command: "pylotos.discoverDevices", title: "Discover Devices" };
      items.push(empty);
    }
    return items;
  }
}

export class AppsTreeProvider implements vscode.TreeDataProvider<PylotTreeItem> {
  private readonly emitter = new vscode.EventEmitter<PylotTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly deviceManager: DeviceManager) {
    deviceManager.onDidChange(() => this.emitter.fire());
  }

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: PylotTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: PylotTreeItem): Promise<PylotTreeItem[]> {
    if (element) return [];
    const dev = this.deviceManager.getActiveDevice();
    if (!dev || !dev.online) {
      const hint = new PylotTreeItem("Select an online device to browse /apps");
      hint.iconPath = new vscode.ThemeIcon("info");
      return [hint];
    }
    try {
      const client = await this.deviceManager.getClient(dev);
      const list = await client.listApps();
      const apps = Array.isArray(list.apps) ? (list.apps as Array<Record<string, unknown>>) : [];
      if (apps.length === 0) {
        return [new PylotTreeItem("No apps installed in /apps/")];
      }
      return apps.map((a) => {
        const name = String(a.name ?? a.path ?? "app");
        const running = Boolean(a.running);
        const item = new PylotTreeItem(name, vscode.TreeItemCollapsibleState.None, dev, name);
        item.description = [
          running ? "RUNNING" : "",
          a.autostart ? "BOOT" : "",
          a.has_backup ? "BAK" : "",
        ]
          .filter(Boolean)
          .join(" · ");
        item.iconPath = new vscode.ThemeIcon(running ? "play-circle" : "file-code");
        item.command = {
          command: "pylotos.editAppConfig",
          title: "Edit App Config",
          arguments: [name],
        };
        return item;
      });
    } catch (err) {
      const errItem = new PylotTreeItem(`Could not load /apps: ${(err as Error).message}`);
      errItem.iconPath = new vscode.ThemeIcon("warning");
      return [errItem];
    }
  }
}

export class TemplatesTreeProvider implements vscode.TreeDataProvider<PylotTreeItem> {
  getTreeItem(element: PylotTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): PylotTreeItem[] {
    const entries: Array<{ label: string; desc: string; icon: string; cmd: string }> = [
      { label: "New MicroPython App Project", desc: "UI / Wireless / Service", icon: "new-file", cmd: "pylotos.newApp" },
      { label: "Preview in 30-Board Simulator", desc: "pylotos-sim HTML5 + Web UI", icon: "play", cmd: "pylotos.runSimulator" },
      { label: "Debug in Simulator (F5 / debugpy)", desc: "Breakpoints & Watch", icon: "debug-start", cmd: "pylotos.debugSimulator" },
      { label: "Remote ICD Debug on Physical Device", desc: "Live ESP32 Breakpoints", icon: "debug-alt", cmd: "pylotos.debugOnDevice" },
      { label: "Live Physical Hardware ICD Inspector", desc: "GPIO / I2C / Tasks", icon: "circuit-board", cmd: "pylotos.openHardwareInspector" },
      { label: "Live Physical LCD Mirror", desc: "RLE-565 Canvas + Keys", icon: "device-mobile", cmd: "pylotos.openScreenMirror" },
      { label: "Configure Python .pyi Stubs", desc: "BasedPyright / Pyright", icon: "symbol-interface", cmd: "pylotos.configureStubs" },
      { label: "Package .pylot-app Bundle", desc: "App Store v1", icon: "package", cmd: "pylotos.packPylotApp" },
      { label: "Update Extension to Latest (Nightly)", desc: "1-Click In-IDE Update", icon: "cloud-download", cmd: "pylotos.updateExtension" },
    ];
    return entries.map((e) => {
      const item = new PylotTreeItem(e.label);
      item.description = e.desc;
      item.iconPath = new vscode.ThemeIcon(e.icon);
      item.command = { command: e.cmd, title: e.label };
      return item;
    });
  }
}

export class FirmwareTreeProvider implements vscode.TreeDataProvider<PylotTreeItem> {
  getTreeItem(element: PylotTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): PylotTreeItem[] {
    const entries: Array<{ label: string; desc: string; icon: string; cmd: string }> = [
      { label: "Setup / Auto-Install Local Toolchain", desc: "ESP-IDF v5.5.6 + make/gcc / Docker", icon: "cloud-download", cmd: "pylotos.setupToolchain" },
      { label: "Custom Firmware & Module Configurator", desc: "33 Modules + ota_0 Meter", icon: "tools", cmd: "pylotos.openModuleConfigurator" },
      { label: "Build Firmware Locally", desc: "tools/build.py (ESP-IDF v5.5.6)", icon: "gear", cmd: "pylotos.buildFirmware" },
      { label: "Trigger GitHub Actions Cloud Build", desc: "custom-firmware.yml", icon: "cloud-upload", cmd: "pylotos.triggerCloudBuild" },
      { label: "Flash Firmware over USB (+ NVS v2 Wi-Fi)", desc: "esptool + 24 KiB NVS", icon: "zap", cmd: "pylotos.flashUsbFirmware" },
      { label: "Push Firmware via LAN OTA (:8266)", desc: "With 409 Drift Guard", icon: "broadcast", cmd: "pylotos.pushLanOta" },
      { label: "Decode Flash ELF CoreDump / Backtrace", desc: "addr2line + GDB", icon: "bug", cmd: "pylotos.decodeCoredump" },
      { label: "Start Remote / Local USB-JTAG C GDB", desc: "OpenOCD :3333 / SSH", icon: "remote", cmd: "pylotos.startJtagDebug" },
      { label: "New Board Porting Wizard", desc: "Generate boards/<id>/ (6 files)", icon: "extensions", cmd: "pylotos.scaffoldBoard" },
      { label: "Run ESP32-S3 QEMU Boot Smoke Test", desc: "tools/qemu_smoke.py", icon: "beaker", cmd: "pylotos.runQemuSmoke" },
      { label: "Check C-HAL <-> .pyi Stub Parity", desc: "mod_hal.c vs hal.pyi", icon: "checklist", cmd: "pylotos.checkStubParity" },
      { label: "Configure AI LAN MCP Bridge", desc: "Write .mcp.json", icon: "sparkle", cmd: "pylotos.configureMcpBridge" },
    ];
    return entries.map((e) => {
      const item = new PylotTreeItem(e.label);
      item.description = e.desc;
      item.iconPath = new vscode.ThemeIcon(e.icon);
      item.command = { command: e.cmd, title: e.label };
      return item;
    });
  }
}

export class StatusBarController implements vscode.Disposable {
  private readonly boardItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 102);
  private readonly deviceItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101);
  private readonly deployItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  private readonly icdItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);

  constructor(private readonly deviceManager: DeviceManager) {
    this.boardItem.command = "pylotos.selectTargetBoard";
    this.deviceItem.command = "pylotos.selectActiveDevice";
    this.deployItem.command = "pylotos.deployAndRun";
    this.deployItem.text = "$(rocket) Deploy";
    this.deployItem.tooltip = "PylotOS: Deploy & Run active MicroPython app";
    this.icdItem.command = "pylotos.openHardwareInspector";
    this.icdItem.text = "$(circuit-board) ICD";
    this.icdItem.tooltip = "PylotOS: Open Live Physical Hardware ICD Inspector";

    this.update();
    this.boardItem.show();
    this.deviceItem.show();
    this.deployItem.show();
    this.icdItem.show();
    deviceManager.onDidChange(() => this.update());
  }

  update(): void {
    const board = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    this.boardItem.text = `$(chip) ${board}`;
    this.boardItem.tooltip = "PylotOS Target Board Profile (click to switch across 30 boards)";

    const dev = this.deviceManager.getActiveDevice();
    if (dev) {
      this.deviceItem.text = `${dev.online ? "$(radio-tower)" : "$(circle-slash)"} ${dev.name || dev.host}`;
      this.deviceItem.tooltip = `Active PylotOS Device: ${dev.host}:${dev.port} (${dev.online ? "online" : "offline"})`;
    } else {
      this.deviceItem.text = "$(search) No Device";
      this.deviceItem.tooltip = "Click to select or discover a PylotOS device";
    }
  }

  dispose(): void {
    this.boardItem.dispose();
    this.deviceItem.dispose();
    this.deployItem.dispose();
    this.icdItem.dispose();
  }
}
