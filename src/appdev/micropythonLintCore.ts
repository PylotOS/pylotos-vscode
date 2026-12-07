export interface LintFinding {
  line: number; // 0-indexed
  colStart: number;
  colEnd: number;
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  replacement?: string;
}

interface PatternRule {
  code: string;
  regex: RegExp;
  severity: "error" | "warning";
  message: string;
  replacement?: (match: RegExpExecArray) => string | undefined;
}

const COMPAT_RULES: PatternRule[] = [
  {
    code: "MPY001",
    regex: /^\s*from\s+__future__\s+import\s+annotations\b/gm,
    severity: "error",
    message: "MicroPython ESP32 does not support `from __future__ import annotations`.",
    replacement: () => "",
  },
  {
    code: "MPY002",
    regex: /\.removeprefix\(/g,
    severity: "error",
    message: "`str.removeprefix()` is not available in MicroPython; slice manually after `.startswith()`.",
  },
  {
    code: "MPY003",
    regex: /\.removesuffix\(/g,
    severity: "error",
    message: "`str.removesuffix()` is not available in MicroPython; slice manually after `.endswith()`.",
  },
  {
    code: "MPY004",
    regex: /\.isascii\(/g,
    severity: "error",
    message: "`str.isascii()` is not available in MicroPython.",
  },
  {
    code: "MPY005",
    regex: /\.splitlines\(/g,
    severity: "warning",
    message: "`str.splitlines()` is absent on MicroPython ESP32; use `.split(\"\\n\")`.",
    replacement: () => '.split("\\n")',
  },
  {
    code: "MPY006",
    regex: /\bos\.path\b/g,
    severity: "error",
    message: "`os.path` is not available in MicroPython; split paths on `/` or use `pylotos.app_store` helpers.",
  },
  {
    code: "MPY007",
    regex: /\bos\.makedirs\(/g,
    severity: "error",
    message: "`os.makedirs()` is not available in MicroPython; create directories segment by segment with `os.mkdir()`.",
  },
  {
    code: "MPY008",
    regex: /["']latin-1["']/g,
    severity: "error",
    message: '`"latin-1"` encoding is not supported in MicroPython; use `"utf-8"` with `"ignore"`.',
    replacement: () => '"utf-8"',
  },
];

const MODULE_USAGE_PATTERNS: Array<{ moduleId: string; regex: RegExp; label: string }> = [
  { moduleId: "rf_sx1262", regex: /\bhal\.rf\./g, label: "Sub-GHz Radio (`hal.rf`)" },
  { moduleId: "nfc", regex: /\bhal\.nfc\./g, label: "NFC (`hal.nfc`)" },
  { moduleId: "ir", regex: /\bhal\.ir\./g, label: "Infrared (`hal.ir`)" },
  { moduleId: "gnss", regex: /\bhal\.gnss\./g, label: "GNSS (`hal.gnss`)" },
  { moduleId: "ieee802154", regex: /\bhal\.ieee802154\./g, label: "IEEE 802.15.4 (`hal.ieee802154`, ESP32-C6 only)" },
  { moduleId: "can", regex: /\bhal\.can(\.|_init)/g, label: "CAN/TWAI (`hal.can`)" },
  { moduleId: "rs485", regex: /\bhal\.rs485\./g, label: "RS-485 (`hal.rs485`)" },
  { moduleId: "ulp", regex: /\bhal\.ulp_/g, label: "ULP Coprocessor (`hal.ulp_*`)" },
  { moduleId: "mqtt_ha", regex: /\bfrom\s+pylotos\s+import\s+.*\bmqtt_ha\b|\bimport\s+pylotos\.mqtt_ha\b/g, label: "MQTT + Home Assistant (`pylotos.mqtt_ha`)" },
  { moduleId: "modbus", regex: /\bfrom\s+pylotos\s+import\s+.*\bmodbus\b|\bimport\s+pylotos\.modbus\b/g, label: "Modbus RTU/TCP (`pylotos.modbus`)" },
  { moduleId: "display_ui", regex: /\bimport\s+pylotos\.ui\b|\bfrom\s+pylotos\.ui\b/g, label: "Display UI (`pylotos.ui`)" },
  { moduleId: "icd", regex: /\bfrom\s+pylotos\s+import\s+.*\bicd\b|\bimport\s+pylotos\.icd\b/g, label: "Remote ICD (`pylotos.icd`)" },
];

function indexToLineCol(text: string, index: number): { line: number; col: number } {
  const before = text.slice(0, index);
  const lines = before.split("\n");
  return { line: lines.length - 1, col: lines[lines.length - 1].length };
}

/**
 * Analyze a MicroPython source file for CPython-only incompatibilities and missing target firmware modules.
 */
export function analyzeMicroPythonSource(
  text: string,
  opts?: { compiledModules?: string[]; boardChip?: string },
): LintFinding[] {
  const findings: LintFinding[] = [];

  for (const rule of COMPAT_RULES) {
    rule.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(text)) !== null) {
      const start = indexToLineCol(text, m.index);
      const end = indexToLineCol(text, m.index + m[0].length);
      findings.push({
        line: start.line,
        colStart: start.col,
        colEnd: start.line === end.line ? end.col : start.col + m[0].length,
        severity: rule.severity,
        code: rule.code,
        message: rule.message,
        replacement: rule.replacement ? rule.replacement(m) : undefined,
      });
    }
  }

  if (opts?.compiledModules && opts.compiledModules.length > 0) {
    const activeSet = new Set(opts.compiledModules);
    for (const usage of MODULE_USAGE_PATTERNS) {
      if (activeSet.has(usage.moduleId)) continue;
      if (usage.moduleId === "rf_sx1262" && activeSet.has("rf_cc1101")) continue;
      usage.regex.lastIndex = 0;
      const m = usage.regex.exec(text);
      if (m) {
        const start = indexToLineCol(text, m.index);
        findings.push({
          line: start.line,
          colStart: start.col,
          colEnd: start.col + m[0].length,
          severity: "warning",
          code: "PYLOT_MOD_MISSING",
          message: `${usage.label} requires firmware module '${usage.moduleId}', which is not compiled on the active device.`,
        });
      }
    }
  }

  if (opts?.boardChip && opts.boardChip !== "esp32c6") {
    const re802 = /\bhal\.ieee802154\./g;
    const m = re802.exec(text);
    if (m) {
      const start = indexToLineCol(text, m.index);
      findings.push({
        line: start.line,
        colStart: start.col,
        colEnd: start.col + m[0].length,
        severity: "error",
        code: "PYLOT_CHIP_CAP",
        message: `hal.ieee802154 requires ESP32-C6, but target board chip is ${opts.boardChip}.`,
      });
    }
  }

  return findings;
}
