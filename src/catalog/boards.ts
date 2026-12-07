import * as fs from "node:fs";
import * as path from "node:path";
import type { BoardCatalogEntry, EspChip, FirmwareModuleSpec } from "../types";

export function ota0SizeForFlashMb(flashMb: number): number {
  if (flashMb >= 16) return 0x3e0000;
  if (flashMb >= 8) return 0x320000;
  return 0x220000;
}

export const BASE_CORE_KB_BY_CHIP: Record<string, number> = {
  esp32: 1120,
  esp32s3: 1160,
  esp32c3: 1060,
  esp32c6: 1140,
  esp32p4: 1180,
};

export const BOARD_CATALOG: BoardCatalogEntry[] = [
  { boardId: "m5stack_cardputer_adv", boardName: "M5Stack Cardputer ADV", vendor: "M5Stack", chip: "esp32s3", flashMb: 8, psramMb: 0, width: 240, height: 135, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["display", "keyboard", "sdcard", "battery", "imu", "audio", "wifi", "ble", "ir"] },
  { boardId: "m5stack_cardputer", boardName: "M5Stack Cardputer", vendor: "M5Stack", chip: "esp32s3", flashMb: 8, psramMb: 0, width: 240, height: 135, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["display", "keyboard", "sdcard", "battery", "audio", "wifi", "ble", "ir"] },
  { boardId: "m5stack_core2", boardName: "M5Stack Core2 (v1.0/v1.1)", vendor: "M5Stack", chip: "esp32", flashMb: 16, psramMb: 8, width: 320, height: 240, flashOffset: "0x1000", ota0SizeBytes: 0x3e0000, caps: ["display", "touch", "sdcard", "battery", "imu", "rtc", "audio", "psram", "wifi", "ble"] },
  { boardId: "m5stack_cores3", boardName: "M5Stack CoreS3", vendor: "M5Stack", chip: "esp32s3", flashMb: 16, psramMb: 8, width: 320, height: 240, flashOffset: "0x0", ota0SizeBytes: 0x3e0000, caps: ["display", "touch", "sdcard", "battery", "imu", "rtc", "audio", "psram", "wifi", "ble", "usb_otg"] },
  { boardId: "m5stack_core_basic", boardName: "M5Stack Core Basic", vendor: "M5Stack", chip: "esp32", flashMb: 16, psramMb: 0, width: 320, height: 240, flashOffset: "0x1000", ota0SizeBytes: 0x3e0000, caps: ["display", "sdcard", "audio", "wifi", "ble"] },
  { boardId: "m5stack_fire", boardName: "M5Stack Fire", vendor: "M5Stack", chip: "esp32", flashMb: 16, psramMb: 8, width: 320, height: 240, flashOffset: "0x1000", ota0SizeBytes: 0x3e0000, caps: ["display", "sdcard", "imu", "audio", "psram", "wifi", "ble"] },
  { boardId: "m5stack_stickc_plus2", boardName: "M5Stack StickC Plus2", vendor: "M5Stack", chip: "esp32", flashMb: 8, psramMb: 2, width: 135, height: 240, flashOffset: "0x1000", ota0SizeBytes: 0x320000, caps: ["display", "battery", "imu", "rtc", "audio", "psram", "wifi", "ble", "ir"] },
  { boardId: "m5stack_atoms3", boardName: "M5Stack AtomS3", vendor: "M5Stack", chip: "esp32s3", flashMb: 8, psramMb: 0, width: 128, height: 128, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["display", "imu", "wifi", "ble", "ir"] },
  { boardId: "m5stack_atoms3r", boardName: "M5Stack AtomS3R", vendor: "M5Stack", chip: "esp32s3", flashMb: 8, psramMb: 8, width: 128, height: 128, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["display", "imu", "psram", "wifi", "ble", "ir", "camera"] },
  { boardId: "m5stack_atom_lite", boardName: "M5Stack Atom Lite", vendor: "M5Stack", chip: "esp32", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x1000", ota0SizeBytes: 0x220000, caps: ["wifi", "ble", "ir"] },
  { boardId: "m5stack_dial", boardName: "M5Stack Dial", vendor: "M5Stack", chip: "esp32s3", flashMb: 8, psramMb: 0, width: 240, height: 240, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["display", "touch", "rtc", "audio", "wifi", "ble", "nfc"] },
  { boardId: "m5stack_nanoc6", boardName: "M5Stack NanoC6", vendor: "M5Stack", chip: "esp32c6", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["wifi", "ble", "ir", "ieee802154"] },
  { boardId: "m5stack_stamp_c3", boardName: "M5Stack Stamp C3", vendor: "M5Stack", chip: "esp32c3", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["wifi", "ble"] },
  { boardId: "lilygo_t_deck", boardName: "LilyGO T-Deck", vendor: "LilyGO", chip: "esp32s3", flashMb: 16, psramMb: 8, width: 320, height: 240, flashOffset: "0x0", ota0SizeBytes: 0x3e0000, caps: ["display", "touch", "keyboard", "sdcard", "battery", "audio", "psram", "wifi", "ble", "lora"] },
  { boardId: "lilygo_t_embed", boardName: "LilyGO T-Embed", vendor: "LilyGO", chip: "esp32s3", flashMb: 16, psramMb: 8, width: 320, height: 170, flashOffset: "0x0", ota0SizeBytes: 0x3e0000, caps: ["display", "sdcard", "audio", "psram", "wifi", "ble"] },
  { boardId: "cyd_esp32_2432s028", boardName: "Sunton CYD (ESP32-2432S028)", vendor: "Sunton", chip: "esp32", flashMb: 4, psramMb: 0, width: 320, height: 240, flashOffset: "0x1000", ota0SizeBytes: 0x220000, caps: ["display", "touch", "sdcard", "wifi", "ble"] },
  { boardId: "waveshare_esp32s3_touch_lcd_2", boardName: "Waveshare ESP32-S3 Touch LCD 2", vendor: "Waveshare", chip: "esp32s3", flashMb: 16, psramMb: 8, width: 320, height: 240, flashOffset: "0x0", ota0SizeBytes: 0x3e0000, caps: ["display", "touch", "sdcard", "imu", "psram", "wifi", "ble"] },
  { boardId: "waveshare_esp32c6_lcd_147", boardName: "Waveshare ESP32-C6 LCD 1.47", vendor: "Waveshare", chip: "esp32c6", flashMb: 4, psramMb: 0, width: 320, height: 172, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["display", "sdcard", "wifi", "ble", "ieee802154"] },
  { boardId: "waveshare_esp32s3_zero", boardName: "Waveshare ESP32-S3 Zero", vendor: "Waveshare", chip: "esp32s3", flashMb: 4, psramMb: 2, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["psram", "wifi", "ble"] },
  { boardId: "waveshare_esp32c6_zero", boardName: "Waveshare ESP32-C6 Zero", vendor: "Waveshare", chip: "esp32c6", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["wifi", "ble", "ieee802154"] },
  { boardId: "adafruit_feather_esp32s3_tft", boardName: "Adafruit Feather ESP32-S3 TFT", vendor: "Adafruit", chip: "esp32s3", flashMb: 4, psramMb: 2, width: 240, height: 135, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["display", "battery", "psram", "wifi", "ble"] },
  { boardId: "heltec_wifi_lora_32_v3", boardName: "Heltec WiFi LoRa 32 V3", vendor: "Heltec", chip: "esp32s3", flashMb: 8, psramMb: 0, width: 128, height: 64, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["display", "battery", "wifi", "ble", "lora"] },
  { boardId: "generic_esp32c3_oled_042", boardName: "Generic ESP32-C3 0.42 OLED", vendor: "Generic", chip: "esp32c3", flashMb: 4, psramMb: 0, width: 72, height: 40, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["display", "wifi", "ble"] },
  { boardId: "generic_esp32", boardName: "Generic ESP32 DevKitC", vendor: "Generic", chip: "esp32", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x1000", ota0SizeBytes: 0x220000, caps: ["wifi", "ble"] },
  { boardId: "generic_esp32s3", boardName: "Generic ESP32-S3 DevKitC", vendor: "Generic", chip: "esp32s3", flashMb: 8, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["wifi", "ble"] },
  { boardId: "generic_esp32c3", boardName: "Generic ESP32-C3 SuperMini", vendor: "Generic", chip: "esp32c3", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["wifi", "ble"] },
  { boardId: "generic_esp32c6", boardName: "Generic ESP32-C6 DevKit", vendor: "Generic", chip: "esp32c6", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["wifi", "ble", "ieee802154"] },
  { boardId: "seeed_xiao_esp32c3", boardName: "Seeed XIAO ESP32-C3", vendor: "Seeed Studio", chip: "esp32c3", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["wifi", "ble"] },
  { boardId: "seeed_xiao_esp32s3", boardName: "Seeed XIAO ESP32-S3", vendor: "Seeed Studio", chip: "esp32s3", flashMb: 8, psramMb: 8, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x320000, caps: ["psram", "wifi", "ble", "camera"] },
  { boardId: "seeed_xiao_esp32c6", boardName: "Seeed XIAO ESP32-C6", vendor: "Seeed Studio", chip: "esp32c6", flashMb: 4, psramMb: 0, width: 0, height: 0, flashOffset: "0x0", ota0SizeBytes: 0x220000, caps: ["wifi", "ble", "ieee802154"] },
];

export const FIRMWARE_MODULES: FirmwareModuleSpec[] = [
  { id: "display_ui", title: "Display & pylotos.ui", category: "ui_media", description: "SPI/I2C LCD/OLED DMA driver, boot splash, and frozen pylotos.ui toolkit", estFlashKb: 95, defaultPolicy: "all" },
  { id: "lvgl", title: "LVGL Graphics Engine", category: "ui_media", description: "Opt-in LVGL C-HAL profile (requires >= 4 MiB PSRAM + display_ui)", estFlashKb: 320, defaultPolicy: "none", minPsramMb: 4, dependsOn: ["display_ui"] },
  { id: "audio_stream", title: "Full-Duplex I2S Audio", category: "ui_media", description: "Core 0 DMA full-duplex I2S TX/RX audio subsystem", estFlashKb: 35, defaultPolicy: "xtensa" },
  { id: "camera", title: "Camera C-HAL Slot", category: "ui_media", description: "DVP/CSI camera HAL slot (ESP32 / ESP32-S3)", estFlashKb: 180, defaultPolicy: "none", allowedChips: ["esp32", "esp32s3"] },
  { id: "web_ui", title: "Web Dashboard (:80/:443)", category: "web_net", description: "Core 0 native C HTTP/HTTPS App Dashboard + ui_renderer.js", estFlashKb: 85, defaultPolicy: "all" },
  { id: "web_admin", title: "Web Control Center (:8080/:8443)", category: "web_net", description: "Core 0 native C Admin Web UI", estFlashKb: 95, defaultPolicy: "all" },
  { id: "acme", title: "ACME v2 Let's Encrypt TLS", category: "web_net", description: "Automatic HTTP-01 / DNS-01 TLS certificates", estFlashKb: 35, defaultPolicy: "all" },
  { id: "sshd", title: "Native C SSHv2 (:22)", category: "web_net", description: "Core 0 SSHv2 server with Ed25519/ECDSA auth", estFlashKb: 45, defaultPolicy: "all" },
  { id: "tui", title: "ANSI Admin TUI", category: "web_net", description: "Windowed terminal Admin TUI over USB/SSH", estFlashKb: 22, defaultPolicy: "all" },
  { id: "mdns", title: "mDNS (.local) Responder", category: "web_net", description: "Native espressif__mdns _pylotos._tcp responder", estFlashKb: 28, defaultPolicy: "all" },
  { id: "improv", title: "Improv Wi-Fi & Captive DNS", category: "web_net", description: "Improv Serial/BLE + first-boot Captive Portal DNS", estFlashKb: 18, defaultPolicy: "all" },
  { id: "git_sync", title: "Autonomous Git Auto-Pull", category: "web_net", description: "On-device HTTPS GitHub polling & rollback", estFlashKb: 16, defaultPolicy: "all" },
  { id: "icd", title: "Remote ICD & HW Inspector", category: "web_net", description: "Cooperative on-device MicroPython debugger & GPIO/I2C/task inspector", estFlashKb: 8, defaultPolicy: "all" },
  { id: "wireguard", title: "WireGuard VPN Tunnel", category: "web_net", description: "Opt-in WireGuard client tunnel", estFlashKb: 30, defaultPolicy: "none" },
  { id: "modem_ppp", title: "Cellular esp_modem PPP", category: "web_net", description: "LTE/NB-IoT PPPoS WAN driver", estFlashKb: 45, defaultPolicy: "none" },
  { id: "ble_dfu", title: "NimBLE BLE DFU OTA", category: "wireless", description: "Offline Bluetooth LE firmware update service", estFlashKb: 14, defaultPolicy: "all" },
  { id: "ir", title: "Hardware RMT v2 IR", category: "wireless", description: "NEC & raw pulse carrier infrared TX/RX", estFlashKb: 18, defaultPolicy: "all" },
  { id: "rf_sx1262", title: "LoRa SX1262 C HAL", category: "wireless", description: "Sub-GHz LoRa transceiver with EU868/US915 duty-cycle guard", estFlashKb: 22, defaultPolicy: "xtensa" },
  { id: "rf_cc1101", title: "CC1101 Sub-GHz C HAL", category: "wireless", description: "TI CC1101 FSK/OOK transceiver", estFlashKb: 14, defaultPolicy: "xtensa" },
  { id: "nfc", title: "13.56 MHz NFC / RFID", category: "wireless", description: "WS1850S / MFRC522 / PN532 NFC reader", estFlashKb: 16, defaultPolicy: "xtensa" },
  { id: "gnss", title: "GNSS NMEA / UBX Parser", category: "wireless", description: "Streaming GPS/GNSS fixed-point parser", estFlashKb: 10, defaultPolicy: "xtensa" },
  { id: "ieee802154", title: "IEEE 802.15.4 Radio (C6)", category: "wireless", description: "Native 802.15.4 / Thread / Zigbee radio (ESP32-C6 only)", estFlashKb: 65, defaultPolicy: "none", allowedChips: ["esp32c6"] },
  { id: "mqtt_ha", title: "Async MQTT + Home Assistant", category: "wireless", description: "MQTT 3.1.1 with HA Auto-Discovery helpers", estFlashKb: 15, defaultPolicy: "all" },
  { id: "sdcard", title: "microSD FAT32 & Recovery", category: "storage_sensors", description: "Mutex-safe sdspi/sdmmc /sd mount & offline recovery", estFlashKb: 35, defaultPolicy: "all" },
  { id: "sensors", title: "6-Axis IMU & Hardware RTC", category: "storage_sensors", description: "BMI270 / MPU6886 / QMI8658 IMU & BM8563 RTC", estFlashKb: 14, defaultPolicy: "all" },
  { id: "overlays", title: "Hardware Overlays & SDK", category: "storage_sensors", description: "Declarative JSON overlays + wireless/wired helpers", estFlashKb: 12, defaultPolicy: "all" },
  { id: "rs485", title: "RS-485 DE/RE UART", category: "wired_industrial", description: "Half-duplex RS-485 / DMX512 driver", estFlashKb: 12, defaultPolicy: "xtensa" },
  { id: "modbus", title: "Modbus RTU / TCP", category: "wired_industrial", description: "Industrial Modbus RTU CRC-16 & TCP MBAP stack", estFlashKb: 12, defaultPolicy: "all" },
  { id: "can", title: "CAN 2.0A/B (TWAI) Bus", category: "wired_industrial", description: "ESP-IDF TWAI CAN bus C HAL driver", estFlashKb: 24, defaultPolicy: "none" },
  { id: "eth_w5500", title: "W5500 SPI Ethernet", category: "wired_industrial", description: "WIZnet W5500 SPI MAC/PHY + failover", estFlashKb: 38, defaultPolicy: "none" },
  { id: "eth_rmii", title: "ESP32 RMII Ethernet", category: "wired_industrial", description: "Classic ESP32 EMAC RMII Ethernet (ESP32 only)", estFlashKb: 36, defaultPolicy: "none", allowedChips: ["esp32"] },
  { id: "ulp", title: "ULP-RISC-V / LP-Core", category: "coproc_ai", description: "Ultra-low-power coprocessor loader (ESP32-S3 / C6)", estFlashKb: 28, defaultPolicy: "none", allowedChips: ["esp32s3", "esp32c6"] },
  { id: "edge_ai", title: "Edge AI / INT8 SIMD", category: "coproc_ai", description: "ESP32-S3 ulab / ESP-NN / ESP-DL / ESP-SR (>= 8 MiB Flash)", estFlashKb: 240, defaultPolicy: "none", allowedChips: ["esp32s3"], minFlashMb: 8 },
];

export const FIRMWARE_PROFILES: Record<string, { title: string; description: string; modules: string[] | null }> = {
  default: { title: "Default (Official Release)", description: "Standard PylotOS module set per SoC.", modules: null },
  minimal: { title: "Minimal Core + mDNS", description: "Ultra-lean 4 MiB / headless build (requires ota_key in NVS).", modules: ["mdns"] },
  vision_camera: { title: "Vision / Camera", description: "Camera + Display + Web UI + microSD + mDNS + Improv.", modules: ["camera", "display_ui", "web_ui", "sdcard", "mdns", "improv"] },
  headless_iot: { title: "Headless IoT Gateway", description: "mDNS + MQTT/HA + Modbus + Sensors + Overlays + SSHd + Improv + ICD.", modules: ["mdns", "mqtt_ha", "modbus", "sensors", "overlays", "sshd", "improv", "icd"] },
  industrial: { title: "Industrial Fieldbus", description: "CAN + RS-485 + Modbus + W5500 + MQTT + SSHd + Web Admin + TUI + Overlays + mDNS.", modules: ["can", "rs485", "modbus", "eth_w5500", "mqtt_ha", "sshd", "web_admin", "tui", "overlays", "mdns"] },
  full: { title: "Full Compatible Suite", description: "All modules compatible with target board SoC/Flash/PSRAM.", modules: null },
};

export function isModuleCompatible(mod: FirmwareModuleSpec, board: BoardCatalogEntry): { ok: boolean; reason?: string } {
  if (mod.allowedChips && mod.allowedChips.length > 0 && !mod.allowedChips.includes(board.chip)) {
    return { ok: false, reason: `Requires ${mod.allowedChips.join("/")}` };
  }
  if (mod.minFlashMb && board.flashMb < mod.minFlashMb) {
    return { ok: false, reason: `Requires >= ${mod.minFlashMb} MiB Flash` };
  }
  if (mod.minPsramMb && board.psramMb < mod.minPsramMb) {
    return { ok: false, reason: `Requires >= ${mod.minPsramMb} MiB PSRAM` };
  }
  return { ok: true };
}

export function resolveProfileModules(board: BoardCatalogEntry, profile: string): string[] {
  const isXtensa = board.chip === "esp32" || board.chip === "esp32s3";
  if (profile === "default") {
    return FIRMWARE_MODULES.filter((m) => {
      if (!isModuleCompatible(m, board).ok) return false;
      if (m.defaultPolicy === "all") return true;
      if (m.defaultPolicy === "xtensa") return isXtensa;
      return false;
    }).map((m) => m.id);
  }
  if (profile === "full") {
    return FIRMWARE_MODULES.filter((m) => isModuleCompatible(m, board).ok).map((m) => m.id);
  }
  const spec = FIRMWARE_PROFILES[profile];
  if (!spec || !spec.modules) return resolveProfileModules(board, "default");
  return spec.modules.filter((id) => {
    const m = FIRMWARE_MODULES.find((x) => x.id === id);
    return m ? isModuleCompatible(m, board).ok : false;
  });
}

export function estimateOtaBytes(board: BoardCatalogEntry, enabledModules: string[]): number {
  const baseKb = BASE_CORE_KB_BY_CHIP[board.chip] ?? 1140;
  const modKb = enabledModules.reduce((acc, id) => {
    const m = FIRMWARE_MODULES.find((x) => x.id === id);
    return acc + (m ? m.estFlashKb : 0);
  }, 0);
  return (baseKb + modKb) * 1024;
}

export function loadBoardsFromFirmwareRepo(firmwareRepoPath?: string): BoardCatalogEntry[] {
  const map = new Map<string, BoardCatalogEntry>();
  for (const b of BOARD_CATALOG) map.set(b.boardId, b);

  if (!firmwareRepoPath) return Array.from(map.values());
  const boardsDir = path.join(firmwareRepoPath, "boards");
  if (!fs.existsSync(boardsDir)) return Array.from(map.values());

  for (const entry of fs.readdirSync(boardsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const jsonPath = path.join(boardsDir, entry.name, "board.json");
    if (!fs.existsSync(jsonPath)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as Record<string, unknown>;
      const boardId = String(raw.board_id ?? entry.name);
      const existing = map.get(boardId);
      const chip = String(raw.chip ?? existing?.chip ?? "esp32s3") as EspChip;
      const flashMb = Number(raw.flash_mb ?? existing?.flashMb ?? 4);
      const psramMb = Number(raw.psram_mb ?? existing?.psramMb ?? 0);
      map.set(boardId, {
        boardId,
        boardName: String(raw.board_name ?? existing?.boardName ?? boardId),
        vendor: String(raw.vendor ?? existing?.vendor ?? "Custom"),
        chip,
        flashMb,
        psramMb,
        width: existing?.width ?? 0,
        height: existing?.height ?? 0,
        flashOffset: (String(raw.flash_offset ?? (chip === "esp32" ? "0x1000" : "0x0")) as "0x0" | "0x1000"),
        ota0SizeBytes: ota0SizeForFlashMb(flashMb),
        caps: existing?.caps ?? ["wifi", "ble"],
      });
    } catch {
      // Ignore malformed board.json during scan
    }
  }
  return Array.from(map.values()).sort((a, b) => a.boardId.localeCompare(b.boardId));
}
