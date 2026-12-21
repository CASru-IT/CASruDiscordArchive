import type { Attachment, AttachmentState } from "../domain/attachments.js";

export type Bytes = AsyncIterable<Uint8Array>;
export type IncomingFile = Attachment & { open: () => Promise<Bytes> };
export type Storage = {
  write: (key: string, bytes: Bytes, size: number) => Promise<void>;
  read: (key: string) => Promise<Bytes>;
  remove: (key: string) => Promise<void>;
};
export type Transfer = { messageId: string; key: string; file: IncomingFile };

export async function copyFile(storage: Storage, transfer: Transfer): Promise<AttachmentState> {
  try {
    const { key, file } = transfer;
    await storage.write(key, await file.open(), file.size);
    return "saved";
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOSPC" || error.code === "EDQUOT")
    )
      return "full";
    return "failed";
  }
}
