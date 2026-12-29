import { randomUUID } from "node:crypto";
import type { Database, Transaction } from "@casru/db";
import { type Selection, searchScope } from "@casru/scope";
import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { type BuildTarget, vectorPolicies as policies, vectorUpdates as rules } from "./schema.js";
import { lockPolicies, vectorPolicies } from "./vector-policies.js";

export function vectorSettings(
  db: Database,
  guilds: () => Promise<Parameters<typeof searchScope>[0]>,
) {
  return {
    ...vectorPolicies(db, guilds),
    async configure({ selection, enabled }: { selection: Selection[]; enabled: boolean }) {
      const { unknown, places } = searchScope(await guilds(), selection);
      if (unknown.length || !places.length) return false;
      return db.transaction(async (tx) => {
        await lockPolicies(tx);
        if (
          (
            await tx
              .select({ id: policies.guildId })
              .from(policies)
              .where(inArray(policies.guildId, [...new Set(places.map((p) => p.guildId))]))
              .limit(1)
          ).length
        )
          return false;
        for (let i = 0; i < places.length; i += 1000) {
          const batch = places.slice(i, i + 1000);
          if (enabled) await tx.insert(rules).values(batch).onConflictDoNothing();
          else
            await tx.delete(rules).where(
              inArray(
                rules.channelId,
                batch.map((p) => p.channelId),
              ),
            );
        }
        return true;
      });
    },
    async updates() {
      const rows = await db.select().from(rules).orderBy(rules.channelId);
      return rows.map(({ guildId, channelId, enabledAt, state, reason }) => {
        const reasons = new Map<string, number>();
        let waiting = 0,
          manual = 0,
          running = 0;
        for (const unit of state) {
          if (unit.state === "waiting") waiting++;
          if (unit.state === "running") running++;
          if (unit.state === "manual") {
            manual++;
            const key = unit.reason ?? "expired";
            reasons.set(key, (reasons.get(key) ?? 0) + 1);
          }
        }
        return {
          guildId,
          channelId,
          enabledAt: enabledAt.toISOString(),
          waiting,
          manual,
          running,
          reason,
          reasons: Array.from(reasons, ([code, count]) => ({ code, count })),
        };
      });
    },
  };
}

const due = sql`${rules.next}<=clock_timestamp()`;
export async function scanCandidate(tx: Transaction) {
  const [candidate] = await tx
    .select({ id: rules.channelId })
    .from(rules)
    .where(due)
    .orderBy(rules.next)
    .limit(1);
  return candidate;
}
export async function scanBusy(tx: Transaction) {
  const [busy] = await tx
    .select({ id: rules.channelId })
    .from(rules)
    .where(sql`${rules.expires}>clock_timestamp()`)
    .limit(1);
  return !!busy;
}
export async function claimScan(db: Database, tx: Transaction, id: string) {
  const token = randomUUID();
  const until = sql`clock_timestamp()+interval '60 seconds'`;
  const [row] = await tx
    .update(rules)
    .set({ token, expires: until })
    .where(and(eq(rules.channelId, id), due))
    .returning({
      ...getTableColumns(rules),
      clock: sql<Date>`clock_timestamp()`.mapWith(rules.enabledAt),
    });
  if (!row) return;
  const auto = { since: row.enabledAt.getTime(), now: row.clock.getTime(), units: row.state };
  const target: BuildTarget = {
    guildId: row.guildId,
    channelId: id,
    upper: "99999999999999999999",
    auto,
    done: false,
    generated: 0,
    missing: 0,
    reasons: [],
  };
  const active = and(
    eq(rules.channelId, id),
    eq(rules.token, token),
    sql`${rules.expires}>clock_timestamp()`,
  );
  async function update(
    connection: Transaction | Database,
    save: boolean,
    finish = false,
    reason: string | null = null,
  ) {
    const result = await connection
      .update(rules)
      .set({
        ...(save ? { state: auto.units } : {}),
        ...(finish
          ? {
              token: null,
              expires: null,
              next: sql`clock_timestamp()+interval '30 seconds'`,
              reason,
            }
          : { expires: until }),
      })
      .where(active)
      .returning({ id: rules.channelId });
    if (!result.length) throw Error("自動更新の実行権失効");
  }
  return {
    job: { targets: [target], limit: null },
    guard: (connection: Transaction) => update(connection, false),
    renew: () => update(db, false),
    save: () => update(db, true),
    finish: async (
      _state: "completed" | "partial" | "interrupted",
      reason: string | null = null,
    ) => {
      for (const unit of auto.units)
        if (unit.state === "running") {
          unit.state = reason === "changed" ? "waiting" : "manual";
          if (unit.state === "manual") unit.reason = reason ?? "expired";
        }
      await update(db, true, true, reason);
    },
  };
}
