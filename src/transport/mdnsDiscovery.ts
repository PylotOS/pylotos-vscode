import * as dgram from "node:dgram";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { PylotDevice } from "../types";

export const MDNS_ADDR = "224.0.0.251";
export const MDNS_PORT = 5353;
export const PYLOTOS_SERVICE = "_pylotos._tcp.local.";
export const DEFAULT_LAN_PORT = 8266;

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_AAAA = 28;
const TYPE_SRV = 33;

function encodeDnsName(name: string): Buffer {
  const parts: Buffer[] = [];
  for (const label of name.replace(/^\.+|\.+$/g, "").split(".")) {
    if (!label) continue;
    const enc = Buffer.from(label, "utf8");
    if (enc.length > 63) throw new Error(`DNS label too long: ${label}`);
    parts.push(Buffer.from([enc.length]), enc);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

export function buildMdnsPtrQuery(service = PYLOTOS_SERVICE): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(1, 4); // QDCOUNT = 1
  const qname = encodeDnsName(service);
  const qtail = Buffer.alloc(4);
  qtail.writeUInt16BE(TYPE_PTR, 0);
  qtail.writeUInt16BE(1, 2); // IN class
  return Buffer.concat([header, qname, qtail]);
}

function decodeDnsName(packet: Buffer, startOffset: number): { name: string; nextOffset: number } {
  const labels: string[] = [];
  let offset = startOffset;
  let origNext = offset;
  let jumped = false;
  const seen = new Set<number>();

  while (offset < packet.length) {
    if (seen.has(offset)) break;
    seen.add(offset);
    const len = packet[offset];
    if (len === 0) {
      offset += 1;
      if (!jumped) origNext = offset;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= packet.length) break;
      const ptr = ((len & 0x3f) << 8) | packet[offset + 1];
      if (!jumped) {
        origNext = offset + 2;
        jumped = true;
      }
      offset = ptr;
      continue;
    }
    offset += 1;
    if (offset + len > packet.length) break;
    labels.push(packet.subarray(offset, offset + len).toString("utf8"));
    offset += len;
    if (!jumped) origNext = offset;
  }
  return { name: labels.join("."), nextOffset: origNext };
}

function parseTxtRdata(rdata: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < rdata.length) {
    const ln = rdata[pos++];
    if (pos + ln > rdata.length) break;
    const entry = rdata.subarray(pos, pos + ln).toString("utf8");
    pos += ln;
    const eq = entry.indexOf("=");
    if (eq >= 0) {
      out[entry.slice(0, eq).trim()] = entry.slice(eq + 1).trim();
    } else if (entry) {
      out[entry] = "";
    }
  }
  return out;
}

export interface ParsedMdnsRecords {
  ptrs: Record<string, string[]>;
  srvs: Record<string, { target: string; port: number }>;
  txts: Record<string, Record<string, string>>;
  addrs: Record<string, string[]>;
}

export function parseMdnsPacket(packet: Buffer): ParsedMdnsRecords {
  const empty: ParsedMdnsRecords = { ptrs: {}, srvs: {}, txts: {}, addrs: {} };
  if (packet.length < 12) return empty;
  const qdcount = packet.readUInt16BE(4);
  const ancount = packet.readUInt16BE(6);
  const nscount = packet.readUInt16BE(8);
  const arcount = packet.readUInt16BE(10);

  let off = 12;
  for (let i = 0; i < qdcount; i++) {
    const q = decodeDnsName(packet, off);
    off = q.nextOffset + 4;
  }

  const totalRr = ancount + nscount + arcount;
  for (let i = 0; i < totalRr; i++) {
    if (off >= packet.length) break;
    const { name, nextOffset } = decodeDnsName(packet, off);
    off = nextOffset;
    if (off + 10 > packet.length) break;
    const rtype = packet.readUInt16BE(off);
    const rdlen = packet.readUInt16BE(off + 8);
    off += 10;
    if (off + rdlen > packet.length) break;
    const rdataStart = off;
    const rdata = packet.subarray(off, off + rdlen);
    off += rdlen;

    const lname = name.toLowerCase();
    if (rtype === TYPE_PTR) {
      const target = decodeDnsName(packet, rdataStart).name;
      (empty.ptrs[lname] ??= []).push(target);
    } else if (rtype === TYPE_SRV && rdlen >= 6) {
      const port = rdata.readUInt16BE(4);
      const target = decodeDnsName(packet, rdataStart + 6).name;
      empty.srvs[lname] = { target, port };
    } else if (rtype === TYPE_TXT) {
      empty.txts[lname] = parseTxtRdata(rdata);
    } else if (rtype === TYPE_A && rdlen === 4) {
      const ip = `${rdata[0]}.${rdata[1]}.${rdata[2]}.${rdata[3]}`;
      (empty.addrs[lname] ??= []).push(ip);
    } else if (rtype === TYPE_AAAA && rdlen === 16) {
      const groups: string[] = [];
      for (let g = 0; g < 16; g += 2) {
        groups.push(rdata.readUInt16BE(g).toString(16));
      }
      (empty.addrs[lname] ??= []).push(groups.join(":"));
    }
  }
  return empty;
}

