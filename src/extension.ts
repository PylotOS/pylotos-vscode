import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { AppDeployer, buildPylotAppBundle } from "./appdev/appDeployer";
import { ConfigEditorPanel } from "./appdev/configEditorPanel";
import { MicroPythonDiagnosticsProvider } from "./appdev/micropythonDiagnostics";
import { configurePythonStubs } from "./appdev/stubManager";
import { BOARD_CATALOG, loadBoardsFromFirmwareRepo } from "./catalog/boards";
import { PylotDeviceDebugAdapterFactory } from "./debug/deviceDapAdapter";
import { ScreenMirrorPanel } from "./debug/screenMirrorPanel";
import { SimulatorDebugProvider } from "./debug/simDebugProvider";
import { TracebackLogStreamer } from "./debug/tracebackMapper";
import { DeviceManager } from "./deviceManager";
import { decodeCoredumpInteractive } from "./firmware/coredumpDecoder";
import { detectFirmwareRepoPath, detectSdkRepoPath } from "./firmware/firmwareCore";
import {
  configureMcpBridgeFile,
  runBoardPortingWizard,
  runQemuSmokeTest,
  runStubParityCheck,
} from "./firmware/firmwareTools";
import { startJtagDebugSession } from "./firmware/jtagGdbManager";
import { ModuleConfiguratorPanel } from "./firmware/moduleConfiguratorPanel";
import { HardwareInspectorPanel } from "./icd/hardwareInspectorPanel";
import { UsbSerialBridge } from "./transport/usbBridge";
import type { PylotDevice } from "./types";
import { commandExists } from "./utils/pythonResolver";
import { buildPythonTerminalLine } from "./utils/vscodePython";
import {
  AppsTreeProvider,
  DevicesTreeProvider,
  FirmwareTreeProvider,
  PylotTreeItem,
  StatusBarController,
  TemplatesTreeProvider,
} from "./views/sidebarViews";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const cfg = vscode.workspace.getConfiguration("pylotos");
  const firmwareRepoPath = detectFirmwareRepoPath(workspaceRoots, cfg.get<string>("firmwareRepoPath", ""));
  const sdkRepoPath = detectSdkRepoPath(workspaceRoots, cfg.get<string>("sdkRepoPath", ""));

  await vscode.commands.executeCommand("setContext", "pylotos.isFirmwareWorkspace", Boolean(firmwareRepoPath));

  const usbBridge = new UsbSerialBridge(context.extensionPath);
  const deviceManager = new DeviceManager(context, usbBridge);
  const deployer = new AppDeployer(deviceManager);
  const diagnostics = new MicroPythonDiagnosticsProvider();
  const simDebugProvider = new SimulatorDebugProvider(context.extensionPath);
  const logStreamer = new TracebackLogStreamer(deviceManager);

  const devicesTree = new DevicesTreeProvider(deviceManager);
  const appsTree = new AppsTreeProvider(deviceManager);
  const templatesTree = new TemplatesTreeProvider();
  const firmwareTree = new FirmwareTreeProvider();
  const statusBar = new StatusBarController(deviceManager);

  context.subscriptions.push(
    diagnostics,
    simDebugProvider,
    logStreamer,
    statusBar,
    vscode.window.registerTreeDataProvider("pylotos.devicesView", devicesTree),
    vscode.window.registerTreeDataProvider("pylotos.appsView", appsTree),
    vscode.window.registerTreeDataProvider("pylotos.templatesView", templatesTree),
    vscode.window.registerTreeDataProvider("pylotos.firmwareView", firmwareTree),
    vscode.debug.registerDebugConfigurationProvider("pylotos-sim", simDebugProvider),
    vscode.debug.registerDebugAdapterDescriptorFactory(
      "pylotos-device",
      new PylotDeviceDebugAdapterFactory(deviceManager, (dev, opts) => {
        if (opts.screenMirror) ScreenMirrorPanel.open(deviceManager, dev);
        if (opts.hwInspector) HardwareInspectorPanel.open(deviceManager, dev);
      }),
    ),
  );

  // Sync MicroPython diagnostics target chip & modules when active device changes
  deviceManager.onDidChange(() => {
    const dev = deviceManager.getActiveDevice();
    const targetBoardId = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    const board = BOARD_CATALOG.find((b) => b.boardId === (dev?.boardId || targetBoardId));
    diagnostics.updateTargetContext(dev?.chip || board?.chip, dev?.modules);
  });

  // Auto-configure bundled PEP 561 .pyi stubs for Open VSX (BasedPyright / Pyright / Pylance)
  if (cfg.get<boolean>("autoConfigureStubs", true)) {
    void configurePythonStubs(context.extensionPath, false);
  }

  const resolveDeviceArg = (arg?: PylotTreeItem | PylotDevice | string): PylotDevice | undefined => {
    if (arg instanceof PylotTreeItem) return arg.device;
    if (typeof arg === "string") return deviceManager.getDevices().find((d) => d.id === arg);
    if (arg && typeof arg === "object" && "host" in arg) return arg;
    return deviceManager.getActiveDevice();
  };

  const register = (cmd: string, fn: (...args: unknown[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand(cmd, fn));
  };

  register("pylotos.discoverDevices", async () => {
    const devs = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Discovering PylotOS LAN & USB devices..." },
      () => deviceManager.refresh(),
    );
    appsTree.refresh();
    vscode.window.showInformationMessage(
      `Found ${devs.length} LAN device(s) and ${deviceManager.getUsbPorts().length} USB serial port(s).`,
    );
  });

  register("pylotos.addDevice", async () => {
    const spec = await vscode.window.showInputBox({
      prompt: "Enter PylotOS device hostname or IP (e.g. pylotos-cardputer.local:8266 or 192.168.1.42)",
      placeHolder: "pylotos-cardputer.local:8266",
    });
    if (!spec) return;
    const dev = await deviceManager.addManualDevice(spec);
    vscode.window.showInformationMessage(
      dev.online ? `Connected to ${dev.boardName || dev.host} (${dev.version})` : `Added ${dev.host}:${dev.port} (currently offline)`,
    );
  });

  register("pylotos.selectActiveDevice", async (deviceId?: unknown) => {
    if (typeof deviceId === "string" && deviceId) {
      await deviceManager.setActiveDevice(deviceId);
      appsTree.refresh();
      return;
    }
    const devs = deviceManager.getDevices();
    if (devs.length === 0) {
      await vscode.commands.executeCommand("pylotos.discoverDevices");
      return;
    }
    const pick = await vscode.window.showQuickPick(
      devs.map((d) => ({
        label: `${d.online ? "$(radio-tower)" : "$(circle-slash)"} ${d.name || d.host}`,
        description: `${d.host}:${d.port} · ${d.boardId || d.chip || ""}`,
        id: d.id,
      })),
      { placeHolder: "Select Active PylotOS Device" },
    );
    if (pick) {
      await deviceManager.setActiveDevice(pick.id);
      appsTree.refresh();
    }
  });

  register("pylotos.setOtaKey", async (arg?: unknown) => {
    const dev = resolveDeviceArg(arg as PylotTreeItem | PylotDevice | undefined);
    if (!dev) {
      vscode.window.showErrorMessage("Select a PylotOS device first.");
      return;
    }
    const key = await vscode.window.showInputBox({
      prompt: `Enter OTA Key / Admin Password for ${dev.host} (leave empty to clear)`,
      password: true,
    });
    if (key === undefined) return;
    await deviceManager.setOtaKey(dev.id, key);
    vscode.window.showInformationMessage(
      key ? `Stored encrypted OTA Key for ${dev.host} in SecretStorage.` : `Cleared OTA Key for ${dev.host}.`,
    );
  });

  register("pylotos.identifyDevice", async (arg?: unknown) => {
    const dev = resolveDeviceArg(arg as PylotTreeItem | PylotDevice | undefined);
    const client = await deviceManager.getClient(dev);
    await client.identify();
  });

  register("pylotos.newApp", () => deployer.scaffoldNewApp());

  register("pylotos.deployAndRun", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage("Open a Python file to deploy.");
      return;
    }
    await editor.document.save();
    const res = await deployer.deployFile(editor.document.uri.fsPath, { run: true });
    logStreamer.start(res.device);
    appsTree.refresh();
    vscode.window.showInformationMessage(`Deployed & started ${res.appPath} on ${res.device.name || res.device.host}`);
  });

  register("pylotos.deployOnly", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    await editor.document.save();
    const res = await deployer.deployFile(editor.document.uri.fsPath, { run: false });
    appsTree.refresh();
    vscode.window.showInformationMessage(`Uploaded ${res.appPath} to ${res.device.name || res.device.host}`);
  });

  register("pylotos.toggleWatchDeploy", () => deployer.toggleWatchMode());

  register("pylotos.stopRunningApp", async () => {
    const client = await deviceManager.getClient();
    await client.stopApp();
    appsTree.refresh();
    vscode.window.showInformationMessage("Requested cooperative stop of running app.");
  });

  register("pylotos.rollbackApp", async () => {
    const editor = vscode.window.activeTextEditor;
    const defaultName = editor ? path.basename(editor.document.uri.fsPath, ".py") : "";
    const appName = await vscode.window.showInputBox({ prompt: "App name to roll back to .bak", value: defaultName });
    if (!appName) return;
    const client = await deviceManager.getClient();
    await client.rollbackApp(appName, true);
    vscode.window.showInformationMessage(`Rolled back '${appName}' to previous .bak backup.`);
  });

  register("pylotos.editAppConfig", (appArg?: unknown) => {
    const name =
      typeof appArg === "string"
        ? appArg
        : vscode.window.activeTextEditor
          ? path.basename(vscode.window.activeTextEditor.document.uri.fsPath, ".py")
          : "my_app";
    ConfigEditorPanel.open(deviceManager, name);
  });

  register("pylotos.packPylotApp", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage("Open a MicroPython app file to package.");
      return;
    }
    const base = path.basename(editor.document.uri.fsPath, ".py");
    const version = (await vscode.window.showInputBox({ prompt: "Bundle semantic version", value: "1.0.0" })) || "1.0.0";
    const { bundleJson, sha256, fileCount } = buildPylotAppBundle({
      id: base,
      name: base,
      version,
      sourcePath: editor.document.uri.fsPath,
    });
    const outPath = path.join(path.dirname(editor.document.uri.fsPath), `${base}-${version}.pylot-app`);
    fs.writeFileSync(outPath, bundleJson, "utf8");
    vscode.window.showInformationMessage(`Packaged ${fileCount} file(s) -> ${path.basename(outPath)} (sha256: ${sha256.slice(0, 12)}...)`);
  });

  register("pylotos.openScreenMirror", (arg?: unknown) => {
    ScreenMirrorPanel.open(deviceManager, resolveDeviceArg(arg as PylotTreeItem | PylotDevice | undefined));
  });

  register("pylotos.openHardwareInspector", (arg?: unknown) => {
    HardwareInspectorPanel.open(deviceManager, resolveDeviceArg(arg as PylotTreeItem | PylotDevice | undefined));
  });

  register("pylotos.debugOnDevice", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage("Open a MicroPython .py app file to start Remote ICD debugging.");
      return;
    }
    await editor.document.save();
    await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], {
      type: "pylotos-device",
      request: "launch",
      name: `PylotOS Remote ICD (${path.basename(editor.document.uri.fsPath)})`,
      program: editor.document.uri.fsPath,
      stopOnEntry: false,
      openScreenMirror: true,
    });
  });

  register("pylotos.runSimulator", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage("Open a MicroPython .py app file to preview in pylotos-sim.");
      return;
    }
    await editor.document.save();
    const board = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    await simDebugProvider.launchPreview(editor.document.uri.fsPath, board);
  });

  register("pylotos.debugSimulator", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage("Open a MicroPython .py app file to debug in pylotos-sim.");
      return;
    }
    await editor.document.save();
    const board = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], {
      type: "pylotos-sim",
      request: "launch",
      name: `PylotOS Sim Debug (${board})`,
      program: editor.document.uri.fsPath,
      board,
      theme: "dark",
    });
  });

  register("pylotos.selectTargetBoard", async () => {
    const boards = loadBoardsFromFirmwareRepo(firmwareRepoPath);
    const pick = await vscode.window.showQuickPick(
      boards.map((b) => ({
        label: b.boardName,
        description: `${b.boardId} · ${b.chip} · ${b.flashMb}MB Flash / ${b.psramMb}MB PSRAM`,
        boardId: b.boardId,
      })),
      { placeHolder: "Select Target PylotOS Board Profile (30+ Boards)" },
    );
    if (pick) {
      await vscode.workspace.getConfiguration("pylotos").update("targetBoard", pick.boardId, vscode.ConfigurationTarget.Workspace);
      statusBar.update();
    }
  });

  register("pylotos.openUsbTerminal", async (portArg?: unknown) => {
    let port = typeof portArg === "string" ? portArg : "";
    if (!port) {
      const ports = await usbBridge.listPorts();
      if (ports.length === 0) {
        vscode.window.showWarningMessage("No USB serial ports detected. Connect an ESP32 via USB-C and retry.");
        return;
      }
      const pick = await vscode.window.showQuickPick(
        ports.map((p) => ({ label: p.path, description: `${p.description} ${p.vid}:${p.pid}`.trim() })),
        { placeHolder: "Select ESP32 USB Serial Port (115200 baud pylot> TTY)" },
      );
      if (!pick) return;
      port = pick.label;
    }
    usbBridge.openInteractiveTerminal(port);
  });

  register("pylotos.streamDeviceLogs", () => logStreamer.start());
  register("pylotos.configureStubs", () => configurePythonStubs(context.extensionPath, true));

  // --- Firmware & Board Studio Commands ---
  register("pylotos.openModuleConfigurator", () => {
    const board = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    ModuleConfiguratorPanel.open(firmwareRepoPath, deviceManager, board);
  });

  register("pylotos.buildFirmware", async () => {
    if (!firmwareRepoPath) {
      vscode.window.showErrorMessage("Open the PylotOS/pylotos firmware repository first.");
      return;
    }
    const board = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    const hasIdf = Boolean(process.env.IDF_PATH);
    const hasDocker = commandExists("docker");
    const hasGh = commandExists("gh");

    let mode = "local";
    if (!hasIdf) {
      const choices: Array<{ label: string; description: string; id: string }> = [];
      if (hasDocker) {
        choices.push({
          label: "$(package) Docker Build (espressif/idf:v5.5.6)",
          description: "Local container build — zero ESP-IDF or GNU make required",
          id: "docker",
        });
      }
      choices.push({
        label: "$(cloud-upload) GitHub Actions Cloud Build (Recommended — Zero Local Install)",
        description: hasGh
          ? "Triggers custom-firmware.yml via gh CLI"
          : "Opens GitHub Actions Custom Firmware Builder in browser",
        id: "cloud",
      });
      if (!hasDocker) {
        choices.push({
          label: "$(package) Install Docker Desktop (for Local Container Builds)",
          description: "docker not found on PATH — opens Docker Desktop download page",
          id: "install-docker",
        });
      }
      choices.push({
        label: "$(terminal) Local Shell (tools/build.py)",
        description: "Requires activated ESP-IDF v5.5.6 + GNU make on PATH",
        id: "local",
      });
      const pick = await vscode.window.showQuickPick(choices, {
        placeHolder: `ESP-IDF v5.5.6 not detected locally — how should ${board} be built?`,
      });
      if (!pick) return;
      mode = pick.id;
    }

    if (mode === "install-docker") {
      await vscode.env.openExternal(vscode.Uri.parse("https://www.docker.com/products/docker-desktop/"));
      return;
    }
    if (mode === "cloud" && !hasGh) {
      await vscode.env.clipboard.writeText(board);
      await vscode.env.openExternal(
        vscode.Uri.parse("https://github.com/PylotOS/pylotos/actions/workflows/custom-firmware.yml"),
      );
      vscode.window.showInformationMessage(
        `Opened GitHub Actions Custom Firmware Builder! Board ID '${board}' copied to clipboard — click 'Run workflow'.`,
      );
      return;
    }

    const term = vscode.window.createTerminal({ name: `PylotOS Build (${board})`, cwd: firmwareRepoPath });
    term.show();
    if (mode === "docker") {
      const mountSrc = process.platform === "win32" ? '"${PWD}:/work"' : '"$PWD:/work"';
      term.sendText(
        `docker run --rm -v ${mountSrc} -w /work espressif/idf:v5.5.6 bash -lc "git config --global --add safe.directory '*' && python3 tools/build.py --board ${board}"`,
      );
    } else if (mode === "cloud") {
      term.sendText(`gh workflow run custom-firmware.yml -R PylotOS/pylotos -f board=${board} -f profile=default`);
    } else {
      term.sendText(buildPythonTerminalLine(["tools/build.py", "--board", board]));
    }
  });

  register("pylotos.triggerCloudBuild", () => {
    const board = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    ModuleConfiguratorPanel.open(firmwareRepoPath, deviceManager, board);
  });

  register("pylotos.flashUsbFirmware", async () => {
    const ports = await usbBridge.listPorts();
    const portPick = await vscode.window.showQuickPick(
      ports.map((p) => ({ label: p.path, description: p.description })),
      { placeHolder: "Select USB Serial Port for Flashing" },
    );
    if (!portPick) return;

    const pickedBin = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: "Select PylotOS *-full.bin Firmware Image",
      filters: { "Firmware Binary": ["bin"] },
    });
    if (!pickedBin || pickedBin.length === 0) return;

    const boardId = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    const board = loadBoardsFromFirmwareRepo(firmwareRepoPath).find((b) => b.boardId === boardId);
    const chip = board?.chip ?? "esp32s3";
    const flashOffset = board?.flashOffset ?? (chip === "esp32" ? "0x1000" : "0x0");

    const preConfig = await vscode.window.showQuickPick(
      [
        { label: "Flash as-is", id: "raw" },
        { label: "Pre-provision Wi-Fi & OTA Key into 24 KiB NVS v2 before flashing", id: "nvs" },
      ],
      { placeHolder: "Zero-Touch NVS v2 Wi-Fi Pre-Provisioning" },
    );
    if (!preConfig) return;

    let nvsConfig: Record<string, unknown> | undefined;
    if (preConfig.id === "nvs") {
      const ssid = await vscode.window.showInputBox({ prompt: "Primary Wi-Fi SSID" });
      const pass = await vscode.window.showInputBox({ prompt: "Wi-Fi Password", password: true });
      const otaKey = await vscode.window.showInputBox({ prompt: "Optional OTA Key (for headless / key-auth LAN ICD)", password: true });
      nvsConfig = {};
      if (ssid) nvsConfig.wifi_ssid = ssid;
      if (pass) nvsConfig.wifi_pass = pass;
      if (otaKey) nvsConfig.ota_key = otaKey;
    }

    await usbBridge.flashFullBinary({
      port: portPick.label,
      chip,
      flashOffset,
      binPath: pickedBin[0].fsPath,
      nvsConfig,
    });
  });

  register("pylotos.pushLanOta", () => {
    const board = vscode.workspace.getConfiguration("pylotos").get<string>("targetBoard", "m5stack_cardputer_adv");
    return ModuleConfiguratorPanel.pushBuiltOta(firmwareRepoPath, board, deviceManager);
  });

  register("pylotos.decodeCoredump", () => decodeCoredumpInteractive(deviceManager, firmwareRepoPath));
  register("pylotos.startJtagDebug", () => startJtagDebugSession(firmwareRepoPath));
  register("pylotos.scaffoldBoard", () => runBoardPortingWizard(firmwareRepoPath));
  register("pylotos.runQemuSmoke", () => runQemuSmokeTest(firmwareRepoPath));
  register("pylotos.checkStubParity", () => runStubParityCheck(firmwareRepoPath, sdkRepoPath));
  register("pylotos.configureMcpBridge", () => configureMcpBridgeFile(firmwareRepoPath, deviceManager));

  // Silent initial discovery on startup
  void deviceManager.refresh();
}

export function deactivate(): void {
  // All resources cleaned up via context.subscriptions
}
