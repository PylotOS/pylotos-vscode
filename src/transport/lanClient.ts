import * as crypto from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import type { HwSnapshot, IcdState, ModuleDriftPayload } from "../types";
import { decodePyfbFrame, type DecodedPyfbFrame } from "./pyfbDecoder";

export class PylotClientError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(message: string, status = 0, payload?: unknown) {
    super(message);
    this.name = "PylotClientError";
    this.status = status;
    this.payload = payload;
  }
}

export function computeChallengeDigest(nonce: string, key: string, subject: string): string {
  return crypto.createHash("sha256").update(`${nonce}:${key}:${subject}`, "utf8").digest("hex");
}

export interface PylotLanClientOptions {
  host: string;
  port?: number;
  scheme?: "http" | "https";
  otaKey?: string;
  timeoutMs?: number;
  verifyTls?: boolean;
  onConfirmPrompt?: (host: string, scope: string) => void;
}

export class PylotLanClient {
  readonly host: string;
  readonly port: number;
  readonly scheme: "http" | "https";
  otaKey: string;
  readonly timeoutMs: number;
  readonly verifyTls: boolean;
  private devToken = "";
  private onConfirmPrompt?: (host: string, scope: string) => void;

  constructor(opts: PylotLanClientOptions) {
    this.host = String(opts.host || "").trim();
    if (!this.host) throw new Error("PylotLanClient requires a non-empty host");
    this.port = opts.port ?? 8266;
    this.scheme = opts.scheme ?? "http";
    this.otaKey = opts.otaKey ?? "";
    this.timeoutMs = opts.timeoutMs ?? 10000;
    this.verifyTls = opts.verifyTls ?? false;
    this.onConfirmPrompt = opts.onConfirmPrompt;
  }

  get baseUrl(): string {
    return `${this.scheme}://${this.host}:${this.port}`;
  }

