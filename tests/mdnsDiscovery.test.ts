import { describe, expect, it } from "vitest";
import {
  buildMdnsPtrQuery,
  parseHostSpec,
  parseMdnsPacket,
  recordsToDevices,
} from "../src/transport/mdnsDiscovery";

function encodeName(name: string): Buffer {
  const parts: Buffer[] = [];
  for (const label of name.replace(/\.$/, "").split(".")) {
    const b = Buffer.from(label, "utf8");
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function makeRr(name: string, rtype: number, rdata: Buffer): Buffer {
  const hdr = Buffer.alloc(10);
  hdr.writeUInt16BE(rtype, 0);
  hdr.writeUInt16BE(1, 2); // IN
  hdr.writeUInt32BE(120, 4); // TTL
  hdr.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([encodeName(name), hdr, rdata]);
}

describe("mdnsDiscovery", () => {
  it("builds a valid RFC 6762 PTR query for _pylotos._tcp.local.", () => {
    const pkt = buildMdnsPtrQuery();
    expect(pkt.readUInt16BE(4)).toBe(1); // QDCOUNT = 1
    expect(pkt.toString("ascii")).toContain("_pylotos");
  });

  it("parses PTR + SRV + TXT + A mDNS responses into PylotDevice entries", () => {
    const inst = "cardputer._pylotos._tcp.local.";
    const host = "pylotos-cardputer.local.";
    const ptr = makeRr("_pylotos._tcp.local.", 12, encodeName(inst));
    const srvHead = Buffer.alloc(6);
    srvHead.writeUInt16BE(8266, 4);
    const srv = makeRr(inst, 33, Buffer.concat([srvHead, encodeName(host)]));
    const txtPairs = ["board=m5stack_cardputer_adv", "chip=esp32s3", "ver=0.2.0"];
    const txtData = Buffer.concat(txtPairs.map((s) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s, "utf8")])));
    const txt = makeRr(inst, 16, txtData);
    const aRec = makeRr(host, 1, Buffer.from([192, 168, 1, 77]));

    const header = Buffer.alloc(12);
    header.writeUInt16BE(4, 6); // ANCOUNT = 4
    const packet = Buffer.concat([header, ptr, srv, txt, aRec]);

    const parsed = parseMdnsPacket(packet);
    const devices = recordsToDevices(parsed);
    expect(devices).toHaveLength(1);
    expect(devices[0].host).toBe("192.168.1.77");
    expect(devices[0].port).toBe(8266);
    expect(devices[0].boardId).toBe("m5stack_cardputer_adv");
    expect(devices[0].chip).toBe("esp32s3");
    expect(devices[0].version).toBe("0.2.0");
  });

  it("parses host specifications with scheme and optional port", () => {
    expect(parseHostSpec("pylotos.local")).toEqual({ host: "pylotos.local", port: 8266, scheme: "http" });
    expect(parseHostSpec("https://10.0.0.5:8443/api")).toEqual({ host: "10.0.0.5", port: 8443, scheme: "https" });
  });
});
