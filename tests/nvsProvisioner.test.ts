import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildNvsPartition,
  NVS_PARTITION_SIZE,
  patchFullBinaryWithNvs,
} from "../src/transport/nvsProvisioner";

describe("nvsProvisioner", () => {
  it("generates a 24 KiB ESP-IDF NVS v2 partition and patches full binaries at 0x9000 - flashOffset", () => {
    const cfg = { wifi_ssid: "LabNet", wifi_pass: "secret123", ota_key: "key42" };
    const nvs = buildNvsPartition(cfg);
    expect(nvs.length).toBe(NVS_PARTITION_SIZE);
    expect(nvs.readUInt32LE(0)).toBe(0xfffffffe); // NVS_PAGE_ACTIVE
    expect(nvs[8]).toBe(0xfe); // NVS_VERSION_V2
    expect(nvs.toString("utf8")).toContain("LabNet");

    const dummyFull = Buffer.alloc(0x20000, 0xaa);
    const patchedS3 = patchFullBinaryWithNvs(dummyFull, cfg, 0x0);
    expect(patchedS3.subarray(0x9000, 0x9000 + NVS_PARTITION_SIZE).equals(nvs)).toBe(true);

    const patchedEsp32 = patchFullBinaryWithNvs(dummyFull, cfg, 0x1000);
    expect(patchedEsp32.subarray(0x8000, 0x8000 + NVS_PARTITION_SIZE).equals(nvs)).toBe(true);
  });

  it("matches PylotOS tools/provision.py byte-for-byte when firmware repo is present", () => {
    const provisionPy = path.resolve(__dirname, "..", "..", "pylotos", "tools", "provision.py");
    if (!fs.existsSync(provisionPy)) return;

    const cfg = { hostname: "pylot-test", wifi_ssid: "TestSSID", wifi_pass: "TestPass" };
    const tsNvs = buildNvsPartition(cfg);

    const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.dirname(provisionPy))})
import provision
raw = provision.generate_nvs_partition(json.dumps(${JSON.stringify(cfg)}, separators=(",", ":")))
sys.stdout.buffer.write(raw)
`;
    const pyNvs = execFileSync("python3", ["-c", pyCode]);
    expect(tsNvs.equals(pyNvs)).toBe(true);
  });
});
