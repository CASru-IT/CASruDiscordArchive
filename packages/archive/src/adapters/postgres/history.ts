import type { Database, Transaction } from "@casru/db";
import { and, eq, type SQL } from "drizzle-orm";
import { visible } from "./access.js";
import { currentReactions, reactionChanges } from "./reactions.js";
import { messages } from "./schema.js";
import { readVersions } from "./version-rows.js";

async function versionsOf(db: Database | Transaction, id: string, visibility?: SQL) {
  const record = await readVersions(db, id, visibility, "desc");
  return (record?.versions ?? []).map(({ attachments, ...version }) => ({
    ...version,
    attachments: attachments.map(({ key: _key, ...file }) => file),
  }));
}

export function history(db: Database, guildId: string, channelId: string, id: string) {
  return versionsOf(db, id, visible(db, guildId, channelId));
}

export async function reactionDetail(db: Database, guildId: string, channelId: string, id: string) {
  return db.transaction(
    async (tx) => {
      const [post] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(visible(tx, guildId, channelId), eq(messages.id, id)));
      if (!post) return;
      return {
        reactions: (await currentReactions(tx, [id])).get(id) ?? [],
        history: await reactionChanges(tx, id),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export function readForIndex(db: Database, id: string) {
  return db.transaction(
    async (tx) => {
      const [post] = await tx
        .select({
          id: messages.id,
          guildId: messages.guildId,
          channelId: messages.channelId,
          author: messages.author,
          createdAt: messages.createdAt,
          deletedAt: messages.deletedAt,
          current: messages.current,
        })
        .from(messages)
        .where(eq(messages.id, id));
      if (!post) return { id, erased: true as const };
      const rows = await versionsOf(tx, id);
      if (!rows.some((v) => v.current)) throw Error("現在の版がありません");
      const versions = rows
        .sort((a, b) => a.revision - b.revision)
        .map(({ revision, at, content, attachments }) => ({
          revision,
          at,
          content,
          files: attachments,
        }));
      return { ...post, versions };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
