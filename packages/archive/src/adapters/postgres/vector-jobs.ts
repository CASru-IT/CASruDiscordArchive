import { createHash, randomUUID } from "node:crypto";
import type { Database, Transaction } from "@casru/db";
import { type Selection, searchScope } from "@casru/scope";
import { and, desc, eq, sql } from "drizzle-orm";
import { vectorJobsTable as jobs, messages } from "./schema.js";
import { claimScan, scanBusy, scanCandidate, vectorSettings } from "./vector-updates.js";

type Request = { requestId: string; selection: Selection[]; limit: number | null };
type Job = typeof jobs.$inferSelect;
const expired = sql`${jobs.state}='running' and ${jobs.expires}<=clock_timestamp()`;
const until = sql`clock_timestamp()+interval '60 seconds'`;
export function vectorJobs(
  db: Database,
  guilds: () => Promise<Parameters<typeof searchScope>[0]>,
  allowed: () => boolean,
) {
  return {
    allowed,
    ...vectorSettings(db, guilds),
    async request(input: Request) {
      const id = input.requestId;
      const signature = createHash("sha256")
        .update(
          JSON.stringify([
            input.limit,
            [...new Set(input.selection.map((s) => s.guildId + "/" + s.nodeId))].sort(),
          ]),
        )
        .digest("hex");
      const existing = async () => {
        const [row] = await db
          .select({ signature: jobs.signature })
          .from(jobs)
          .where(eq(jobs.id, id));
        return row ? (row.signature === signature ? { id } : ("conflict" as const)) : undefined;
      };
      const prior = await existing();
      if (prior) return prior;
      if (!allowed()) return "limited" as const;
      const { places, unknown } = searchScope(await guilds(), input.selection);
      if (unknown.length || !places.length) return "invalid" as const;
      const bounds = await db
        .select({ id: messages.channelId, upper: sql<string>`max(${messages.id}::numeric)::text` })
        .from(messages)
        .where(
          sql`exists(select 1 from jsonb_to_recordset(${JSON.stringify(places)}::jsonb) as p("guildId" text,"channelId" text) where p."guildId"=${messages.guildId} and p."channelId"=${messages.channelId})`,
        )
        .groupBy(messages.channelId);
      const high = new Map(bounds.map((x) => [x.id, x.upper]));
      const targets = places.map((p) => ({
        ...p,
        upper: high.get(p.channelId) ?? "0",
        generated: 0,
        missing: 0,
        done: false,
        reasons: [],
      }));
      const rows = await db
        .insert(jobs)
        .values({ id, signature, targets, limit: input.limit, state: "queued" })
        .onConflictDoNothing()
        .returning({ id: jobs.id });
      return rows[0] ?? (await existing()) ?? ("conflict" as const);
    },
    async list() {
      const rows = await db
        .select({
          id: jobs.id,
          requestedAt: jobs.requestedAt,
          limit: jobs.limit,
          targets: jobs.targets,
          state: jobs.state,
          reason: jobs.reason,
          expired,
        })
        .from(jobs)
        .orderBy(desc(jobs.requestedAt))
        .limit(100);
      return rows.map((row) => ({
        id: row.id,
        requestedAt: row.requestedAt.toISOString(),
        limit: row.limit,
        state: row.expired ? ("interrupted" as const) : row.state,
        reason: row.expired ? "expired" : row.reason,
        targets: row.targets.map(({ guildId, channelId, done, generated, missing, reasons }) => ({
          guildId,
          channelId,
          done,
          generated,
          missing,
          reasons,
        })),
      }));
    },
    async resume(id: string) {
      if (!allowed()) return "limited" as const;
      const rows = await db
        .update(jobs)
        .set({ state: "queued", expires: null, token: null, reason: null })
        .where(and(eq(jobs.id, id), sql`(${jobs.state}='interrupted' or (${expired}))`))
        .returning({ id: jobs.id });
      if (rows[0]) return rows[0];
      return (await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id))).length
        ? ("conflict" as const)
        : ("missing" as const);
    },
    claim() {
      return db.transaction(async (tx) => {
        const [candidate] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(eq(jobs.state, "queued"))
          .orderBy(jobs.requestedAt)
          .limit(1);
        const scan = candidate ? undefined : await scanCandidate(tx);
        if (!candidate && !scan) return;
        await tx.execute(sql`select pg_advisory_xact_lock(220,1)`);
        const [busy] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(sql`${jobs.state}='running' and ${jobs.expires}>clock_timestamp()`)
          .limit(1);
        if (busy || (await scanBusy(tx))) return;
        if (!candidate) return scan ? claimScan(db, tx, scan.id) : undefined;
        const token = randomUUID();
        const [job] = await tx
          .update(jobs)
          .set({ state: "running", token, expires: until })
          .where(and(eq(jobs.id, candidate.id), eq(jobs.state, "queued")))
          .returning();
        if (!job) return;
        const active = and(
          eq(jobs.id, job.id),
          eq(jobs.token, token),
          eq(jobs.state, "running"),
          sql`${jobs.expires}>clock_timestamp()`,
        );
        async function update(
          values: Partial<Omit<Job, "expires">> & { expires?: typeof until | null },
          connection: Database | Transaction = db,
        ) {
          const result = await connection
            .update(jobs)
            .set(values)
            .where(active)
            .returning({ id: jobs.id });
          if (!result.length) throw Error("実行権失効");
        }
        return {
          job,
          guard: (tx: Transaction) => update({ expires: until }, tx),
          renew: () => update({ expires: until }),
          save: () => update({ targets: job.targets }),
          finish: (state: "interrupted" | "completed" | "partial", reason: string | null = null) =>
            update({ state, reason, targets: job.targets, token: null, expires: null }),
        };
      });
    },
  };
}
