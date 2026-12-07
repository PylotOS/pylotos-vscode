import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveConfigTemplates } from "../src/appdev/appDeployer";
import {
  buildMcpBridgeConfig,
  checkCModuleStubParity,
  generateBoardFiles,
  parseBacktraceAddresses,
} from "../src/firmware/firmwareCore";

describe("firmwareCore & appDeployer helpers", () => {
  it("extracts PC hex addresses from ESP-IDF Backtrace and PYLOT-CRASH strings", () => {
    const bt = "Backtrace: 0x42001234:0x3fce1000 0x42005678:0x3fce1040\nPYLOT-CRASH|pc=0x42009abc";
    expect(parseBacktraceAddresses(bt)).toEqual(["0x42001234", "0x42005678", "0x42009abc"]);
  });

  it("generates all 6 valid board profile files for a new ESP32-S3 board", () => {
    const files = generateBoardFiles({
      boardId: "acme_dev_s3",
      boardName: "Acme Dev S3",
      vendor: "Acme",
      chip: "esp32s3",
      flashMb: 8,
      psramMb: 8,
    });
    expect(Object.keys(files).sort()).toEqual([
      "board.json",
      "board_config.h",
      "board_init.c",
      "mpconfigboard.cmake",
      "mpconfigboard.h",
      "sdkconfig.board",
    ]);
    const meta = JSON.parse(files["board.json"]) as Record<string, unknown>;
    expect(meta.flash_offset).toBe("0x0");
    expect(meta.partition_table).toBe("partitions/partitions_8MiB_asym_ota.csv");
  });

  it("resolves 3-layer app_config template variables and typed $int casts", () => {
    const resolved = resolveConfigTemplates(
      { node: "{{hostname}}", id: { $int: "{{index1}}" }, ip: "{{ip}}", board: "{{board_id}}" },
      { hostname: "pylot-1", ip: "192.168.1.42", boardId: "m5stack_dial", index1: 3 },
    );
    expect(resolved).toEqual({ node: "pylot-1", id: 3, ip: "192.168.1.42", board: "m5stack_dial" });
  });

  it("builds a valid .mcp.json entry for PylotOS LAN AI MCP Bridge", () => {
    const cfg = buildMcpBridgeConfig("/repo/pylotos", ["192.168.1.42:8266"]);
    expect(cfg).toEqual({
      mcpServers: {
        pylotos: {
          command: "python3",
          args: ["-m", "tools.mcp_bridge"],
          cwd: "/repo/pylotos",
          env: { PYLOTOS_DEVICES: "192.168.1.42:8266" },
        },
      },
    });
  });

  it("verifies 100% C-HAL <-> pylotos-sdk .pyi stub parity when sibling repos are present", () => {
    const fw = path.resolve(__dirname, "..", "..", "pylotos");
    const sdkSrc = path.resolve(__dirname, "..", "..", "pylotos-sdk", "src");
    if (!fs.existsSync(fw) || !fs.existsSync(sdkSrc)) return;
    const parity = checkCModuleStubParity(fw, sdkSrc);
    expect(parity.length).toBe(3);
    for (const r of parity) {
      expect(r.missingInPyi, `Missing in ${r.module}.pyi`).toEqual([]);
    }
  });
});
