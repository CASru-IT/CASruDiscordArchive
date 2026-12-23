import { isDeepStrictEqual } from "node:util";
import type { Database, Transaction } from "@casru/db";
import type { Guild } from "@casru/scope";
import { eq } from "drizzle-orm";
import { canonical, expand, type JobRequest, type Receipt } from "../../application/request.js";
import { jobs, targets } from "./schema.js";

export { listJobs, resumeJob } from "./progress.js";
export { runNext, type Services } from "./worker.js";

type ReadGuild = (tx: Transaction, id: string) => Promise<Guild | undefined>;
class InvalidSelection extends Error {}
class Limited extends Error {}

export async function requestJob(
  db: Database,
  readGuild: ReadGuild,
  request: JobRequest,
  canFetch: () => boolean = () => true,
): Promise<Receipt | "limited"> {
  const { requestId: id, limit } = request;
  const selection = canonical(request.selection);
  try {
    return await db.transaction(async (tx) => {
      // The unique insert serializes duplicate requests before any current rules are read.
      const [created] = await tx
        .insert(jobs)
        .values({ id, limit, selection })
        .onConflictDoNothing()
        .returning({ id: jobs.id });
      if (!created) {
        const [existing] = await tx.select().from(jobs).where(eq(jobs.id, id));
        return existing?.limit === limit && isDeepStrictEqual(existing.selection, selection)
          ? { id: existing.id }
          : "conflict";
      }
      if (!canFetch()) throw new Limited();
      const rows: (typeof targets.$inferInsert)[] = [];
      const guilds = new Set(selection.map((root) => root.guildId));
      for (const guildId of guilds) {
        const roots = selection.filter((s) => s.guildId === guildId);
        const guild = await readGuild(tx, guildId);
        const leaves = guild && expand(guild, roots);
        if (!leaves) throw new InvalidSelection();
        for (const leaf of leaves) rows.push({ jobId: id, ...leaf });
      }
      if (!rows.length) throw new InvalidSelection();
      for (let start = 0; start < rows.length; start += 1000)
        await tx.insert(targets).values(rows.slice(start, start + 1000));
      return created;
    });
  } catch (error) {
    if (error instanceof Limited) return "limited";
    if (error instanceof InvalidSelection) return "invalid";
    throw error;
  }
}
