import { strict as assert } from "node:assert";
import { completeFiles, persist } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { HistoryDenied } from "@casru/backfill";
import { runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { addThreads, readGuild } from "@casru/scope/postgres";
import { synthetic } from "../apps/bot/dist/history/synthetic.js";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const [channel = "221", second = "6000", third = "1"] = process.argv.slice(2);
const mode =
  second === "capacity" || second === "denied" || second === "connection" || second === "expired"
    ? second
    : "stop";
const { db, sql } = connect();
const storage = volume("/attachments");
let seen = 0;
let limited = mode === "capacity" && third === "0";
let threads = 0;
const services: Services = {
  canFetch: () => !limited,
  source:
    mode === "stop"
      ? synthetic
      : {
          ...synthetic,
          async threads(place) {
            threads++;
            return synthetic.threads(place);
          },
          async page(place, before) {
            if (place.channelId === channel && seen++ >= Number(third)) {
              if (mode === "capacity") {
                limited = true;
                return synthetic.page(place, before);
              }
              if (mode === "denied") throw new HistoryDenied();
              if (mode === "connection") throw Error("合成の接続中断");
              const posts = await synthetic.page(place, before);
              await sql`update backup_jobs set lease_until=clock_timestamp()-interval '1 second' where lease_until is not null`;
              return posts;
            }
            return synthetic.page(place, before);
          },
        },
  readGuild,
  addThreads,
  save: (tx, event, guild) => persist(tx, event, "manual", async () => guild),
  finish: async (transfers) => {
    await completeFiles(db, storage, transfers);
    if (mode !== "stop") return;
    // Stop this isolated worker before it can finish the target or clean up its lease.
    const [row] =
      await sql`select added from backup_job_targets where channel_id=${channel} and state='running'`;
    if (Number(row?.added) === Number(second)) process.exit(0);
  },
};
try {
  const ran = await runNext(db, services);
  if (mode === "stop") assert.fail(`${second}件の確定直後に停止しませんでした`);
  assert.equal(ran, true);
  if (mode === "capacity" && third === "0") {
    assert.equal(threads, 0);
    assert.equal(seen, 0);
  }
} finally {
  await sql.end();
}