  private requestRaw(
    method: string,
    reqPath: string,
    opts?: { body?: Buffer; headers?: Record<string, string>; timeoutMs?: number },
  ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
    return new Promise((resolve, reject) => {
      const mod = this.scheme === "https" ? https : http;
      const headers: Record<string, string> = {
        "User-Agent": "pylotos-vscode/0.1",
        ...(opts?.headers ?? {}),
      };
      if (opts?.body) {
        headers["Content-Length"] = String(opts.body.length);
      }
      const req = mod.request(
        {
          hostname: this.host,
          port: this.port,
          path: reqPath,
          method,
          headers,
          timeout: opts?.timeoutMs ?? this.timeoutMs,
          ...(this.scheme === "https" ? { rejectUnauthorized: this.verifyTls } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            const buf = Buffer.concat(chunks);
            if (status >= 400) {
              let parsed: unknown = buf.toString("utf8");
              let msg = `HTTP ${status}`;
              try {
                const obj = JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
                parsed = obj;
                if (typeof obj.error === "string") msg = obj.error;
              } catch {
                // keep plain string
              }
              reject(new PylotClientError(`HTTP ${status} on ${method} ${reqPath}: ${msg}`, status, parsed));
              return;
            }
            resolve({ status, headers: res.headers, body: buf });
          });
        },
      );
      req.on("timeout", () => {
        req.destroy();
        reject(new PylotClientError(`Request timeout on ${method} ${reqPath}`));
      });
      req.on("error", (err) => {
        reject(new PylotClientError(`Connection failed for ${method} ${this.baseUrl}${reqPath}: ${err.message}`));
      });
      if (opts?.body) req.write(opts.body);
      req.end();
    });
  }

  private async requestJson<T = Record<string, unknown>>(
    method: string,
    reqPath: string,
    opts?: { payload?: unknown; headers?: Record<string, string>; timeoutMs?: number },
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", ...(opts?.headers ?? {}) };
    let body: Buffer | undefined;
    if (opts?.payload !== undefined) {
      body = Buffer.from(JSON.stringify(opts.payload), "utf8");
      headers["Content-Type"] = "application/json";
    }
    const resp = await this.requestRaw(method, reqPath, { body, headers, timeoutMs: opts?.timeoutMs });
    if (resp.body.length === 0) return {} as T;
    return JSON.parse(resp.body.toString("utf8")) as T;
  }

  async info(): Promise<Record<string, unknown>> {
    return this.requestJson("GET", "/api/ota/info");
  }

  async adminState(): Promise<Record<string, unknown>> {
    return this.requestJson("GET", "/api/admin/state");
  }

  async listApps(): Promise<Record<string, unknown>> {
    return this.requestJson("GET", "/api/apps/list");
  }

  async listServices(): Promise<Record<string, unknown>> {
    return this.requestJson("GET", "/api/services/list");
  }

  async ensureDevSession(forceRefresh = false): Promise<string> {
    if (this.devToken && !forceRefresh) return this.devToken;
    const listing = await this.listApps();
    const nonce = String(listing.nonce ?? "");
    const payload: Record<string, unknown> = { scope: "PylotOS IDE" };
    if (this.otaKey) {
      payload.nonce = nonce;
      payload.auth_digest = computeChallengeDigest(nonce, this.otaKey, "apps-session");
    } else if (this.onConfirmPrompt) {
      this.onConfirmPrompt(this.host, "LAN App Dev / ICD");
    }
    const authTimeout = this.otaKey ? this.timeoutMs : Math.max(this.timeoutMs, 35000);
    const resp = await this.requestJson<{ token?: string }>("POST", "/api/apps/auth", {
      payload,
      timeoutMs: authTimeout,
    });
    if (!resp.token) {
      throw new PylotClientError("Device did not return a dev session token", 401, resp);
    }
    this.devToken = resp.token;
    return this.devToken;
  }

  private async authed<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const token = await this.ensureDevSession(false);
    try {
      return await fn(token);
    } catch (err) {
      if (err instanceof PylotClientError && err.status === 401) {
        const refreshed = await this.ensureDevSession(true);
        return fn(refreshed);
      }
      throw err;
    }
  }

  async readAppFile(appPath: string): Promise<{ path: string; size: number; sha256: string; content: string }> {
    const qs = new URLSearchParams({ path: appPath }).toString();
    return this.authed(async (tok) => {
      const resp = await this.requestRaw("GET", `/api/apps/read?${qs}`, {
        headers: { "X-Pylot-Token": tok },
      });
      const sha =
        typeof resp.headers["x-pylot-sha256"] === "string"
          ? resp.headers["x-pylot-sha256"]
          : crypto.createHash("sha256").update(resp.body).digest("hex");
      return {
        path: appPath,
        size: resp.body.length,
        sha256: sha,
        content: resp.body.toString("utf8"),
      };
    });
  }

  async deployApp(
    appPath: string,
    content: string | Buffer,
    opts?: {
      run?: boolean;
      autostart?: boolean;
      rollbackGuard?: boolean;
      debug?: boolean;
      stopOnEntry?: boolean;
      meta?: Record<string, unknown>;
    },
  ): Promise<Record<string, unknown>> {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const sha256 = crypto.createHash("sha256").update(raw).digest("hex");
    const params = new URLSearchParams({ path: appPath });
    if (opts?.run) params.set("run", "1");
    if (opts?.autostart) params.set("autostart", "1");
    if (opts?.rollbackGuard !== false) params.set("rollback_guard", "1");
    if (opts?.debug) params.set("debug", "1");
    if (opts?.stopOnEntry) params.set("stop_on_entry", "1");

    return this.authed(async (tok) => {
      const headers: Record<string, string> = {
        "X-Pylot-Token": tok,
        "X-Pylot-SHA256": sha256,
        "Content-Type": "application/octet-stream",
      };
      if (opts?.meta) {
        headers["X-Pylot-Meta"] = JSON.stringify(opts.meta);
      }
      const resp = await this.requestRaw("POST", `/api/apps/upload?${params.toString()}`, {
        body: raw,
        headers,
      });
      return JSON.parse(resp.body.toString("utf8")) as Record<string, unknown>;
    });
  }

  async runApp(
    app: string,
    opts?: { rollbackGuardMs?: number; debug?: boolean; stopOnEntry?: boolean; softReset?: boolean },
  ): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/apps/run", {
        payload: {
          app,
          rollback_guard_ms: opts?.rollbackGuardMs ?? 5000,
          debug: Boolean(opts?.debug),
          stop_on_entry: Boolean(opts?.stopOnEntry),
          soft_reset: Boolean(opts?.softReset),
        },
        headers: { "X-Pylot-Token": tok },
      }),
    );
  }

  async stopApp(): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/apps/stop", { payload: {}, headers: { "X-Pylot-Token": tok } }),
    );
  }

  async rollbackApp(app: string, restart = true): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/apps/rollback", {
        payload: { app, restart },
        headers: { "X-Pylot-Token": tok },
      }),
    );
  }

  async deleteApp(app: string): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/apps/delete", {
        payload: { app },
        headers: { "X-Pylot-Token": tok },
      }),
    );
  }

  async setAppConfig(
    app: string,
    config: Record<string, unknown>,
    opts?: { mode?: "merge" | "overwrite"; restart?: boolean },
  ): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/apps/config", {
        payload: { app, config, mode: opts?.mode ?? "merge", restart: Boolean(opts?.restart) },
        headers: { "X-Pylot-Token": tok },
      }),
    );
  }

  async invokeAppAction(action: string, args?: unknown): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/apps/action", {
        payload: { action, args },
        headers: { "X-Pylot-Token": tok },
      }),
    );
  }

  async readLogs(since = 0): Promise<{
    lines?: Array<{ seq: number; level?: string; text: string }>;
    next_seq?: number;
    running?: boolean;
    active_app?: string;
    last_exit?: string;
  }> {
    return this.authed((tok) =>
      this.requestJson("GET", `/api/apps/logs?since=${since}`, { headers: { "X-Pylot-Token": tok } }),
    );
  }

  async appState(): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("GET", "/api/apps/state", { headers: { "X-Pylot-Token": tok } }),
    );
  }

  async runTty(cmd: string): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = {};
    if (this.devToken) headers["X-Pylot-Token"] = this.devToken;
    try {
      return await this.requestJson("POST", "/api/tty/exec", { payload: { cmd }, headers });
    } catch (err) {
      if (err instanceof PylotClientError && err.status === 401) {
        const tok = await this.ensureDevSession(true);
        return this.requestJson("POST", "/api/tty/exec", {
          payload: { cmd },
          headers: { "X-Pylot-Token": tok },
        });
      }
      throw err;
    }
  }

  async captureScreenFrame(force = true): Promise<{ frame: DecodedPyfbFrame; seq: number }> {
    const resp = await this.requestRaw("GET", force ? "/api/display/frame?force=1" : "/api/display/frame");
    const seq = parseInt(String(resp.headers["x-pylot-frame"] ?? "0"), 10) || 0;
    if (resp.status === 204 || resp.body.length === 0) {
      throw new PylotClientError("Display frame unchanged or unavailable", resp.status);
    }
    return { frame: decodePyfbFrame(resp.body), seq };
  }

  async sendDisplayKey(key: string): Promise<Record<string, unknown>> {
    return this.requestJson("POST", "/api/display/key", { payload: { key } });
  }

  async uiState(): Promise<Record<string, unknown>> {
    return this.requestJson("GET", "/api/ui/state");
  }

  async uiEvent(id: string, type = "click", value?: unknown): Promise<Record<string, unknown>> {
    return this.requestJson("POST", "/api/ui/event", {
      payload: value !== undefined ? { id, type, value } : { id, type },
    });
  }

  async identify(): Promise<Record<string, unknown>> {
    return this.requestJson("POST", "/api/ota/identify", { payload: {} });
  }

  async coredumpSummary(): Promise<Record<string, unknown>> {
    return this.requestJson("GET", "/api/diag/coredump");
  }

  async downloadCoredumpElf(): Promise<Buffer> {
    return this.authed(async (tok) => {
      const resp = await this.requestRaw("GET", "/api/diag/coredump?raw=1", {
        headers: { "X-Pylot-Token": tok },
        timeoutMs: Math.max(this.timeoutMs, 20000),
      });
      return resp.body;
    });
  }

  async eraseCoredump(): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/diag/coredump/erase", {
        payload: {},
        headers: { "X-Pylot-Token": tok },
      }),
    );
  }

  // --- Remote In-Circuit Debugging (ICD) & Physical Hardware Inspector ---

  async icdHardwareSnapshot(): Promise<HwSnapshot> {
    return this.requestJson<HwSnapshot>("GET", "/api/icd/hw");
  }

  async icdState(since = 0): Promise<IcdState> {
    return this.requestJson<IcdState>("GET", `/api/icd/state?since=${since}`);
  }

  async icdGpioControl(req: {
    action: "mode" | "write" | "toggle" | "adc";
    pin: number;
    mode?: "in" | "out" | "od";
    pull?: "none" | "up" | "down";
    level?: 0 | 1;
  }): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/icd/gpio", { payload: req, headers: { "X-Pylot-Token": tok } }),
    );
  }

  async icdI2cInspect(req: {
    action: "scan" | "dump" | "write" | "recover";
    port?: number;
    addr?: number;
    reg?: number;
    length?: number;
    data?: string | number[];
    addrsize?: number;
  }): Promise<Record<string, unknown>> {
    return this.authed((tok) =>
      this.requestJson("POST", "/api/icd/i2c", { payload: req, headers: { "X-Pylot-Token": tok } }),
    );
  }

  async icdCommand<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
    return this.authed((tok) =>
      this.requestJson<T>("POST", "/api/icd/cmd", { payload, headers: { "X-Pylot-Token": tok } }),
    );
  }

  // --- LAN Push OTA (with 409 module_drift support) ---

  async pushFirmwareOta(
    otaBin: Buffer,
    opts?: { version?: string; forceModuleChange?: boolean },
  ): Promise<{ ok: boolean; drift?: ModuleDriftPayload; response?: Record<string, unknown> }> {
    const info = await this.info();
    const sha256 = crypto.createHash("sha256").update(otaBin).digest("hex");
    const nonce = String(info.nonce ?? "");
    const prepBody: Record<string, unknown> = {
      mode: "push",
      board_id: info.board_id ?? "",
      size: otaBin.length,
      sha256,
      version: opts?.version ?? "",
      force_module_change: Boolean(opts?.forceModuleChange),
    };
    if (this.otaKey) {
      prepBody.nonce = nonce;
      prepBody.auth_digest = computeChallengeDigest(nonce, this.otaKey, sha256);
    } else if (this.onConfirmPrompt) {
      this.onConfirmPrompt(this.host, "LAN Firmware Push OTA");
    }

    let prep: { token?: string };
    try {
      prep = await this.requestJson<{ token?: string }>("POST", "/api/ota/prepare", {
        payload: prepBody,
        timeoutMs: this.otaKey ? this.timeoutMs : Math.max(this.timeoutMs, 35000),
      });
    } catch (err) {
      if (err instanceof PylotClientError && err.status === 409) {
        return { ok: false, drift: err.payload as ModuleDriftPayload };
      }
      throw err;
    }

    if (!prep.token) {
      throw new PylotClientError("OTA prepare did not return an authorization token", 401, prep);
    }

    const pushResp = await this.requestRaw("POST", "/api/ota/push", {
      body: otaBin,
      headers: {
        "X-Pylot-Token": prep.token,
        "X-Pylot-SHA256": sha256,
        "Content-Type": "application/octet-stream",
      },
      timeoutMs: 120000,
    });
    return { ok: true, response: JSON.parse(pushResp.body.toString("utf8")) as Record<string, unknown> };
  }
}
