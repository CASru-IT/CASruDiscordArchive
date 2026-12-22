import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { expect, it } from "vitest";
import { readManifest } from "./manifest";

async function archive(manifest?: string, messages = true) {
  const writer = new ZipWriter(new BlobWriter(), { zip64: true, useWebWorkers: false });
  if (messages) await writer.add("messages.json", new TextReader("[]"));
  if (manifest !== undefined) await writer.add("manifest.json", new TextReader(manifest));
  return writer.close();
}
const base = { source: "hierarchy", selection: [{ guildId: "1", nodeId: "2" }], messageCount: 0 };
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
