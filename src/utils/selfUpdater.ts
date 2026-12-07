import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

export const NIGHTLY_VSIX_URL =
  "https://github.com/PylotOS/pylotos-vscode/releases/download/nightly/pylotos-vscode.vsix";
export const NIGHTLY_META_URL =
  "https://github.com/PylotOS/pylotos-vscode/releases/download/nightly/nightly-meta.json";

export interface NightlyMeta {
  sha?: string;
  shortSha?: string;
  version?: string;
  builtAt?: string;
  vsixUrl?: string;
}

/**
 * Download any HTTP/HTTPS URL into a Buffer, following up to `maxRedirects` 3xx redirects
 * (required for GitHub Release asset downloads -> objects.githubusercontent.com).
 */
export function downloadBufferWithRedirects(urlStr: string, maxRedirects = 6, timeoutMs = 30000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const mod = parsed.protocol === "http:" ? http : https;
    const req = mod.request(
      parsed,
      {
        method: "GET",
        timeout: timeoutMs,
        headers: { "User-Agent": "pylotos-vscode-updater/0.1" },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const loc = res.headers.location;
        if (status >= 300 && status < 400 && loc) {
          res.resume();
          if (maxRedirects <= 0) {
            reject(new Error("Too many HTTP redirects while downloading update"));
            return;
          }
          const nextUrl = new URL(loc, parsed).toString();
          downloadBufferWithRedirects(nextUrl, maxRedirects - 1, timeoutMs).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${status} for ${urlStr}`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`Download timed out for ${urlStr}`));
    });
    req.on("error", reject);
    req.end();
  });
}

export async function fetchNightlyMeta(metaUrl = NIGHTLY_META_URL): Promise<NightlyMeta | undefined> {
  try {
    const buf = await downloadBufferWithRedirects(metaUrl, 6, 10000);
    return JSON.parse(buf.toString("utf8")) as NightlyMeta;
  } catch {
    return undefined;
  }
}

/**
 * Download the latest rolling `nightly` `.vsix` from GitHub Releases and install it directly
 * into the active IDE via `workbench.extensions.installExtension` (no uninstall or CLI required).
 */
export async function updateExtensionToLatestNightly(): Promise<void> {
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "PylotOS: Downloading latest nightly .vsix from GitHub...",
      cancellable: false,
    },
    async (progress) => {
      const meta = await fetchNightlyMeta();
      const targetUrl = meta?.vsixUrl || NIGHTLY_VSIX_URL;
      const tagInfo = meta?.shortSha ? ` (${meta.shortSha})` : "";

      progress.report({ message: `Downloading${tagInfo}...` });
      const vsixBuf = await downloadBufferWithRedirects(targetUrl, 8, 60000);
      if (vsixBuf.length < 4096 || vsixBuf[0] !== 0x50 || vsixBuf[1] !== 0x4b) {
        throw new Error("Downloaded file is not a valid .vsix archive.");
      }

      const tmpVsix = path.join(os.tmpdir(), `pylotos-vscode-nightly-${Date.now()}.vsix`);
      fs.writeFileSync(tmpVsix, vsixBuf);

      progress.report({ message: "Installing into IDE (overwrite without uninstall)..." });
      try {
        await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(tmpVsix));
      } finally {
        try {
          fs.unlinkSync(tmpVsix);
        } catch {
          // ignore cleanup errors on locked temp files
        }
      }

      const choice = await vscode.window.showInformationMessage(
        `PylotOS IDE Extension updated to latest nightly${tagInfo}! Reload window to activate.`,
        "Reload Window",
      );
      if (choice === "Reload Window") {
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
      }
    },
  );
}
