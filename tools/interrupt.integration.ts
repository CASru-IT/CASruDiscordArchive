import { strict as assert } from "node:assert";
import { completeFiles, persist } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { addThreads, readGuild } from "@casru/scope/postgres";
import { synthetic } from "../apps/bot/dist/history/synthetic.js";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const [channel = "221", stopAt = "6000"] = process.argv.slice(2);
const { db, sql } = connect();
const storage = volume("/attachments");
const services: Services = {
  source: synthetic,
  readGuild,
  addThreads,
  save: (tx, event, guild) => persist(tx, event, "manual", async () => guild),
  finish: async (transfers) => {
    await completeFiles(db, storage, transfers);
    // Stop this isolated worker before it can finish the target or clean up its lease.
    const [row] =
      await sql`select added from backup_job_targets where channel_id=${channel} and state='running'`;
    if (Number(row?.added) === Number(stopAt)) process.exit(0);
  },
};
try {
  await runNext(db, services);
  assert.fail(`${stopAt}件の確定直後に停止しませんでした`);
} finally {
  await sql.end();
}
