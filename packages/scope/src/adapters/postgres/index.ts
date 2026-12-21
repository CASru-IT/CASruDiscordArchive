import type { Database, Transaction } from "@casru/db";
import { and, asc, eq } from "drizzle-orm";
import { decide, type Guild, type Rule } from "../../domain/selection.js";
import { channels, guilds, rules } from "./schema.js";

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
    .orderBy(asc(channels.id));
  return {
    id,
    name: row.name,
    enabledSince: row.enabledSince?.toISOString() ?? null,
    nodes: list.map(({ channel: { id, name, kind, accessible, parentId, since }, rule }) => ({
      id,
      name,
      kind,
      accessible,
      parentId,
      rule: rule ?? "inherit",
      since: since?.toISOString() ?? null,
    })),
  };
}
export function listGuilds(db: Database) {
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: guilds.id }).from(guilds).orderBy(asc(guilds.id));
    const result: Guild[] = [];
    for (const { id } of rows) {
      const guild = await readGuild(tx, id);
      if (guild) result.push(guild);
    }
    return result;
  });
}

async function markReopened(tx: Transaction, before: Guild) {
  if (!before.enabledSince) return;
  const after = await readGuild(tx, before.id);
  if (!after) return;
  const since = new Date();
  for (const node of after.nodes) {
    if (decide(before, node.id) !== "included" && decide(after, node.id) === "included") {
      await tx.update(channels).set({ since }).where(identity(before.id, node.id));
    }
  }
}
export function discover(
  db: Database,
  guild: Pick<Guild, "name" | "id"> & { nodes: Omit<Guild["nodes"][number], "rule" | "since">[] },
) {
  return db.transaction(async (tx) => {
    const { id, name } = guild;
    await tx
      .insert(guilds)
      .values({ id, name })
      .onConflictDoUpdate({ target: guilds.id, set: { name } });
    const before = await readGuild(tx, id, "update");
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
          },
        });
    }
    if (before) await markReopened(tx, before);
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
