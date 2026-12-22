import { BlobReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import type { ExportOutcome, MissingFile } from "./contract";

const limit = 1024 * 1024;
class BoundedReader extends BlobReader {
  private readBytes = 0;
  override async readUint8Array(offset: number, length: number) {
    this.readBytes += length;
    if (length > 8 * limit || this.readBytes > 16 * limit)
      throw new Error("ZIPの検査上限を超えました");
    return super.readUint8Array(offset, length);
  }
}

class BoundedWriter extends Uint8ArrayWriter {
  private written = 0;
  override async writeUint8Array(bytes: Uint8Array) {
    this.written += bytes.length;
    if (this.written > limit) throw new Error("manifestの上限を超えました");
    await super.writeUint8Array(bytes);
  }
}

export async function readManifest(file: Blob, signal: AbortSignal): Promise<ExportOutcome> {
  const zip = new ZipReader(new BoundedReader(file), { useWebWorkers: false });
  try {
    let found: Awaited<ReturnType<typeof zip.getEntries>>[number] | undefined;
    let count = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      if (signal.aborted) return { status: "interrupted" };
      if (++count > 100000) throw new Error("項目数の上限を超えました");
      if (entry.filename === "manifest.json") {
        if (found) throw new Error("manifestが重複しています");
        found = entry;
      }
    }
    if (
      !found ||
      found.directory ||
      found.uncompressedSize > limit ||
      found.compressedSize > limit ||
      !found.getData
    )
      throw new Error("manifestを読めません");
    const bytes = await found.getData(new BoundedWriter(), {
      checkSignature: true,
      useWebWorkers: false,
    });
    if (signal.aborted) return { status: "interrupted" };
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!data || typeof data !== "object") throw new Error("manifestが不正です");
    const value = data as Record<string, unknown>;
    if (
      value.version !== 1 ||
      typeof value.complete !== "boolean" ||
      typeof value.indexPending !== "boolean" ||
      !Array.isArray(value.missingAttachments)
    )
      throw new Error("manifestが不正です");
    const missing = value.missingAttachments;
    if (
      !missing.every((item: unknown) => {
        if (!item || typeof item !== "object") return false;
        const entry = item as Record<string, unknown>;
        return (
          typeof entry.messageId === "string" &&
          typeof entry.attachmentId === "string" &&
          typeof entry.name === "string" &&
          typeof entry.status === "string" &&
          ["missing", "pending", "failed", "oversize", "excluded", "interrupted", "full"].includes(
            entry.status,
          )
        );
      })
    )
      throw new Error("欠損情報が不正です");
    if (value.complete !== (!value.indexPending && missing.length === 0))
      throw new Error("完了状態が不正です");
    return {
      status: "saved",
      missingFiles: missing as MissingFile[],
      indexPending: value.indexPending,
    };
  } catch {
    return { status: signal.aborted ? "interrupted" : "unverified" };
  } finally {
    await zip.close();
  }
}
