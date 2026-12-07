<p align="center">
  <img alt="PylotOS IDE Extension — MicroPython App, Remote ICD & Firmware Studio" src="media/banner.png" width="100%">
</p>

<p align="center">
  <a href="https://github.com/PylotOS/pylotos-vscode/actions/workflows/ci.yml"><img src="https://github.com/PylotOS/pylotos-vscode/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://open-vsx.org/extension/pylotos/pylotos-vscode"><img src="https://img.shields.io/badge/Open_VSX-pylotos.pylotos--vscode-38BDF8.svg" alt="Open VSX"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://pylotos.org/"><img src="https://img.shields.io/badge/PylotOS-pylotos.org-F59E0B.svg" alt="PylotOS"></a>
</p>

# PylotOS IDE Extension (`pylotos.pylotos-vscode`)

Official **Open VSX-first** IDE extension for **[PylotOS](https://github.com/PylotOS/pylotos)** and **[PylotOS Developer SDK](https://github.com/PylotOS/pylotos-sdk)**. Ships as a universal, platform-independent `.vsix` package with **zero proprietary dependencies** — runs seamlessly across **VSCodium, Cursor, Windsurf, Antigravity, Eclipse Theia, Code-Server, Gitpod, and VS Code**.

---

## Key Features

### 1. MicroPython Application Development & Hybrid Debugging
- **Zero-Setup PEP 561 IntelliSense:** Bundled `.pyi` stubs (`hal`, `sys_ota`, `sys_web`, `pylotos.*`, `pylotos.ui`, `pylotos.icd`) automatically registered with BasedPyright, Pyright, and Pylance.
- **MicroPython & `HAL_CAP_*` Linter:** Flags CPython-only idioms (`from __future__ import annotations`, `os.path`, `.removeprefix()`, `.splitlines()`, `"latin-1"`) with Quick Fixes, plus warns when code uses a HAL subsystem missing from the active device's compiled firmware modules.
- **30-Board Simulator Debugging (`F5` / `type: "pylotos-sim"`):** Full `debugpy` breakpoint stepping with an embedded live HTML5 Canvas + responsive Web Dashboard Webview.
- **Remote On-Device MicroPython ICD (`F5` / `type: "pylotos-device"`):** Native VS Code Debug Adapter talking to PylotOS `:8266/api/icd/*` (or USB `pylot> icd`) with cooperative breakpoints, conditional breakpoints, logpoints, Step Over/Into/Out, `Locals` / `UI State` / `Globals` / `Live Hardware` scopes, and interactive Debug Console `eval/exec` — without freezing Wi-Fi or the hardware watchdog.
- **Live Physical LCD Mirror & Traceback Mapper:** Real-time `@@PYFB` RLE-565 Canvas mirroring with remote key injection, PNG screenshots, live `pylotos.ui` JSON inspector, clickable `/apps/<file>.py` traceback navigation, and 5s `.bak` crash-rollback alerts.
- **Atomic Deploy, Watch Mode, 3-Layer Configs & `.pylot-app` Packaging:** SHA-256 verified hot-deploy over LAN (`:8266`) with `SecretStorage`-backed `ota_key` challenge-response authentication (or physical `ConfirmDialog` approval).

### 2. Live Physical Hardware ICD Inspector
- **Non-Intrusive GPIO & ADC Matrix:** Live `HIGH`/`LOW` levels, `IN`/`OUT` directions, and `hal_pin_guard` ownership (`system` 🔒 vs `expansion` / `free`) read straight from SoC registers without detaching SPI/I2C/LCD peripherals, plus pin-guarded toggle & calibrated ADC millivolt reads.
- **I2C Register Debugger:** Bus scan with chip identification, live `16×16` (`0x00..0xFF`) hex register dump with changed-byte highlighting, register writes, and 9-clock bus recovery.
- **Power, Radios & FreeRTOS Tasks:** Live PMIC telemetry, memory fragmentation, IMU/RTC, CAN/RS-485/LoRa stats, and Core 0 / Core 1 FreeRTOS task stack watermarks.

### 3. Firmware & Board Developer Studio
- **Custom Firmware & Module Configurator:** Visual 33-module selector across all 30 boards with real-time `ota_0` size budget bar, local `tools/build.py` execution, GitHub Actions Cloud Build trigger (`custom-firmware.yml`), USB flashing with integrated 24 KiB NVS v2 Wi-Fi pre-provisioning, and LAN OTA Push with `409 module_drift` guard.
- **Remote C JTAG & Wi-Fi ELF CoreDump GDB:** Wireless `:8266/api/diag/coredump?raw=1` download + `addr2line` / `esp-coredump` GDB launcher, plus local or remote SSH/TCP `:3333` OpenOCD USB-JTAG C debugging (`eclipse-cdt.cdt-gdb-adapter` compatible).
- **Board Porting Wizard, QEMU Smoke Runner, C-HAL ↔ `.pyi` Parity Checker & AI MCP Bridge Setup.**

---

## Development & Packaging

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run package   # produces dist/pylotos-vscode.vsix
```

### Publishing to Open VSX (`open-vsx.org`)

Tagging a release (`git tag v0.1.0 && git push --tags`) triggers `.github/workflows/release.yml`, which packages the universal `.vsix`, attaches it to the GitHub Release, and publishes to Open VSX using the `OVSX_PAT` repository secret.