export function recordsToDevices(
  records: ParsedMdnsRecords,
  service = PYLOTOS_SERVICE,
  peerIp = "",
): PylotDevice[] {
  const svcKey = service.replace(/\.$/, "").toLowerCase();
  let instances = records.ptrs[svcKey] ?? [];
  if (instances.length === 0) {
    instances = Object.keys(records.srvs).filter((k) => k.endsWith("." + svcKey));
  }

  const out: PylotDevice[] = [];
  for (const inst of instances) {
    const linst = inst.toLowerCase();
    const srv = records.srvs[linst];
    const targetHost = srv?.target ?? "";
    const port = srv?.port ?? DEFAULT_LAN_PORT;
    const txt = records.txts[linst] ?? {};
    const ips = targetHost ? (records.addrs[targetHost.toLowerCase()] ?? []) : [];
    const host = ips[0] || peerIp || targetHost;
    if (!host) continue;
    out.push({
      id: `${host}:${port}`,
      host,
      port,
      scheme: "http",
      name: inst.split("." + svcKey)[0] || host,
      hostname: targetHost,
      boardId: txt.board ?? "",
      boardName: "",
      chip: txt.chip ?? "",
      version: txt.ver ?? "",
      otaSchema: "",
      authMode: "",
      source: "mdns",
      online: false,
    });
  }
  return out;
}

export function parseHostSpec(spec: string, defaultPort = DEFAULT_LAN_PORT): { host: string; port: number; scheme: "http" | "https" } {
  let raw = String(spec || "").trim();
  let scheme: "http" | "https" = "http";
  if (raw.startsWith("https://")) {
    scheme = "https";
    raw = raw.slice(8);
  } else if (raw.startsWith("http://")) {
    raw = raw.slice(7);
  }
  raw = raw.split("/", 1)[0];
  const colonIdx = raw.lastIndexOf(":");
  if (colonIdx > 0 && !raw.startsWith("[")) {
    const host = raw.slice(0, colonIdx).trim();
    const port = parseInt(raw.slice(colonIdx + 1), 10) || defaultPort;
    return { host, port, scheme };
  }
  return { host: raw, port: defaultPort, scheme };
}

export async function browseMdns(timeoutMs = 1200, service = PYLOTOS_SERVICE): Promise<PylotDevice[]> {
  return new Promise((resolve) => {
    const merged: ParsedMdnsRecords = { ptrs: {}, srvs: {}, txts: {}, addrs: {} };
    const peerIps: Record<string, string> = {};
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let closed = false;

    const finish = () => {
      if (closed) return;
      closed = true;
      try {
        sock.close();
      } catch {
        // ignore
      }
      const found = new Map<string, PylotDevice>();
      for (const dev of recordsToDevices(merged, service)) {
        found.set(dev.id, dev);
      }
      if (found.size === 0) {
        const svcKey = service.replace(/\.$/, "").toLowerCase();
        for (const [inst, srv] of Object.entries(merged.srvs)) {
          if (inst.endsWith("." + svcKey)) {
            const host = peerIps[inst] || srv.target;
            if (host) {
              const id = `${host}:${srv.port}`;
              found.set(id, {
                id,
                host,
                port: srv.port,
                scheme: "http",
                name: inst.split("." + svcKey)[0] || host,
                hostname: srv.target,
                boardId: merged.txts[inst]?.board ?? "",
                boardName: "",
                chip: merged.txts[inst]?.chip ?? "",
                version: merged.txts[inst]?.ver ?? "",
                otaSchema: "",
                authMode: "",
                source: "mdns",
                online: false,
              });
            }
          }
        }
      }
      resolve(Array.from(found.values()));
    };

    sock.on("error", () => finish());
    sock.on("message", (msg, rinfo) => {
      const parsed = parseMdnsPacket(msg);
      for (const [k, v] of Object.entries(parsed.ptrs)) {
        merged.ptrs[k] = Array.from(new Set([...(merged.ptrs[k] ?? []), ...v]));
      }
      for (const [k, v] of Object.entries(parsed.srvs)) {
        merged.srvs[k] = v;
        peerIps[k] = rinfo.address;
      }
      for (const [k, v] of Object.entries(parsed.txts)) {
        merged.txts[k] = v;
      }
      for (const [k, v] of Object.entries(parsed.addrs)) {
        merged.addrs[k] = Array.from(new Set([...(merged.addrs[k] ?? []), ...v]));
      }
    });

    sock.bind(0, () => {
      try {
        sock.setMulticastTTL(2);
        const query = buildMdnsPtrQuery(service);
        sock.send(query, MDNS_PORT, MDNS_ADDR, () => {
          setTimeout(finish, Math.max(150, timeoutMs));
        });
      } catch {
        finish();
      }
    });
  });
}

