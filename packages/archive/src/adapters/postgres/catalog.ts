import type { Database, Transaction } from "@casru/db";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { lock } from "./access.js";
import { indexes, messages, outbox } from "./schema.js";

async function page(db: Database | Transaction, after: string, size: number) {
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(gt(messages.id, after))
    .orderBy(messages.id)
    .limit(size);
  return rows.map((row) => row.id);
}

export function indexCatalog(db: Database) {
  async function current() {
    const rows = await db
      .select()
      .from(indexes)
      .where(inArray(indexes.state, ["active", "building"]));
    const active = rows.find((row) => row.state === "active");
    if (!active) throw Error("参照先が未設定です");
    return { active, building: rows.find((row) => row.state === "building") };
  }
  async function building(tx: Transaction, name: string) {
    const [row] = await tx
      .select()
      .from(indexes)
      .where(and(eq(indexes.name, name), eq(indexes.state, "building")))
      .for("update");
    if (!row) throw Error("再構築の対象が変わりました");
    return row;
  }
  return {
    current,
    active: async () => (await current()).active.name,
    async prepared(name: string) {
      await db.update(indexes).set({ initialized: true }).where(eq(indexes.name, name));
    },
    async reserve(name: string) {
      await db.insert(indexes).values({ name, state: "building" }).onConflictDoNothing();
      const target = (await current()).building;
      if (!target) throw Error("再構築先がありません");
      return target;
    },
    async abandon(name: string) {
      const rows = await db
        .update(indexes)
        .set({ state: "failed", removeAfter: sql`now()+interval '1 minute'` })
        .where(and(eq(indexes.name, name), eq(indexes.state, "building")))
        .returning({ name: indexes.name });
      if (!rows.length) throw Error("再構築先が変わりました");
    },
    async pendingBatch() {
      const [row] = await db.execute<{ until: string }>(sql`select now()::text as until`);
      if (!row) throw Error("DBの時刻を取得できません");
      return async () =>
        (
          await db
            .select({ sequence: outbox.sequence })
            .from(outbox)
            .where(and(eq(outbox.attempts, 0), sql`${outbox.next}<=${row.until}::timestamptz`))
            .limit(1)
        ).length > 0;
    },
    ids: (after: string) => page(db, after, 100),
    enqueue(name: string, size = 100) {
      return db.transaction(async (tx) => {
        const row = await building(tx, name);
        if (row.scanned) return false;
        if (!row.initialized) throw Error("索引の準備が未完了です");
        const ids = await page(tx, row.cursor ?? "", size);
        // Serialize sequence allocation with edits and erasure, before inserting any jobs.
        for (const id of ids) await lock(tx, id);
        if (ids.length) await tx.insert(outbox).values(ids.map((id) => ({ id })));
        await tx
          .update(indexes)
          .set({ cursor: ids.at(-1) ?? row.cursor, scanned: ids.length < size })
          .where(eq(indexes.name, name));
        return ids.length === size;
      });
    },
    finish(name: string, ok: boolean) {
      return db.transaction(async (tx) => {
        const row = await building(tx, name);
        if (!row.scanned || !row.initialized) throw Error("投入が未完了です");
        const removeAfter = sql`now()+interval '1 minute'`;
        if (ok)
          await tx
            .update(indexes)
            .set({ state: "retired", removeAfter })
            .where(eq(indexes.state, "active"));
        await tx
          .update(indexes)
          .set(ok ? { state: "active" } : { state: "failed", removeAfter })
          .where(eq(indexes.name, name));
      });
    },
    async cleanup(remove: (name: string) => Promise<void>) {
      const due = and(
        inArray(indexes.state, ["failed", "retired"]),
        lte(indexes.removeAfter, sql`now()`),
      );
      for (const row of await db.select().from(indexes).where(due)) {
        await remove(row.name);
        await db.delete(indexes).where(and(eq(indexes.name, row.name), due));
      }
    },
  };
}
