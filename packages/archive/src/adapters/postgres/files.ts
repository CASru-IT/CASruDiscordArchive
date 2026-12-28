import { randomUUID } from "node:crypto";
import type { Database, Transaction } from "@casru/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  copyFile,
  type IncomingFile,
  type Storage,
  type Transfer,
} from "../../application/transfer.js";
import type { ArchivedFile } from "../../domain/attachments.js";
import {
  type AttachmentPolicy,
  disposition,
  normalizePolicy,
  unrestricted,
} from "../../domain/attachments.js";
import { allowed, lock, visible } from "./access.js";
import { discardUnpublished, retryRemovals } from "./erase.js";
import { recoverEmojis } from "./reactions.js";
import { cleanup, files, links, messages, outbox, policy } from "./schema.js";

export async function getPolicy(db: Database | Transaction): Promise<AttachmentPolicy> {
  const [row] = await db
    .select({ maxBytes: policy.maxBytes, excludedExtensions: policy.excludedExtensions })
    .from(policy)
    .where(eq(policy.id, 1));
  return row ?? unrestricted;
}
export async function setPolicy(db: Database, input: AttachmentPolicy) {
  const value = normalizePolicy(input);
  await db
    .insert(policy)
    .values({ id: 1, ...value })
    .onConflictDoUpdate({ target: policy.id, set: value });
  return value;
}
const fileKey = (messageId: string, id: string) =>
  and(eq(files.messageId, messageId), eq(files.id, id));

export async function reserveFiles(
  tx: Transaction,
  messageId: string,
  incoming: IncomingFile[],
  manual: boolean,
) {
  const transfers: Transfer[] = [];
  if (!incoming.length) return transfers;
  const config = await getPolicy(tx);
  const known = await tx
    .select({ id: files.id, status: files.status })
    .from(files)
    .where(eq(files.messageId, messageId));
  for (const file of incoming) {
    const { id, name, size } = file;
    const prior = known.find((row) => row.id === id);
    if (prior && (!manual || prior.status === "saved" || prior.status === "pending")) continue;
    const status = disposition(file, config);
    const key = status === "pending" ? randomUUID() : null;
    if (prior) await tx.update(files).set({ status, key }).where(fileKey(messageId, id));
    else await tx.insert(files).values({ messageId, id, name, size, status, key });
    if (key) transfers.push({ messageId, key, file });
  }
  return transfers;
}

export async function completeFiles(
  db: Database,
  storage: Storage,
  transfers: Transfer[],
  canTransfer: () => boolean = () => true,
) {
  for (const item of transfers) {
    const { messageId, key, file } = item;
    // No DB transaction spans a CDN request. A stale writer cannot publish against a replacement.
    const pending = and(
      fileKey(messageId, file.id),
      eq(files.key, key),
      eq(files.status, "pending"),
    );
    const [reservation] = await db.select({ id: files.id }).from(files).where(pending);
    if (!reservation) {
      // Erased while queued, before a writer received the reservation.
      await db.update(cleanup).set({ writing: false }).where(eq(cleanup.key, key));
      continue;
    }
    const status = canTransfer() ? await copyFile(storage, item) : "full";
    const published = await db.transaction(async (tx) => {
      await lock(tx, messageId);
      const [message] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.id, messageId), allowed(tx)));
      if (!message) return false;
      const changed = await tx
        .update(files)
        .set({ status, key: status === "saved" ? key : null })
        .where(pending)
        .returning({ id: files.id });
      if (!changed.length) return false;
      await tx
        .update(messages)
        .set({ inputAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(messages.id, messageId),
            sql`exists(select 1 from ${links} where ${links.messageId}=${messageId} and ${links.fileId}=${file.id} and ${links.revision}=${messages.current})`,
          ),
        );
      if (status !== "saved") await tx.insert(cleanup).values({ key }).onConflictDoNothing();
      await tx.insert(outbox).values({ id: messageId });
      return true;
    });
    if (!published || status !== "saved") {
      const [known] = await db
        .select({ id: files.id })
        .from(files)
        .where(and(fileKey(messageId, file.id), eq(files.key, key), eq(files.status, "saved")));
      if (!known) await discardUnpublished(db, storage, key);
    }
  }
}

// The single ingest process runs recovery before accepting events. It never retries a download.
export async function recoverFiles(db: Database, storage: Storage) {
  // After process restart no previous transfer can create a file for these keys.
  await db.update(cleanup).set({ writing: false }).where(eq(cleanup.writing, true));
  await retryRemovals(db, storage);
  await recoverEmojis(db, storage);
  const pending = await db
    .select({ key: files.key })
    .from(files)
    .where(eq(files.status, "pending"));
  for (const { key } of pending) {
    if (!key) continue;
    await storage.remove(key);
    await db
      .update(files)
      .set({ status: "interrupted", key: null })
      .where(and(eq(files.key, key), eq(files.status, "pending")));
  }
}

export const fileColumns = {
  id: files.id,
  name: files.name,
  size: files.size,
  status: files.status,
};
export const linkedFile = and(eq(links.messageId, files.messageId), eq(links.fileId, files.id));
// Only the files of the version each post shows now.
export async function currentFiles(db: Database, ids: string[]) {
  const found = new Map<string, ArchivedFile[]>();
  if (!ids.length) return found;
  const rows = await db
    .select({ post: messages.id, file: fileColumns })
    .from(messages)
    .innerJoin(links, and(eq(links.messageId, messages.id), eq(links.revision, messages.current)))
    .innerJoin(files, linkedFile)
    .where(inArray(messages.id, ids))
    .orderBy(files.id);
  for (const { post, file } of rows) found.set(post, [...(found.get(post) ?? []), file]);
  return found;
}
export async function findFile(
  db: Database,
  guildId: string,
  channelId: string,
  messageId: string,
  id: string,
) {
  const [row] = await db
    .select({ name: files.name, key: files.key, size: files.size })
    .from(files)
    .innerJoin(messages, eq(files.messageId, messages.id))
    .innerJoin(links, linkedFile)
    .where(and(visible(db, guildId, channelId), fileKey(messageId, id), eq(files.status, "saved")))
    .limit(1);
  if (!row?.key) return;
  return { name: row.name, key: row.key, size: row.size };
}
