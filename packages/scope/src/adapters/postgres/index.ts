import type { Database, Transaction } from "@casru/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { type Guild, type Rule, reopenedIds, type SourceChange } from "../../domain/selection.js";
import { channels, guilds, rules } from "./schema.js";

export { listGaps } from "./gaps.js";

import { checkpoint } from "./gaps.js";

function identity(guildId: string, id: string) {
  return and(eq(channels.guildId, guildId), eq(channels.id, id));
}
export async function readGuild(
  db: Transaction,
  id: string,
  lock: "share" | "update" = "share",
): Promise<Guild | undefined> {
  const [row] = await db.select().from(guilds).where(eq(guilds.id, id)).for(lock);
  if (!row) return;
  const list = await db
    .select({ channel: channels, rule: rules.rule })
    .from(channels)
    .leftJoin(rules, and(eq(channels.guildId, rules.guildId), eq(channels.id, rules.id)))
    .where(eq(channels.guildId, id))
    // Ids are stored as text; shorter ones are older.
    .orderBy(asc(channels.position), asc(sql`length(${channels.id})`), asc(channels.id));
  return {
    id,
    name: row.name,
    icon: row.icon,
    source: row.source,
    enabledSince: row.enabledSince?.toISOString() ?? null,
    nodes: list.map(
      ({ channel: { id, name, kind, accessible, removed, parentId, since }, rule }) => ({
        id,
        name,
        kind,
        accessible,
        removed,
        parentId,
        rule: rule ?? "inherit",
        since: since?.toISOString() ?? null,
      }),
    ),
  };
}
export function listGuilds(db: Database) {
  return db.transaction(readGuilds);
}
export function captureCheckpoint(db: Database, interrupted: boolean, confirmed?: Date) {
  return db.transaction(async (tx) => checkpoint(tx, await readGuilds(tx), interrupted, confirmed));
}
async function readGuilds(tx: Transaction) {
  const rows = await tx.select({ id: guilds.id }).from(guilds).orderBy(asc(guilds.id));
  const result: Guild[] = [];
  for (const { id } of rows) {
    const guild = await readGuild(tx, id);
    if (guild) result.push(guild);
  }
  return result;
}

async function markReopened(tx: Transaction, before: Guild) {
  if (!before.enabledSince) return;
  const after = await readGuild(tx, before.id);
  if (!after) return;
  const since = new Date();
  for (const id of reopenedIds(before, after)) {
    await tx.update(channels).set({ since }).where(identity(before.id, id));
  }
}
export function discover(
  db: Database,
  guild: Pick<Guild, "name" | "id" | "icon"> & {
    nodes: Omit<Guild["nodes"][number], "rule" | "since" | "removed">[];
  },
) {
  return db.transaction(async (tx) => {
    const { id, name, icon = null } = guild;
    await tx
      .insert(guilds)
      .values({ id, name, icon })
      .onConflictDoUpdate({ target: guilds.id, set: { name, icon } });
    const before = await readGuild(tx, id, "update");
    await tx.update(guilds).set({ source: "available" }).where(eq(guilds.id, id));
    // A discovery is a complete snapshot. Missing channels remain readable but cannot receive new events.
    await tx.update(channels).set({ accessible: false }).where(eq(channels.guildId, id));
    for (const node of guild.nodes) {
      await tx
        .insert(channels)
        .values({ ...node, guildId: id })
        .onConflictDoUpdate({
          target: [channels.guildId, channels.id],
          set: {
            name: node.name,
            kind: node.kind,
            parentId: node.parentId,
            accessible: node.accessible,
            position: node.position ?? null,
            removed: false,
          },
        });
    }
    if (before) await markReopened(tx, before);
  });
}

// A thread listing is partial. It must not replace a snapshot or restore revoked access.
export async function addThreads(
  tx: Transaction,
  guildId: string,
  parentId: string,
  threads: { id: string; name: string }[],
) {
  for (let i = 0; i < threads.length; i += 500) {
    await tx
      .insert(channels)
      .values(
        threads.slice(i, i + 500).map(({ id, name }) => ({
          id,
          name,
          parentId,
          guildId,
          kind: "thread" as const,
          accessible: true,
        })),
      )
      .onConflictDoNothing();
  }
}

// Never discard a recorded hierarchy or infer message deletion from loss of access.
export function markSource(db: Database, change: SourceChange) {
  return db.transaction(async (tx) => {
    const { guildId, state } = change;
    if (state !== "removed") {
      await tx.update(guilds).set({ source: state }).where(eq(guilds.id, guildId));
      return;
    }
    await tx.select({ id: guilds.id }).from(guilds).where(eq(guilds.id, guildId)).for("update");
    await tx
      .update(channels)
      .set({ removed: true, accessible: false })
      .where(identity(guildId, change.channelId));
  });
}

export function enable(db: Database, id: string, enabled: boolean) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(guilds).where(eq(guilds.id, id)).for("update");
    if (!row) return false;
    if (Boolean(row.enabledSince) !== enabled)
      await tx
        .update(guilds)
        .set({ enabledSince: enabled ? new Date() : null })
        .where(eq(guilds.id, id));
    return true;
  });
}
export function setRule(db: Database, guildId: string, id: string, rule: Rule) {
  return db.transaction(async (tx) => {
    const before = await readGuild(tx, guildId, "update");
    if (!before?.nodes.some((n) => n.id === id && n.kind !== "thread")) return false;
    if (rule === "inherit")
      await tx.delete(rules).where(and(eq(rules.guildId, guildId), eq(rules.id, id)));
    else
      await tx
        .insert(rules)
        .values({ guildId, id, rule })
        .onConflictDoUpdate({ target: [rules.guildId, rules.id], set: { rule } });
    await markReopened(tx, before);
    return true;
  });
}
