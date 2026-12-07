import * as vscode from "vscode";
import { discoverDevices, parseHostSpec, probeDeviceInfo } from "./transport/mdnsDiscovery";
import { PylotLanClient } from "./transport/lanClient";
import type { PylotDevice, UsbSerialPortInfo } from "./types";
import type { UsbSerialBridge } from "./transport/usbBridge";

export class DeviceManager {
  private devices: PylotDevice[] = [];
  private usbPorts: UsbSerialPortInfo[] = [];
  private activeDeviceId = "";
  private readonly clients = new Map<string, PylotLanClient>();
  private readonly changeEmitter = new vscode.EventEmitter<void>();

  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly usbBridge: UsbSerialBridge,
  ) {
    this.activeDeviceId = context.workspaceState.get<string>("pylotos.activeDeviceId", "");
  }

  getDevices(): PylotDevice[] {
    return this.devices;
  }

  getUsbPorts(): UsbSerialPortInfo[] {
    return this.usbPorts;
  }

  getActiveDevice(): PylotDevice | undefined {
    const exact = this.devices.find((d) => d.id === this.activeDeviceId);
    if (exact) return exact;
    const online = this.devices.find((d) => d.online);
    if (online) return online;
    return this.devices[0];
  }

  async setActiveDevice(deviceId: string): Promise<void> {
    this.activeDeviceId = deviceId;
    await this.context.workspaceState.update("pylotos.activeDeviceId", deviceId);
    this.changeEmitter.fire();
  }

  async refresh(): Promise<PylotDevice[]> {
    const cfg = vscode.workspace.getConfiguration("pylotos");
    const extraHosts = cfg.get<string[]>("devices", []);
    const timeoutMs = cfg.get<number>("mdnsTimeoutMs", 1200);

    const [lanDevs, serialPorts] = await Promise.all([
      discoverDevices({ timeoutMs, extraHosts, useMdns: true, probe: true }),
      this.usbBridge.listPorts(),
    ]);

    this.devices = lanDevs;
    this.usbPorts = serialPorts;
    if (!this.activeDeviceId && lanDevs.length > 0) {
      const first = lanDevs.find((d) => d.online) ?? lanDevs[0];
      this.activeDeviceId = first.id;
    }
    this.changeEmitter.fire();
    return this.devices;
  }

  async addManualDevice(spec: string): Promise<PylotDevice> {
    const { host, port, scheme } = parseHostSpec(spec);
    if (!host) throw new Error("Invalid device host");
    const cfg = vscode.workspace.getConfiguration("pylotos");
    const existing = cfg.get<string[]>("devices", []);
    const formatted = `${scheme === "https" ? "https://" : ""}${host}:${port}`;
    if (!existing.includes(formatted)) {
      await cfg.update("devices", [...existing, formatted], vscode.ConfigurationTarget.Global);
    }
    const dev: PylotDevice = {
      id: `${host}:${port}`,
      host,
      port,
      scheme,
      name: host,
      hostname: host,
      boardId: "",
      boardName: "",
      chip: "",
      version: "",
      otaSchema: "",
      authMode: "",
      source: "manual",
      online: false,
    };
    await probeDeviceInfo(dev, 2500);
    const idx = this.devices.findIndex((d) => d.id === dev.id);
    if (idx >= 0) this.devices[idx] = dev;
    else this.devices.push(dev);
    await this.setActiveDevice(dev.id);
    return dev;
  }

  async setOtaKey(deviceId: string, key: string): Promise<void> {
    const secretKey = `pylotos.otaKey.${deviceId}`;
    if (!key) {
      await this.context.secrets.delete(secretKey);
    } else {
      await this.context.secrets.store(secretKey, key);
    }
    const client = this.clients.get(deviceId);
    if (client) client.otaKey = key;
  }

  async getOtaKey(deviceId: string): Promise<string> {
    return (await this.context.secrets.get(`pylotos.otaKey.${deviceId}`)) ?? "";
  }

  async getClient(device?: PylotDevice): Promise<PylotLanClient> {
    const target = device ?? this.getActiveDevice();
    if (!target) {
      throw new Error("No PylotOS device selected. Run 'PylotOS: Discover LAN & USB Devices' or 'Add LAN Device Manually'.");
    }
    let client = this.clients.get(target.id);
    const otaKey = await this.getOtaKey(target.id);
    if (!client) {
      client = new PylotLanClient({
        host: target.host,
        port: target.port,
        scheme: target.scheme,
        otaKey,
        onConfirmPrompt: (host, scope) => {
          vscode.window.showInformationMessage(
            `PylotOS (${host}): Approve '${scope}' on the physical device screen (ConfirmDialog), or configure an OTA Key in SecretStorage.`,
          );
        },
      });
      this.clients.set(target.id, client);
    } else {
      client.otaKey = otaKey;
    }
    return client;
  }
}
