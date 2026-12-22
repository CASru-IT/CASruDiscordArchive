import { strict as assert } from "node:assert";
import { completeFiles, persist } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { HistoryDenied } from "@casru/backfill";
import { runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { addThreads, readGuild } from "@casru/scope/postgres";
import { synthetic } from "../apps/bot/dist/history/synthetic.js";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const [mode, channel = "101", failAfter = "1"] = process.argv.slice(2);
if (mode !== "denied" && mode !== "connection") throw Error("denied / connection");
const after = Number(failAfter);
const { db, sql } = connect();
const storage = volume("/attachments");
let seen = 0;
const services: Services = {
  source: {
    ...synthetic,
    async page(place, before) {
      if (place.channelId === channel && seen++ >= after) {
        if (mode === "denied") throw new HistoryDenied();
        throw Error("合成の接続中断");
      }
      return synthetic.page(place, before);
    },
  },
  readGuild,
  addThreads,
  save: (tx, event, guild) => persist(tx, event, "manual", async () => guild),
  finish: (transfers) => completeFiles(db, storage, transfers),
};
try {
  assert.equal(await runNext(db, services), true);
} finally {
  await sql.end();
}
