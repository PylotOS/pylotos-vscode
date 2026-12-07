import * as fs from "node:fs";
import * as path from "node:path";
import type { EspChip } from "../types";

export function detectFirmwareRepoPath(workspaceRoots: string[], configuredPath = ""): string | undefined {
  const candidates = [configuredPath, ...workspaceRoots].filter(Boolean);
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "tools", "build.py")) &&
      fs.existsSync(path.join(dir, "cmodules", "hal", "mod_hal.c"))
    ) {
      return dir;
    }
  }
  return undefined;
}

export function detectSdkRepoPath(workspaceRoots: string[], configuredPath = ""): string | undefined {
  const candidates = [configuredPath, ...workspaceRoots].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "src", "hal.pyi"))) return dir;
    if (fs.existsSync(path.join(dir, "libs", "pylotos-sdk", "src", "hal.pyi"))) {
      return path.join(dir, "libs", "pylotos-sdk");
    }
    const sibling = path.resolve(dir, "..", "pylotos-sdk");
    if (fs.existsSync(path.join(sibling, "src", "hal.pyi"))) return sibling;
  }
  return undefined;
}

/**
 * Extract program-counter hex addresses from ESP-IDF `Backtrace: 0x42...:0x3f...` or `PYLOT-CRASH|...`.
 */
export function parseBacktraceAddresses(text: string): string[] {
  const addrs: string[] = [];
  const seen = new Set<string>();
  const add = (hex: string) => {
    const norm = hex.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      addrs.push(norm);
    }
  };

  // Match PC:SP pairs in `Backtrace: 0x42001234:0x3fce1000 ...`
  const btPairRe = /(0x[0-9a-fA-F]{7,8}):0x[0-9a-fA-F]{7,8}/g;
  let m: RegExpExecArray | null;
  while ((m = btPairRe.exec(text)) !== null) {
    add(m[1]);
  }

  // Match PC=0x... in `PYLOT-CRASH|board=...|pc=0x4200...` or panic dump
  const pcRe = /\b(?:PC|pc|MEPC|mepc)\s*[:=]\s*(0x[0-9a-fA-F]{7,8})/g;
  while ((m = pcRe.exec(text)) !== null) {
    add(m[1]);
  }

  return addrs;
}

export function addr2lineBinaryForChip(chip: string): string {
  const c = chip.toLowerCase();
  if (c === "esp32c3" || c === "esp32c6" || c === "esp32p4") {
    return "riscv32-esp-elf-addr2line";
  }
  if (c === "esp32s3") {
    return "xtensa-esp32s3-elf-addr2line";
  }
  return "xtensa-esp32-elf-addr2line";
}

export function gdbBinaryForChip(chip: string): string {
  const c = chip.toLowerCase();
  if (c === "esp32c3" || c === "esp32c6" || c === "esp32p4") {
    return "riscv32-esp-elf-gdb";
  }
  if (c === "esp32s3") {
    return "xtensa-esp32s3-elf-gdb";
  }
  return "xtensa-esp32-elf-gdb";
}

export interface StubParityResult {
  module: string;
  cPath: string;
  pyiPath: string;
  missingInPyi: string[];
  extraInPyi: string[];
}

export function extractCExports(cSource: string): Set<string> {
  const tableMatch = /module_globals_table\[\]\s*=\s*\{([\s\S]*?)\};/.exec(cSource);
  const out = new Set<string>();
  if (!tableMatch) return out;
  const re = /\{\s*MP_ROM_QSTR\(MP_QSTR_([A-Za-z0-9_]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tableMatch[1])) !== null) {
    if (m[1] !== "__name__") out.add(m[1]);
  }
  return out;
}

