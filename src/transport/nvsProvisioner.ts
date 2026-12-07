import { crc32 } from "./pyfbDecoder";

export const NVS_PARTITION_OFFSET = 0x9000;
export const NVS_PARTITION_SIZE = 0x6000; // 24 KiB (6 x 4096-byte sectors)
const NVS_PAGE_SIZE = 4096;
const NVS_VERSION_V2 = 0xfe;
const NVS_PAGE_ACTIVE = 0xfffffffe;
const ITEM_TYPE_U8 = 0x01;
const ITEM_TYPE_SZ = 0x21;
const CHUNK_ANY = 0xff;
const NVS_NAMESPACE = "pylotos";
const NVS_KEY = "cfg";

function espCrc32(data: Uint8Array): number {
  // Matches `zlib.crc32(data, 0xFFFFFFFF) & 0xFFFFFFFF` used by tools/provision.py
  return crc32(data, 0xffffffff);
}

function packKey(name: string): Buffer {
  const raw = Buffer.from(name, "utf8");
  if (raw.length > 15) {
    throw new Error(`NVS key '${name}' exceeds 15-byte ESP-IDF limit`);
  }
  const out = Buffer.alloc(16, 0);
  raw.copy(out, 0);
  return out;
}

function markEntriesWritten(page: Buffer, startEntry: number, count: number): void {
  for (let idx = startEntry; idx < startEntry + count; idx++) {
    const byteIdx = 32 + (idx >> 2);
    const bitShift = (idx & 3) * 2;
    page[byteIdx] &= ~(1 << bitShift);
  }
}

function packItemWithCrc(
  nsIndex: number,
  datatype: number,
  span: number,
  chunkIdx: number,
  key: string,
  data8: Buffer,
): Buffer {
  if (data8.length !== 8) {
    throw new Error("NVS item inline data field must be exactly 8 bytes");
  }
  const head4 = Buffer.from([nsIndex & 0xff, datatype & 0xff, span & 0xff, chunkIdx & 0xff]);
  const key16 = packKey(key);
  const crc = espCrc32(Buffer.concat([head4, key16, data8]));
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32LE(crc, 0);
  return Buffer.concat([head4, crcBuf, key16, data8]);
}

/**
 * Generate a bit-exact 24 KiB ESP-IDF NVS v2 partition binary containing `pylotos/cfg` JSON.
 */
export function buildNvsPartition(configObj: Record<string, unknown>): Buffer {
  const jsonStr = JSON.stringify(configObj);
  const strPayload = Buffer.concat([Buffer.from(jsonStr, "utf8"), Buffer.from([0x00])]);
  const dataEntries = Math.ceil(strPayload.length / 32);
  const strSpan = 1 + dataEntries;
  if (1 + strSpan > 126) {
    throw new Error(`Config JSON (${strPayload.length} B) exceeds single NVS page capacity`);
  }

  const partition = Buffer.alloc(NVS_PARTITION_SIZE, 0xff);
  const page = Buffer.alloc(NVS_PAGE_SIZE, 0xff);

  // Page header (32 bytes): state (u32), seq (u32), version (u8), unused[19] (0xFF), crc (u32)
  page.writeUInt32LE(NVS_PAGE_ACTIVE, 0);
  page.writeUInt32LE(0, 4);
  page[8] = NVS_VERSION_V2;
  const hdrCrc = espCrc32(page.subarray(4, 28));
  page.writeUInt32LE(hdrCrc, 28);

  // Entry 0: Namespace "pylotos" -> index 1
  const nsData = Buffer.alloc(8, 0xff);
  nsData[0] = 1;
  const nsItem = packItemWithCrc(0, ITEM_TYPE_U8, 1, CHUNK_ANY, NVS_NAMESPACE, nsData);
  nsItem.copy(page, 64);
  markEntriesWritten(page, 0, 1);

  // Entry 1..1+dataEntries: String key "cfg"
  const strData = Buffer.alloc(8, 0xff);
  strData.writeUInt16LE(strPayload.length, 0);
  strData.writeUInt16LE(0xffff, 2);
  strData.writeUInt32LE(espCrc32(strPayload), 4);
  const strItem = packItemWithCrc(1, ITEM_TYPE_SZ, strSpan, CHUNK_ANY, NVS_KEY, strData);
  strItem.copy(page, 64 + 32);

  const paddedPayload = Buffer.alloc(dataEntries * 32, 0xff);
  strPayload.copy(paddedPayload, 0);
  paddedPayload.copy(page, 64 + 64);
  markEntriesWritten(page, 1, strSpan);

  page.copy(partition, 0);
  return partition;
}

/**
 * Patch a merged `*-full.bin` image in-memory at `0x9000 - flashOffset` with an NVS v2 partition.
 */
export function patchFullBinaryWithNvs(
  fullBin: Buffer,
  configObj: Record<string, unknown>,
  flashOffset: number,
): Buffer {
  const nvs = buildNvsPartition(configObj);
  const relOffset = NVS_PARTITION_OFFSET - flashOffset;
  if (relOffset < 0 || relOffset + nvs.length > fullBin.length) {
    throw new Error(
      `NVS target range [0x${relOffset.toString(16)}..0x${(relOffset + nvs.length).toString(16)}] out of binary bounds (${fullBin.length} B)`,
    );
  }
  const out = Buffer.from(fullBin);
  nvs.copy(out, relOffset);
  return out;
}
