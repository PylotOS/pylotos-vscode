import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface ResolvedPython {
  command: string;
  prefixArgs: string[];
}

function isWindowsStoreStub(exePath: string): boolean {
  return /\\Microsoft\\WindowsApps\\python3?\.exe$/i.test(exePath);
}

function probePythonCandidate(
  command: string,
  prefixArgs: string[] = [],
  platform: NodeJS.Platform = process.platform,
): boolean {
  try {
    const out = execFileSync(command, [...prefixArgs, "-c", "import sys; print(sys.executable)"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    if (!out) return false;
    if (platform === "win32" && isWindowsStoreStub(out)) return false;
    return true;
  } catch {
    return false;
  }
}

export interface ResolvePythonOptions {
  configuredPath?: string;
  workspaceRoots?: string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  probe?: (command: string, prefixArgs: string[]) => boolean;
}

/**
 * Resolve a working Python 3 interpreter across Windows, macOS, and Linux,
 * preferring explicit settings, ESP-IDF `IDF_PYTHON_ENV_PATH`, workspace `.venv`,
 * and avoiding the Windows Microsoft Store `python3.exe` alias stub.
 */
export function resolvePythonInterpreter(opts?: ResolvePythonOptions): ResolvedPython {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const isWin = platform === "win32";
  const probe = opts?.probe ?? ((cmd, args) => probePythonCandidate(cmd, args, platform));

  const configured = (opts?.configuredPath ?? "").trim();
  if (configured && configured !== "auto") {
    // If user explicitly set "python3" on Windows and it's broken (Store stub), fall through to auto-detect
    if (!(isWin && configured === "python3" && !probe("python3", []))) {
      return { command: configured, prefixArgs: [] };
    }
  }

  const fileCandidates: string[] = [];

  // 1. Active ESP-IDF Python virtual environment
  const idfPyEnv = env.IDF_PYTHON_ENV_PATH;
  if (idfPyEnv) {
    fileCandidates.push(
      isWin ? path.join(idfPyEnv, "Scripts", "python.exe") : path.join(idfPyEnv, "bin", "python"),
    );
  }

  // 2. Active VIRTUAL_ENV or workspace .venv / venv
  if (env.VIRTUAL_ENV) {
    fileCandidates.push(
      isWin ? path.join(env.VIRTUAL_ENV, "Scripts", "python.exe") : path.join(env.VIRTUAL_ENV, "bin", "python"),
    );
  }
  for (const root of opts?.workspaceRoots ?? []) {
    for (const venvName of [".venv", "venv"]) {
      fileCandidates.push(
        isWin
          ? path.join(root, venvName, "Scripts", "python.exe")
          : path.join(root, venvName, "bin", "python"),
      );
    }
  }

  for (const candidate of fileCandidates) {
    if (fs.existsSync(candidate) && probe(candidate, [])) {
      return { command: candidate, prefixArgs: [] };
    }
  }

  // 3. System PATH candidates (Windows prefers `python` and `py -3` over Store-stubbed `python3`)
  const pathCandidates: ResolvedPython[] = isWin
    ? [
        { command: "python", prefixArgs: [] },
        { command: "py", prefixArgs: ["-3"] },
        { command: "python3", prefixArgs: [] },
      ]
    : [
        { command: "python3", prefixArgs: [] },
        { command: "python", prefixArgs: [] },
      ];

  for (const cand of pathCandidates) {
    if (probe(cand.command, cand.prefixArgs)) {
      return cand;
    }
  }

  return isWin ? { command: "python", prefixArgs: [] } : { command: "python3", prefixArgs: [] };
}

/**
 * Format a resolved Python command + arguments for execution inside a VS Code terminal
 * (PowerShell-safe on Windows when executable path contains spaces).
 */
export function formatPythonTerminalCommand(
  py: ResolvedPython,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): string {
  const quoteArg = (a: string) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const needsQuote = /[\s]/.test(py.command);
  const cmdPart = needsQuote
    ? platform === "win32"
      ? `& "${py.command}"`
      : `"${py.command}"`
    : py.command;
  const allArgs = [...py.prefixArgs, ...args].map(quoteArg);
  return [cmdPart, ...allArgs].join(" ");
}

/**
 * Check whether an executable (`docker`, `gh`, `make`, etc.) is available on PATH.
 */
export function commandExists(bin: string): boolean {
  try {
    execFileSync(bin, ["--version"], { stdio: "ignore", timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}
