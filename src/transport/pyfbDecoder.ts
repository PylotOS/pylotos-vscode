import * as zlib from "node:zlib";

export interface DecodedPyfbFrame {
  width: number;
  height: number;
  rgb24: Uint8Array;
  rgba32: Uint8Array;
  png: Buffer;
  bandCount: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Uint8Array, init = 0): number {
  let c = (init ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, payload: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);
  const crcInput = Buffer.concat([typeBuf, payload]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, payload, crcBuf]);
}

export function encodeRgb24ToPng(width: number, height: number, rgb24: Uint8Array): Buffer {
  if (width <= 0 || height <= 0) {
    throw new Error("PNG dimensions must be positive");
  }
  const rowBytes = width * 3;
  if (rgb24.length !== rowBytes * height) {
    throw new Error(`Expected ${rowBytes * height} RGB bytes, got ${rgb24.length}`);
  }
  const raw = Buffer.alloc((rowBytes + 1) * height);
  let dst = 0;
  for (let y = 0; y < height; y++) {
    raw[dst++] = 0;
    const src = y * rowBytes;
    raw.set(rgb24.subarray(src, src + rowBytes), dst);
    dst += rowBytes;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function rgb565ToRgb888(lo: number, hi: number): [number, number, number] {
  const px = lo | (hi << 8);
  const r5 = (px >> 11) & 0x1f;
  const g6 = (px >> 5) & 0x3f;
  const b5 = px & 0x1f;
  return [(r5 << 3) | (r5 >> 2), (g6 << 2) | (g6 >> 4), (b5 << 3) | (b5 >> 2)];
}

function decodeRle565(data: Uint8Array, expectedPixels: number): Uint8Array {
  const out = new Uint8Array(expectedPixels * 3);
  let pos = 0;
  let pxCount = 0;
  const n = data.length;
  while (pos < n && pxCount < expectedPixels) {
    const ctrl = data[pos++];
    const count = (ctrl & 0x7f) + 1;
    const take = Math.min(count, expectedPixels - pxCount);
    if ((ctrl & 0x80) !== 0) {
      if (pos + 2 > n) break;
      const [r, g, b] = rgb565ToRgb888(data[pos], data[pos + 1]);
      pos += 2;
      for (let i = 0; i < take; i++) {
        const off = pxCount * 3;
        out[off] = r;
        out[off + 1] = g;
        out[off + 2] = b;
        pxCount++;
      }
    } else {
      for (let i = 0; i < take; i++) {
        if (pos + 2 > n) break;
        const [r, g, b] = rgb565ToRgb888(data[pos], data[pos + 1]);
        pos += 2;
        const off = pxCount * 3;
        out[off] = r;
        out[off + 1] = g;
        out[off + 2] = b;
        pxCount++;
      }
    }
  }
  return out.subarray(0, pxCount * 3);
}

/**
 * Decode PylotOS `@@PYFB:R,...` RLE-565 bands from `/api/display/frame` or USB stream.
 */
export function decodePyfbFrame(payload: string | Buffer): DecodedPyfbFrame {
  const text = Buffer.isBuffer(payload) ? payload.toString("utf8") : payload;
  let scrW = 0;
  let scrH = 0;
  const bands: Array<{ bx: number; by: number; bw: number; bh: number; raw: Uint8Array }> = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("@@PYFB:R,")) {
      const rest = line.slice(9);
      const parts = rest.split(",");
      if (parts.length < 7) continue;
      const bwScr = parseInt(parts[0], 10);
      const bhScr = parseInt(parts[1], 10);
      const bx = parseInt(parts[2], 10);
      const by = parseInt(parts[3], 10);
      const bw = parseInt(parts[4], 10);
      const bh = parseInt(parts[5], 10);
      const b64 = parts.slice(6).join(",");
      if (bwScr > 0 && bhScr > 0) {
        scrW = bwScr;
        scrH = bhScr;
      }
      bands.push({ bx, by, bw, bh, raw: Buffer.from(b64, "base64") });
    } else if (line.startsWith("@@PYFB:S,")) {
      const parts = line.slice(9).split(",");
      if (parts.length >= 2) {
        const sw = parseInt(parts[0], 10);
        const sh = parseInt(parts[1], 10);
        if (sw > 0 && sh > 0) {
          scrW = sw;
          scrH = sh;
        }
      }
    }
  }

  if (scrW <= 0 || scrH <= 0) {
    throw new Error("No valid @@PYFB display frame dimensions found");
  }

  const rgb24 = new Uint8Array(scrW * scrH * 3);
  for (const band of bands) {
    if (band.bw <= 0 || band.bh <= 0) continue;
    const pixels = decodeRle565(band.raw, band.bw * band.bh);
    const total = Math.floor(pixels.length / 3);
    let idx = 0;
    for (let row = 0; row < band.bh; row++) {
      const py = band.by + row;
      if (py < 0 || py >= scrH) {
        idx += band.bw;
        continue;
      }
      for (let col = 0; col < band.bw; col++) {
        if (idx >= total) break;
        const pxX = band.bx + col;
        if (pxX >= 0 && pxX < scrW) {
          const dst = (py * scrW + pxX) * 3;
          const src = idx * 3;
          rgb24[dst] = pixels[src];
          rgb24[dst + 1] = pixels[src + 1];
          rgb24[dst + 2] = pixels[src + 2];
        }
        idx++;
      }
    }
  }

  const rgba32 = new Uint8Array(scrW * scrH * 4);
  for (let i = 0, j = 0; i < rgb24.length; i += 3, j += 4) {
    rgba32[j] = rgb24[i];
    rgba32[j + 1] = rgb24[i + 1];
    rgba32[j + 2] = rgb24[i + 2];
    rgba32[j + 3] = 255;
  }

  return {
    width: scrW,
    height: scrH,
    rgb24,
    rgba32,
    png: encodeRgb24ToPng(scrW, scrH, rgb24),
    bandCount: bands.length,
  };
}
