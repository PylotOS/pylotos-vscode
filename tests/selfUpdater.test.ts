import * as http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { downloadBufferWithRedirects, fetchNightlyMeta } from "../src/utils/selfUpdater";

describe("selfUpdater", () => {
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/redirect-meta") {
        res.writeHead(302, { Location: "/real-meta.json" });
        res.end();
        return;
      }
      if (req.url === "/real-meta.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ shortSha: "abc1234", version: "0.1.0", vsixUrl: `http://127.0.0.1:${port}/fake.vsix` }));
        return;
      }
      if (req.url === "/fake.vsix") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(5000, 0x41)]));
        return;
      }
      res.writeHead(404);
      res.end();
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

  it("follows 302 redirects and parses nightly-meta.json + downloads binary .vsix", async () => {
    const meta = await fetchNightlyMeta(`http://127.0.0.1:${port}/redirect-meta`);
    expect(meta?.shortSha).toBe("abc1234");
    const buf = await downloadBufferWithRedirects(meta!.vsixUrl!);
    expect(buf[0]).toBe(0x50); // 'P'
    expect(buf[1]).toBe(0x4b); // 'K'
    expect(buf.length).toBeGreaterThan(4096);
  });
});
