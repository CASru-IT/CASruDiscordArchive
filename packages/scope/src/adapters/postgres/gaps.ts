import type { Database, Transaction } from "@casru/db";
import { desc, eq, sql } from "drizzle-orm";
import { missed } from "../../domain/gap.js";
import { type CaptureGap, decide, type Guild } from "../../domain/selection.js";
import { checkpoints, gaps } from "./schema.js";

// A committed database write is the checkpoint. During a failure the last good snapshot is retained.
export async function checkpoint(
  tx: Transaction,
  guilds: Guild[],
  interrupted: boolean,
  confirmed?: Date,
) {
  const id = "gateway";
  const current = guilds.flatMap((g) =>
    g.nodes
      .filter((node) => node.kind !== "category" && decide(g, node.id) === "included")
      .map((node) => ({ guildId: g.id, channelId: node.id })),
  );
  const [last] = await tx.select().from(checkpoints).where(eq(checkpoints.id, id)).for("update");
  const [clock] = await tx.execute(
    sql`select floor(extract(epoch from clock_timestamp())*1000) as ms`,
  );
  const at = new Date(Number(clock?.ms));
  // Read the previous acknowledgement before replacing it: the current one
  // may already be from the new connection. Persist both in the same transaction.
  const ackId = "gateway-ack";
  const [ack] = confirmed
    ? await tx.select().from(checkpoints).where(eq(checkpoints.id, ackId))
    : [];
  const period = missed(last?.at, at, interrupted, ack?.at);
  if (last && period) {
    const places = new Map(
      [...(ack?.places ?? []), ...last.places, ...current].map((p) => [
        p.guildId + "/" + p.channelId,
        p,
      ]),
    );
    if (places.size) await tx.insert(gaps).values({ ...period, places: [...places.values()] });
  }
  if (confirmed && ack?.at.getTime() !== confirmed.getTime()) {
    const record = { id: ackId, at: confirmed, places: current };
    await tx
      .insert(checkpoints)
      .values(record)
      .onConflictDoUpdate({ target: checkpoints.id, set: record });
  }
  const entry = { id, at, places: current };
  await tx
    .insert(checkpoints)
    .values(entry)
    .onConflictDoUpdate({ target: checkpoints.id, set: { at, places: current } });
}
export async function listGaps(db: Database): Promise<CaptureGap[]> {
  const rows = await db.select().from(gaps).orderBy(desc(gaps.to));
  return rows.map(({ from, to, places }) => ({
    from: from.toISOString(),
    to: to.toISOString(),
    places,
  }));
}
