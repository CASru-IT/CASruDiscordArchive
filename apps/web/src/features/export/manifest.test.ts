import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { expect, it } from "vitest";
import { readManifest } from "./manifest";

async function archive(manifest?: string, messages = true) {
  const writer = new ZipWriter(new BlobWriter(), { zip64: true, useWebWorkers: false });
  if (messages) await writer.add("messages.json", new TextReader("[]"));
  if (manifest !== undefined) await writer.add("manifest.json", new TextReader(manifest));
  return writer.close();
}
const base = {
  source: "hierarchy",
  exportedAt: "2026-01-01T00:00:00.000Z",
  selection: [{ guildId: "1", nodeId: "2" }],
  places: [{ guildId: "1", channelId: "2" }],
  includeThreads: true,
  messageCount: 0,
  fileCount: 0,
};
it.each([
  { selection: [] },
  { selection: [{ guildId: "", nodeId: null }] },
  { places: [{ guildId: "1", channelId: null }] },
  { places: "bad" },
  { includeThreads: "false" },
  { fileCount: -1 },
  { fileCount: 1 },
  { exportedAt: "bad" },
])("不正な出力情報を完全保存としない %j", async (patch) => {
  const zip = await archive(
    JSON.stringify({
      ...base,
      version: 1,
      complete: true,
      indexPending: false,
      missingAttachments: [],
      ...patch,
    }),
  );
  expect(await readManifest(zip, signal())).toEqual({ status: "unverified" });
});
const signal = () => new AbortController().signal;
it("ZIP64のmanifestを読み完全保存を確認する", async () => {
  const zip = await archive(
    JSON.stringify({
      ...base,
      version: 1,
      complete: true,
      indexPending: false,
      missingAttachments: [],
    }),
  );
  expect(await readManifest(zip, signal())).toEqual({
    status: "saved",
    missingFiles: [],
    indexPending: false,
  });
});
it("未保存添付と索引の反映待ちを返す", async () => {
  const missing = [{ messageId: "1", attachmentId: "2", name: "a", status: "oversize" }];
  const zip = await archive(
    JSON.stringify({
      ...base,
      version: 1,
      complete: false,
      indexPending: true,
      missingAttachments: missing,
    }),
  );
  expect(await readManifest(zip, signal())).toEqual({
    status: "saved",
    missingFiles: missing,
    indexPending: true,
  });
});
it.each([
  undefined,
  "broken",
  JSON.stringify({ version: 1, complete: true, indexPending: false, missingAttachments: [{}] }),
  "x".repeat(8 * 1024 * 1024 + 1),
])("manifestが欠損、不正または上限超過なら未確認", async (value) => {
  expect(await readManifest(await archive(value), signal())).toEqual({ status: "unverified" });
});
it("中断後は保存成功としない", async () => {
  const controller = new AbortController();
  controller.abort();
  expect(await readManifest(await archive("{}"), controller.signal)).toEqual({
    status: "interrupted",
  });
});

it("対象と投稿数がない完全manifestは未確認", async () => {
  const value = { version: 1, complete: true, indexPending: false, missingAttachments: [] };
  expect(await readManifest(await archive(JSON.stringify(value)), signal())).toEqual({
    status: "unverified",
  });
});
it("messages.jsonがないZIPは未確認", async () => {
  const value = {
    ...base,
    version: 1,
    complete: true,
    indexPending: false,
    missingAttachments: [],
  };
  expect(await readManifest(await archive(JSON.stringify(value), false), signal())).toEqual({
    status: "unverified",
  });
});
it("1万件の欠損を含む大きな正常manifestを読む", async () => {
  const missing = Array.from({ length: 10000 }, (_, i) => ({
    messageId: String(i),
    attachmentId: String(i),
    name: "合成添付ファイル名".repeat(3),
    status: "oversize",
  }));
  const value = {
    ...base,
    version: 1,
    complete: false,
    indexPending: false,
    missingAttachments: missing,
  };
  expect(await readManifest(await archive(JSON.stringify(value)), signal())).toEqual({
    status: "saved",
    missingFiles: missing,
    indexPending: false,
  });
});

it.skipIf(!process.env.CASRU_MEASURE_ZIP)("多数添付ZIP64の部分読み取りを計測する", async () => {
  const { Uint8ArrayReader } = await import("@zip.js/zip.js");
  const writer = new ZipWriter(new BlobWriter(), { zip64: true, useWebWorkers: false });
  const payload = new Uint8Array(65536).fill(42);
  for (let i = 0; i < 1000; i++)
    await writer.add(`files/${i}/1`, new Uint8ArrayReader(payload), { level: 0 });
  await writer.add("messages.json", new TextReader("[]"));
  const missing = Array.from({ length: 10000 }, (_, i) => ({
    messageId: String(i),
    attachmentId: String(i),
    name: "合成添付ファイル名".repeat(3),
    status: "oversize",
  }));
  const json = JSON.stringify({
    ...base,
    version: 1,
    complete: false,
    indexPending: false,
    missingAttachments: missing,
  });
  await writer.add(
    "manifest.json",
    new TextReader(JSON.stringify({ ...JSON.parse(json), fileCount: 1000 })),
  );
  const source = await writer.close();
  let read = 0;
  let peak = process.memoryUsage().heapUsed;
  const sample = () => {
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  };
  class MeasuredBlob extends Blob {
    override slice(start?: number, end?: number, type?: string): Blob {
      const part = super.slice(start, end, type);
      const arrayBuffer = part.arrayBuffer.bind(part);
      part.arrayBuffer = async () => {
        const data = await arrayBuffer();
        read += data.byteLength;
        sample();
        return data;
      };
      const stream = part.stream.bind(part);
      part.stream = () =>
        stream().pipeThrough(
          new TransformStream({
            transform(chunk, controller) {
              read += chunk.byteLength;
              sample();
              controller.enqueue(chunk);
            },
          }),
        );
      return part;
    }
  }
  const file = new MeasuredBlob([source]);
  globalThis.gc?.();
  const baseline = process.memoryUsage().heapUsed;
  peak = baseline;
  const timer = setInterval(sample, 1);
  const result = await readManifest(file, signal());
  sample();
  clearInterval(timer);
  console.log(
    JSON.stringify({
      archiveBytes: file.size,
      manifestBytes: Buffer.byteLength(json),
      sourceReadBytes: read,
      heapBaseline: baseline,
      sampledHeapPeak: peak,
      sampledHeapIncrease: peak - baseline,
      entries: 1002,
      status: result.status,
    }),
  );
  expect(result.status).toBe("saved");
  expect(read).toBeLessThan(file.size / 2);
});
it("検索結果ZIPの反映待ちを読み取る", async () => {
  const zip = await archive(
    JSON.stringify({
      ...base,
      source: "search",
      version: 1,
      complete: false,
      indexPending: true,
      missingAttachments: [],
    }),
  );
  expect(await readManifest(zip, signal())).toEqual({
    status: "saved",
    missingFiles: [],
    indexPending: true,
  });
});
