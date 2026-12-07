import { describe, expect, it } from "vitest";
import { analyzeMicroPythonSource } from "../src/appdev/micropythonLintCore";
import { parseMicroPythonTraceback } from "../src/debug/tracebackMapper";

describe("micropythonLintCore & tracebackMapper", () => {
  it("flags CPython-only idioms and missing device modules", () => {
    const code = [
      "from __future__ import annotations",
      "import os.path",
      "import hal",
      's = "abc".removeprefix("a")',
      'lines = s.splitlines()',
      'raw = b"hi".decode("latin-1")',
      "hal.ieee802154.open(15)",
      "hal.nfc.open()",
    ].join("\n");

    const findings = analyzeMicroPythonSource(code, {
      compiledModules: ["display_ui", "mdns"],
      boardChip: "esp32s3",
    });
    const codes = new Set(findings.map((f) => f.code));
    expect(codes.has("MPY001")).toBe(true);
    expect(codes.has("MPY002")).toBe(true);
    expect(codes.has("MPY005")).toBe(true);
    expect(codes.has("MPY006")).toBe(true);
    expect(codes.has("MPY008")).toBe(true);
    expect(codes.has("PYLOT_MOD_MISSING")).toBe(true);
    expect(codes.has("PYLOT_CHIP_CAP")).toBe(true);
  });

  it("parses MicroPython traceback lines cleanly", () => {
    const tb = `Traceback (most recent call last):
  File "/apps/thermostat.py", line 47, in _on_click
ZeroDivisionError: division by zero`;
    const frames = parseMicroPythonTraceback(tb);
    expect(frames).toEqual([{ devicePath: "/apps/thermostat.py", line: 47, funcName: "_on_click" }]);
  });
});
