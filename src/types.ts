export type EspChip = "esp32" | "esp32s3" | "esp32c3" | "esp32c6" | "esp32p4";

export interface BoardCatalogEntry {
  boardId: string;
  boardName: string;
  vendor: string;
  chip: EspChip;
  flashMb: number;
  psramMb: number;
  width: number;
  height: number;
  flashOffset: "0x0" | "0x1000";
  ota0SizeBytes: number;
  caps: string[];
}

export interface FirmwareModuleSpec {
  id: string;
  title: string;
  category: "ui_media" | "web_net" | "wireless" | "storage_sensors" | "wired_industrial" | "coproc_ai";
  description: string;
  estFlashKb: number;
  defaultPolicy: "all" | "xtensa" | "none";
  allowedChips?: EspChip[];
  minFlashMb?: number;
  minPsramMb?: number;
  dependsOn?: string[];
}

export interface PylotDevice {
  id: string;
  host: string;
  port: number;
  scheme: "http" | "https";
  name: string;
  hostname: string;
  boardId: string;
  boardName: string;
  chip: string;
  version: string;
  otaSchema: string;
  authMode: "key" | "confirm" | string;
  source: "mdns" | "config" | "env" | "settings" | "manual";
  online: boolean;
  modules?: string[];
  caps?: string[];
  info?: Record<string, unknown>;
}

export interface UsbSerialPortInfo {
  path: string;
  description: string;
  manufacturer: string;
  vid: string;
  pid: string;
  is_esp32: boolean;
}

export interface GpioPinSnapshot {
  pin: number;
  level: 0 | 1;
  out: 0 | 1;
  dir: "in" | "out";
  owner: "system" | "expansion" | "app" | "free";
  output_capable: boolean;
}

export interface HwSnapshot {
  ts_ms?: number;
  board: Record<string, unknown>;
  memory: Record<string, number>;
  power: Record<string, unknown>;
  pm_locks: Record<string, unknown>;
  bus: Record<string, unknown>;
  gpio: {
    max_gpio: number;
    pins: GpioPinSnapshot[];
    in_mask_lo?: number;
    in_mask_hi?: number;
  };
  input_matrix: number;
  tasks: Array<{
    name: string;
    state: string;
    prio: number;
    stack_hwm_bytes: number;
    core: number;
    runtime: number;
  }>;
  radios?: Record<string, unknown>;
  wired?: Record<string, unknown>;
  imu?: Record<string, unknown> | null;
  rtc?: Record<string, unknown> | null;
}

export interface IcdEvent {
  seq: number;
  ts_ms: number;
  type: "started" | "stopped" | "continued" | "logpoint" | "output" | "terminated";
  reason?: string;
  file?: string;
  line?: number;
  func?: string;
  depth?: number;
  text?: string;
  category?: string;
  app?: string;
}

export interface IcdStackFrame {
  id: number;
  name: string;
  file: string;
  line: number;
  column: number;
}

export interface IcdState {
  active: boolean;
  paused: boolean;
  app: string;
  file: string;
  line: number;
  func: string;
  stop_reason: string;
  mode: string;
  seq: number;
  events: IcdEvent[];
  stack: IcdStackFrame[];
}

export interface ModuleDriftPayload {
  error?: string;
  code?: string;
  missing_modules?: string[];
  added_modules?: string[];
  affected_apps?: string[];
}