export function loadStaticDevices(extraHosts: string[] = []): PylotDevice[] {
  const out = new Map<string, PylotDevice>();
  const add = (spec: string, source: PylotDevice["source"]) => {
    const cleaned = spec.trim();
    if (!cleaned) return;
    const { host, port, scheme } = parseHostSpec(cleaned);
    if (!host) return;
    const id = `${host}:${port}`;
    if (!out.has(id)) {
      out.set(id, {
        id,
        host,
        port,
        scheme,
        name: host,
        hostname: host,
        boardId: "",
        boardName: "",
        chip: "",
        version: "",
        otaSchema: "",
        authMode: "",
        source,
        online: false,
      });
    }
  };

  for (const h of extraHosts) add(h, "settings");

  const envRaw = (process.env.PYLOTOS_DEVICES ?? "").trim();
  if (envRaw) {
    if (envRaw.startsWith("[")) {
      try {
        const parsed = JSON.parse(envRaw) as unknown[];
        for (const item of parsed) {
          if (typeof item === "string") add(item, "env");
          else if (item && typeof item === "object" && "host" in item) {
            const obj = item as { host?: string; port?: number };
            if (obj.host) add(`${obj.host}:${obj.port ?? DEFAULT_LAN_PORT}`, "env");
          }
        }
      } catch {
        // ignore invalid env json
      }
    } else {
      for (const part of envRaw.split(",")) add(part, "env");
    }
  }

  const cfgPath = path.join(os.homedir(), ".config", "pylotos", "devices.json");
  if (fs.existsSync(cfgPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as unknown;
      const list = Array.isArray(raw)
        ? raw
        : raw && typeof raw === "object" && Array.isArray((raw as { devices?: unknown[] }).devices)
          ? (raw as { devices: unknown[] }).devices
          : [];
      for (const item of list) {
        if (typeof item === "string") add(item, "config");
        else if (item && typeof item === "object" && "host" in item) {
          const obj = item as { host?: string; port?: number };
          if (obj.host) add(`${obj.host}:${obj.port ?? DEFAULT_LAN_PORT}`, "config");
        }
      }
    } catch {
      // ignore malformed config file
    }
  }

  return Array.from(out.values());
}

export async function probeDeviceInfo(dev: PylotDevice, timeoutMs = 2000): Promise<PylotDevice> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: dev.host,
        port: dev.port,
        path: "/api/ota/info",
        method: "GET",
        timeout: timeoutMs,
        headers: { Accept: "application/json", "User-Agent": "pylotos-vscode/0.1" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          if (res.statusCode === 200) {
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
              dev.online = true;
              dev.info = data;
              dev.boardId = String(data.board_id ?? dev.boardId ?? "");
              dev.boardName = String(data.board_name ?? dev.boardName ?? "");
              dev.chip = String(data.chip ?? dev.chip ?? "");
              dev.version = String(data.version ?? dev.version ?? "");
              dev.authMode = String(data.auth_mode ?? dev.authMode ?? "");
              if (typeof data.hostname === "string" && data.hostname) {
                dev.hostname = data.hostname;
                if (dev.name === dev.host) dev.name = data.hostname;
              }
              if (Array.isArray(data.modules)) dev.modules = data.modules.map(String);
              if (Array.isArray(data.caps)) dev.caps = data.caps.map(String);
              const ota = data.ota as Record<string, unknown> | undefined;
              if (ota && typeof ota.ota_schema === "string") dev.otaSchema = ota.ota_schema;
            } catch {
              dev.online = false;
            }
          } else {
            dev.online = false;
          }
          resolve(dev);
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      dev.online = false;
      resolve(dev);
    });
    req.on("error", () => {
      dev.online = false;
      resolve(dev);
    });
    req.end();
  });
}

export async function discoverDevices(options?: {
  timeoutMs?: number;
  extraHosts?: string[];
  useMdns?: boolean;
  probe?: boolean;
}): Promise<PylotDevice[]> {
  const merged = new Map<string, PylotDevice>();
  for (const d of loadStaticDevices(options?.extraHosts ?? [])) {
    merged.set(d.id, d);
  }
  if (options?.useMdns !== false) {
    const mdnsList = await browseMdns(options?.timeoutMs ?? 1200);
    for (const d of mdnsList) {
      if (!merged.has(d.id)) merged.set(d.id, d);
    }
  }
  const devices = Array.from(merged.values());
  if (options?.probe !== false) {
    await Promise.all(devices.map((d) => probeDeviceInfo(d, 2000)));
  }
  return devices;
}
