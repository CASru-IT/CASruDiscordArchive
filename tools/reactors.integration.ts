import { strict as assert } from "node:assert";
import { persist, reactionQueue } from "@casru/archive/postgres";
import { HistoryDenied } from "@casru/backfill";
import { runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { addThreads, readGuild } from "@casru/scope/postgres";
import { synthetic } from "../apps/bot/dist/history/synthetic.js";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
// cut: the list stops after its first page. finish: a full list, and the custom emoji is gone.
// gone: every list is gone.
const [mode = ""] = process.argv.slice(2);
const { db, sql } = connect();
const people = Array.from({ length: 130 }, (_, i) => ({
  id: String(7000 + i),
  name: `合成${i}`,
}));
const calls: (string | undefined)[] = [];
const services: Services = {
  source: {
    ...synthetic,
    async reactors(_place, _messageId, emoji, _burst, after) {
      if (mode === "gone" || emoji.id) throw new HistoryDenied();
      calls.push(after);
      if (mode === "cut" && after) throw Error("合成の接続中断");
      const from = after ? people.findIndex((p) => p.id === after) + 1 : 0;
      return people.slice(from, from + 100);
    },
  },
  reactions: reactionQueue,
  readGuild,
  addThreads,
  save: (tx, event, guild) => persist(tx, event, "manual", async () => guild),
  finish: async () => {},
};
try {
  assert.equal(await runNext(db, services), true);
  if (mode === "cut") assert.deepEqual(calls, [undefined, "7099"]);
} finally {
  await sql.end();
}
