import { describe, expect, it } from "vitest";
import { decodePyfbFrame } from "../src/transport/pyfbDecoder";

describe("pyfbDecoder", () => {
  it("decodes @@PYFB RLE-565 bands into exact RGB888 pixels and valid PNG", () => {
    // 4x2 screen filled with pure red (RGB565 0xF800 -> lo=0x00, hi=0xF8) using RLE run of 8 pixels
    // RLE control byte: 0x80 | (8 - 1) = 0x87, followed by 0x00, 0xF8
    const rle = Buffer.from([0x87, 0x00, 0xf8]);
    const payload = `@@PYFB:R,4,2,0,0,4,2,${rle.toString("base64")}\n`;
    const decoded = decodePyfbFrame(payload);

    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(2);
    expect(decoded.bandCount).toBe(1);
    expect(decoded.rgb24.length).toBe(4 * 2 * 3);
    // First pixel must be pure red (255, 0, 0)
    expect(decoded.rgb24[0]).toBe(255);
    expect(decoded.rgb24[1]).toBe(0);
    expect(decoded.rgb24[2]).toBe(0);
    // Valid PNG magic header
    expect(decoded.png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  });

  it("throws on payloads missing @@PYFB dimensions", () => {
    expect(() => decodePyfbFrame("not a frame")).toThrow(/No valid @@PYFB/);
  });
});
