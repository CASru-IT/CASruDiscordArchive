import { BlobReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import type { ExportOutcome, MissingFile } from "./contract";

const limit = 8 * 1024 * 1024;
class BoundedReader extends BlobReader {
  private readBytes = 0;
  override async readUint8Array(offset: number, length: number) {
    this.readBytes += length;
    if (length > 16 * 1024 * 1024 || this.readBytes > 32 * 1024 * 1024)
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

function validId(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}
function validLocation(value: unknown, key: "nodeId" | "channelId") {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    validId(item.guildId) && (validId(item[key]) || (key === "nodeId" && item.nodeId === null))
  );
}

export async function readManifest(file: Blob, signal: AbortSignal): Promise<ExportOutcome> {
  const zip = new ZipReader(new BoundedReader(file), { useWebWorkers: false });
  try {
    let found: Awaited<ReturnType<typeof zip.getEntries>>[number] | undefined;
    let count = 0;
    let messages = false;
    let fileCount = 0;
    for await (const entry of zip.getEntriesGenerator({ signal })) {
      if (signal.aborted) return { status: "interrupted" };
      if (++count > 100000) throw new Error("項目数の上限を超えました");
      if (!entry.directory && /^files\/[^/]+\/[^/]+$/.test(entry.filename)) fileCount++;
      if (entry.filename === "messages.json") {
        if (messages || entry.directory) throw new Error("messagesが不正です");
        messages = true;
      }
      if (entry.filename === "manifest.json") {
        if (found) throw new Error("manifestが重複しています");
        found = entry;
      }
    }
    if (
      !messages ||
      !found ||
      found.directory ||
      found.uncompressedSize > limit ||
      found.compressedSize > limit ||
      !found.getData
    )
      throw new Error("manifestを読めません");
    const bytes = await found.getData(new BoundedWriter(), {
      signal,
      checkSignature: true,
      useWebWorkers: false,
    });
    if (signal.aborted) return { status: "interrupted" };
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!data || typeof data !== "object") throw new Error("manifestが不正です");
    const value = data as Record<string, unknown>;
    if (
      value.version !== 1 ||
      (value.source !== "hierarchy" && value.source !== "search") ||
      !Array.isArray(value.selection) ||
      value.selection.length === 0 ||
      !value.selection.every((item: unknown) => validLocation(item, "nodeId")) ||
      !Array.isArray(value.places) ||
      !value.places.every((item: unknown) => validLocation(item, "channelId")) ||
      typeof value.includeThreads !== "boolean" ||
      typeof value.exportedAt !== "string" ||
      new Date(value.exportedAt).toISOString() !== value.exportedAt ||
      value.fileCount !== fileCount ||
      !Number.isSafeInteger(value.messageCount) ||
      (value.messageCount as number) < 0 ||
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
    try {
      await zip.close();
    } catch {
      /* cleanup must not hide the result */
    }
  }
}
