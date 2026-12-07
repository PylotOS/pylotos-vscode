import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { computeChallengeDigest, PylotLanClient } from "../src/transport/lanClient";

vi.mock("vscode", () => ({
  EventEmitter: class {
    event = () => ({ dispose: () => {} });
    fire() {}
    dispose() {}
  },
  DebugAdapterInlineImplementation: class {
    constructor(public impl: unknown) {}
  },
}));

import { PylotDeviceDebugSession } from "../src/debug/deviceDapAdapter";

describe("PylotLanClient & PylotDeviceDebugSession (Mock :8266 Server)", () => {
  let server: http.Server;
  let port = 0;
  const otaKey = "super-secret-ota-key";
  const nonce = "nonce-1234";
  const devToken = "dev-tok-999";
  let uploadedSha = "";
  let icdPaused = true;
  const icdEvents = [
    { seq: 1, ts_ms: 100, type: "stopped", reason: "breakpoint", file: "/apps/demo.py", line: 4, func: "run" },
  ];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = url.pathname;
        const json = (status: number, body: unknown) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        };

        if (req.method === "GET" && pathname === "/api/ota/info") {
          return json(200, { board_id: "m5stack_cardputer_adv", chip: "esp32s3", version: "0.2.0", nonce });
        }
        if (req.method === "GET" && pathname === "/api/apps/list") {
          return json(200, { apps: [], nonce });
        }
        if (req.method === "POST" && pathname === "/api/apps/auth") {
          const body = JSON.parse(raw.toString("utf8")) as Record<string, string>;
          const expected = computeChallengeDigest(nonce, otaKey, "apps-session");
          if (body.auth_digest !== expected) return json(401, { error: "bad auth_digest" });
          return json(200, { token: devToken });
        }
        if (req.method === "POST" && pathname === "/api/apps/upload") {
          if (req.headers["x-pylot-token"] !== devToken) return json(401, { error: "auth required" });
          uploadedSha = String(req.headers["x-pylot-sha256"] ?? "");
          const actualSha = crypto.createHash("sha256").update(raw).digest("hex");
          if (uploadedSha !== actualSha) return json(400, { error: "sha mismatch" });
          return json(200, { ok: true, path: url.searchParams.get("path"), debug: url.searchParams.get("debug") === "1" });
        }
        if (req.method === "GET" && pathname === "/api/icd/hw") {
          return json(200, {
            board: { board_id: "m5stack_cardputer_adv" },
            memory: { heap_free_bytes: 196608 },
            power: { battery_mv: 4120 },
            pm_locks: {},
            bus: {},
            gpio: { max_gpio: 49, pins: [{ pin: 1, level: 0, out: 0, dir: "in", owner: "expansion", output_capable: true }] },
            input_matrix: 0,
            tasks: [{ name: "mp_task", state: "running", prio: 1, stack_hwm_bytes: 6144, core: 1, runtime: 50 }],
          });
        }
        if (req.method === "GET" && pathname === "/api/icd/state") {
          const since = parseInt(url.searchParams.get("since") ?? "0", 10);
          return json(200, {
            active: true,
            paused: icdPaused,
            app: "demo",
            file: "/apps/demo.py",
            line: 4,
            func: "run",
            stop_reason: "breakpoint",
            mode: "run",
            seq: 1,
            events: icdEvents.filter((e) => e.seq > since),
            stack: [{ id: 1, name: "run", file: "/apps/demo.py", line: 4, column: 1 }],
          });
        }
        if (req.method === "POST" && pathname === "/api/icd/gpio") {
          if (req.headers["x-pylot-token"] !== devToken) return json(401, { error: "auth required" });
          const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
          return json(200, { ok: true, pin: body.pin, action: body.action, mv: 1650 });
        }
        if (req.method === "POST" && pathname === "/api/icd/cmd") {
          if (req.headers["x-pylot-token"] !== devToken) return json(401, { error: "auth required" });
          const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
          if (body.cmd === "set_breakpoints") {
            const bps = (body.breakpoints as Array<{ line: number }>) ?? [];
            return json(200, { ok: true, breakpoints: bps.map((b) => ({ line: b.line, verified: true })) });
          }
          if (body.cmd === "stack") {
            return json(200, { ok: true, stack: [{ id: 1, name: "run", file: "/apps/demo.py", line: 4, column: 1 }] });
          }
          if (body.cmd === "variables") {
            return json(200, { ok: true, variables: { counter: 42, status: "armed" } });
          }
          if (body.cmd === "evaluate") {
            return json(200, { ok: true, result: "84", type: "int", value: 84 });
          }
          if (body.cmd === "continue") {
            icdPaused = false;
            return json(200, { ok: true, mode: "run" });
          }
          return json(200, { ok: true });
        }
        if (req.method === "POST" && pathname === "/api/ota/prepare") {
          const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
          if (!body.force_module_change) {
            return json(409, { code: "module_drift", missing_modules: ["sshd"], affected_apps: ["remote.py"] });
          }
          return json(200, { token: "ota-tok-1" });
        }
        if (req.method === "POST" && pathname === "/api/ota/push") {
          return json(200, { ok: true, staged: true });
        }
        if (req.method === "GET" && pathname === "/api/diag/coredump") {
          if (url.searchParams.get("raw") === "1") {
            if (req.headers["x-pylot-token"] !== devToken) return json(401, { error: "auth required" });
            res.writeHead(200, { "Content-Type": "application/octet-stream" });
            res.end(Buffer.from("\x7fELFpylot-core"));
            return;
          }
          return json(200, { present: true, size: 14 });
        }
        json(404, { error: "not found" });
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        port = typeof addr === "object" && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("authenticates via SHA-256 challenge-response, reads ICD HW, downloads ELF coredump, and handles 409 module_drift", async () => {
    const client = new PylotLanClient({ host: "127.0.0.1", port, otaKey });

    const hw = await client.icdHardwareSnapshot();
    expect(hw.gpio.pins[0].owner).toBe("expansion");
    expect(hw.tasks[0].name).toBe("mp_task");

    const adc = await client.icdGpioControl({ action: "adc", pin: 1 });
    expect(adc.mv).toBe(1650);

    const elf = await client.downloadCoredumpElf();
    expect(elf.subarray(0, 4).toString("latin1")).toBe("\x7fELF");

    const otaPayload = Buffer.from("fake-ota-binary-payload");
    const driftRes = await client.pushFirmwareOta(otaPayload);
    expect(driftRes.ok).toBe(false);
    expect(driftRes.drift?.missing_modules).toEqual(["sshd"]);

    const forcedRes = await client.pushFirmwareOta(otaPayload, { forceModuleChange: true });
    expect(forcedRes.ok).toBe(true);
  });

  it("drives end-to-end DAP breakpoints, launch, stackTrace, variables, evaluate, and stopped events", async () => {
    const client = new PylotLanClient({ host: "127.0.0.1", port, otaKey });
    const outgoing: Array<Record<string, unknown>> = [];
    const session = new PylotDeviceDebugSession(client, (m) => outgoing.push(m as unknown as Record<string, unknown>));

    const tmpApp = path.join(os.tmpdir(), `pylotos-dap-demo-${Date.now()}.py`);
    fs.writeFileSync(tmpApp, "async def run(cv):\n    x = 1\n", "utf8");

    try {
      await session.handleMessage({ seq: 1, type: "request", command: "initialize" });
      expect(outgoing.some((m) => m.type === "event" && m.event === "initialized")).toBe(true);

      await session.handleMessage({
        seq: 2,
        type: "request",
        command: "setBreakpoints",
        arguments: { source: { path: tmpApp }, breakpoints: [{ line: 4, condition: "x > 0" }] },
      });
      const bpResp = outgoing.find((m) => m.request_seq === 2);
      expect((bpResp?.body as { breakpoints: Array<{ verified: boolean }> }).breakpoints[0].verified).toBe(true);

      await session.handleMessage({
        seq: 3,
        type: "request",
        command: "launch",
        arguments: { program: tmpApp, stopOnEntry: false },
      });
      expect(uploadedSha).toHaveLength(64);

      await session.pollOnce();
      expect(outgoing.some((m) => m.type === "event" && m.event === "stopped")).toBe(true);

      await session.handleMessage({ seq: 4, type: "request", command: "variables", arguments: { variablesReference: 1 } });
      const varsResp = outgoing.find((m) => m.request_seq === 4);
      const vars = (varsResp?.body as { variables: Array<{ name: string; value: string }> }).variables;
      expect(vars.find((v) => v.name === "counter")?.value).toBe("42");

      await session.handleMessage({ seq: 5, type: "request", command: "evaluate", arguments: { expression: "counter * 2" } });
      const evalResp = outgoing.find((m) => m.request_seq === 5);
      expect((evalResp?.body as { result: string }).result).toBe("84");
    } finally {
      session.dispose();
      fs.rmSync(tmpApp, { force: true });
    }
  });
});
