import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { expect, it } from "vitest";
import { readManifest } from "./manifest";

async function archive(manifest?: string) {
  const writer = new ZipWriter(new BlobWriter(), { zip64: true, useWebWorkers: false });
  await writer.add("messages.json", new TextReader("[]"));
  if (manifest !== undefined) await writer.add("manifest.json", new TextReader(manifest));
  return writer.close();
}
const signal = () => new AbortController().signal;
it("ZIP64のmanifestを読み完全保存を確認する", async () => {
  const zip = await archive(
    JSON.stringify({ version: 1, complete: true, indexPending: false, missingAttachments: [] }),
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
  "x".repeat(1024 * 1024 + 1),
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
