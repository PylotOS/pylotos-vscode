import { describe, expect, it } from "vitest";
import {
  formatPythonTerminalCommand,
  resolvePythonInterpreter,
} from "../src/utils/pythonResolver";

describe("pythonResolver (Windows / macOS / Linux)", () => {
  it("falls back from broken Windows Store python3 alias to python or py -3", () => {
    const res1 = resolvePythonInterpreter({
      configuredPath: "python3",
      platform: "win32",
      env: {},
      probe: (cmd, args) => cmd === "python" && args.length === 0,
    });
    expect(res1).toEqual({ command: "python", prefixArgs: [] });

    const res2 = resolvePythonInterpreter({
      configuredPath: "",
      platform: "win32",
      env: {},
      probe: (cmd, args) => cmd === "py" && args[0] === "-3",
    });
    expect(res2).toEqual({ command: "py", prefixArgs: ["-3"] });
  });

  it("prefers python3 on Linux/macOS", () => {
    const res = resolvePythonInterpreter({
      configuredPath: "",
      platform: "linux",
      env: {},
      probe: (cmd) => cmd === "python3",
    });
    expect(res).toEqual({ command: "python3", prefixArgs: [] });
  });

  it("formats PowerShell-safe terminal commands with & quoting when executable contains spaces", () => {
    const psCmd = formatPythonTerminalCommand(
      { command: "C:\\Program Files\\Python312\\python.exe", prefixArgs: [] },
      ["tools/build.py", "--board", "m5stack_cardputer_adv"],
      "win32",
    );
    expect(psCmd).toBe('& "C:\\Program Files\\Python312\\python.exe" tools/build.py --board m5stack_cardputer_adv');

    const pyLauncher = formatPythonTerminalCommand(
      { command: "py", prefixArgs: ["-3"] },
      ["tools/build.py", "--board", "m5stack_cardputer_adv"],
      "win32",
    );
    expect(pyLauncher).toBe("py -3 tools/build.py --board m5stack_cardputer_adv");
  });
});
