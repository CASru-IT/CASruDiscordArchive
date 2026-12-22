import { strict as assert } from "node:assert";
import { crc32, inflateRawSync } from "node:zlib";

export function parseZip64(buf: Buffer) {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, "ZIP EOCD シグネチャが存在すること");
  const locatorOffset = eocdOffset - 20;
  let cdOffset: number;
  let entryCount: number;
  if (locatorOffset >= 0 && buf.readUInt32LE(locatorOffset) === 0x07064b50) {
    const zip64EocdOffset = Number(buf.readBigUInt64LE(locatorOffset + 8));
    assert.equal(buf.readUInt32LE(zip64EocdOffset), 0x06064b50);
    entryCount = Number(buf.readBigUInt64LE(zip64EocdOffset + 32));
    cdOffset = Number(buf.readBigUInt64LE(zip64EocdOffset + 48));
  } else {
    entryCount = buf.readUInt16LE(eocdOffset + 10);
    cdOffset = buf.readUInt32LE(eocdOffset + 16);
  }
  const entries = new Map<string, Buffer>();
  let pos = cdOffset;
  for (let n = 0; n < entryCount; n++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50);
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    let compSize = buf.readUInt32LE(pos + 20);
    let uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    let localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    const extra = buf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
    let ex = 0;
    while (ex + 4 <= extra.length) {
      const headerId = extra.readUInt16LE(ex);
      const dataSize = extra.readUInt16LE(ex + 2);
      if (headerId === 0x0001) {
        let off = ex + 4;
        if (uncompSize === 0xffffffff) {
          uncompSize = Number(extra.readBigUInt64LE(off));
          off += 8;
        }
        if (compSize === 0xffffffff) {
          compSize = Number(extra.readBigUInt64LE(off));
          off += 8;
        }
        if (localOffset === 0xffffffff) {
          localOffset = Number(extra.readBigUInt64LE(off));
        }
      }
      ex += 4 + dataSize;
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : inflateRawSync(raw);
    assert.equal(data.length, uncompSize);
    assert.equal(crc32(data) >>> 0, expectedCrc);
    entries.set(name, data);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
