# Changelog

## 0.1.0 — Initial Open VSX Release

- Universal Open VSX extension (`pylotos.pylotos-vscode`) with zero proprietary dependencies.
- Pure-TypeScript mDNS (`_pylotos._tcp.local.`), `:8266` LAN API client with `SecretStorage` challenge-response auth, `@@PYFB` RLE-565 framebuffer decoder, and 24 KiB ESP-IDF NVS v2 provisioner.
- Hybrid MicroPython debugging: 30-board `pylotos-sim` (`debugpy`) + on-device Remote ICD DAP (`pylotos-device`) with cooperative breakpoints, conditional breakpoints, logpoints, stepping, `ui.State` & live Hardware scopes, and Debug Console evaluation.
- Live Physical Hardware ICD Inspector Webview (non-intrusive GPIO/ADC matrix, `16×16` I2C register hex debugger, PMIC/radios/FreeRTOS tasks).
- Firmware & Board Studio: 33-module Custom Firmware Configurator (`ota_0` meter, local & GitHub Actions Cloud Build, LAN OTA `409 module_drift`), Flash ELF CoreDump / Backtrace decoder, local & remote SSH/TCP `:3333` OpenOCD USB-JTAG GDB launcher, 6-file Board Porting Wizard, QEMU smoke runner, C-HAL ↔ `.pyi` parity checker, and `.mcp.json` generator.