export function extractPyiTopLevelSymbols(pyiSource: string): Set<string> {
  const out = new Set<string>();
  for (const line of pyiSource.split(/\r?\n/)) {
    const fnMatch = /^def\s+([A-Za-z0-9_]+)\s*\(/.exec(line);
    if (fnMatch) {
      out.add(fnMatch[1]);
      continue;
    }
    const varMatch = /^([A-Za-z0-9_]+)\s*:/.exec(line);
    if (varMatch) {
      out.add(varMatch[1]);
    }
  }
  return out;
}

export function checkCModuleStubParity(firmwareRepoPath: string, sdkSrcPath: string): StubParityResult[] {
  const pairs = [
    { module: "hal", cRel: "cmodules/hal/mod_hal.c", pyiRel: "hal.pyi" },
    { module: "sys_ota", cRel: "cmodules/sys_ota/mod_sys_ota.c", pyiRel: "sys_ota.pyi" },
    { module: "sys_web", cRel: "cmodules/sys_web/mod_sys_web.c", pyiRel: "sys_web.pyi" },
  ];

  const results: StubParityResult[] = [];
  for (const pair of pairs) {
    const cPath = path.join(firmwareRepoPath, pair.cRel);
    const pyiPath = path.join(sdkSrcPath, pair.pyiRel);
    if (!fs.existsSync(cPath) || !fs.existsSync(pyiPath)) continue;
    const cExports = extractCExports(fs.readFileSync(cPath, "utf8"));
    const pyiSyms = extractPyiTopLevelSymbols(fs.readFileSync(pyiPath, "utf8"));
    const missingInPyi = Array.from(cExports).filter((s) => !pyiSyms.has(s)).sort();
    const extraInPyi = Array.from(pyiSyms).filter((s) => !cExports.has(s)).sort();
    results.push({ module: pair.module, cPath, pyiPath, missingInPyi, extraInPyi });
  }
  return results;
}

export interface BoardScaffoldOptions {
  boardId: string;
  boardName: string;
  vendor: string;
  chip: EspChip;
  flashMb: 4 | 8 | 16;
  psramMb: number;
}

export function generateBoardFiles(opts: BoardScaffoldOptions): Record<string, string> {
  const flashOffset = opts.chip === "esp32" ? "0x1000" : "0x0";
  const partTable = `partitions/partitions_${opts.flashMb}MiB_asym_ota.csv`;
  const chipUpper = opts.chip.toUpperCase();
  const chipMacro = opts.chip === "esp32" ? "esp32" : opts.chip;

  const boardJson = JSON.stringify(
    {
      board_id: opts.boardId,
      board_name: opts.boardName,
      vendor: opts.vendor,
      category: "custom",
      chip: opts.chip,
      flash_mb: opts.flashMb,
      psram_mb: opts.psramMb,
      partition_table: partTable,
      min_kernel_version: "0.1.0",
      flash_offset: flashOffset,
      radios: {
        wifi: { standard: opts.chip === "esp32c6" ? "802.11ax" : "802.11n", espnow: true },
        ble: { stack: "nimble", version: "5.0", coded_phy: opts.chip !== "esp32" },
      },
      expansion_ports: {},
      wired: { twai_native: true, rs485_uart_hw: true, rmii_emac: opts.chip === "esp32" },
    },
    null,
    2,
  ) + "\n";

  const boardConfigH = `/**
 * @file board_config.h
 * @brief Hardware pin definitions for ${opts.boardName} (${opts.boardId}).
 */
#pragma once

#define PYLOTOS_BOARD_NAME_STR "${opts.boardName}"
#define PYLOTOS_BOARD_ID_VAL   "${opts.boardId}"
#define BOARD_I2C0_SDA         (-1)
#define BOARD_I2C0_SCL         (-1)
`;

  const boardInitC = `/**
 * @file board_init.c
 * @brief Thin PylotOS board profile and HAL startup for ${opts.boardName}.
 */
#include "board_config.h"
#include "hal_board.h"

static const hal_board_desc_t s_board_desc = {
    .board_id = "${opts.boardId}",
    .board_name = "${opts.boardName}",
    .chip = "${opts.chip}",
    .hw_revision = "v1.0",
    .caps = HAL_CAP_WIFI | HAL_CAP_BLE${opts.psramMb > 0 ? " | HAL_CAP_PSRAM" : ""},
};

const hal_board_desc_t *hal_board_desc(void) {
    return &s_board_desc;
}

void hal_board_init(void) {
    /* Bind reusable drivers from drivers/ here */
}

void pylotos_board_startup(void) {
    hal_board_init();
}
`;

  const mpconfigH = `#define MICROPY_HW_BOARD_NAME "${opts.boardName}"
#define MICROPY_HW_MCU_NAME   "${chipUpper}"
#define PYLOTOS_BOARD_ID      "${opts.boardId}"

void pylotos_board_startup(void);
#define MICROPY_BOARD_STARTUP pylotos_board_startup
`;

  const mpconfigCmake = `set(IDF_TARGET ${chipMacro})
include(\${CMAKE_CURRENT_LIST_DIR}/../../boards/common/pylotos_common.cmake)
list(APPEND SDKCONFIG_DEFAULTS \${CMAKE_CURRENT_LIST_DIR}/sdkconfig.board)
list(APPEND MICROPY_SOURCE_BOARD \${CMAKE_CURRENT_LIST_DIR}/board_init.c)
`;

  const sdkconfigBoard = `CONFIG_ESPTOOLPY_FLASHSIZE_${opts.flashMb}MB=y
CONFIG_PARTITION_TABLE_CUSTOM=y
CONFIG_PARTITION_TABLE_CUSTOM_FILENAME="${partTable}"
${opts.psramMb > 0 ? "CONFIG_SPIRAM=y\n" : "CONFIG_SPIRAM=n\n"}`;

  return {
    "board.json": boardJson,
    "board_config.h": boardConfigH,
    "board_init.c": boardInitC,
    "mpconfigboard.h": mpconfigH,
    "mpconfigboard.cmake": mpconfigCmake,
    "sdkconfig.board": sdkconfigBoard,
  };
}

export function buildMcpBridgeConfig(
  firmwareRepoPath: string,
  deviceHosts: string[] = [],
  pythonCmd = "python3",
  pythonPrefixArgs: string[] = [],
): Record<string, unknown> {
  const env: Record<string, string> = {};
  if (deviceHosts.length > 0) {
    env.PYLOTOS_DEVICES = deviceHosts.join(",");
  }
  return {
    mcpServers: {
      pylotos: {
        command: pythonCmd,
        args: [...pythonPrefixArgs, "-m", "tools.mcp_bridge"],
        cwd: firmwareRepoPath,
        ...(Object.keys(env).length > 0 ? { env } : {}),
      },
    },
  };
}
