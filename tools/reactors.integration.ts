import { strict as assert } from "node:assert";
import { completeEmojis, persist, reactionQueue, recoverFiles } from "@casru/archive/postgres";
import { HistoryDenied } from "@casru/backfill";
import { runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { addThreads, readGuild } from "@casru/scope/postgres";
import { synthetic } from "../apps/bot/dist/history/synthetic.js";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
// cut: the list stops after its first page. finish: a full list, and the custom emoji is gone.
// gone: every list is gone. emoji: overlapping image downloads.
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
// Two runs overlap on one new emoji, and the later download would fail.
async function overlap() {
  const files = new Set<string>();
  const storage = {
    async write(key: string) {
      files.add(key);
    },
    async remove(key: string) {
      files.delete(key);
    },
  };
  await sql`insert into custom_emojis (id, animated, status) values ('2901', false, 'pending')`;
  let started!: () => void;
  let release!: () => void;
  const fetching = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = completeEmojis(db, storage, async () => {
    started();
    await gate;
    return new Uint8Array([1]);
  });
  await fetching;
  await completeEmojis(db, storage, async () => {
    throw Error("合成の取得失敗");
  });
  release();
  await first;
  const [row] = await sql`select status, storage_key from custom_emojis where id='2901'`;
  assert.equal(row?.status, "saved");
  assert.deepEqual([...files], [row?.storage_key]);
  // A download cut off by a stopped process is started again after the restart.
  const partial = "00000000-0000-4000-8000-000000000001";
  files.add(partial);
  await sql`insert into custom_emojis (id, animated, status, storage_key) values ('2902', false, 'pending', ${partial})`;
  await recoverFiles(db, storage as unknown as Parameters<typeof recoverFiles>[1]);
  assert.equal(files.has(partial), false);
  await completeEmojis(db, storage, async () => new Uint8Array([2]));
  const [again] = await sql`select status from custom_emojis where id='2902'`;
  assert.equal(again?.status, "saved");
}

try {
  if (mode === "emoji") await overlap();
  else assert.equal(await runNext(db, services), true);
  if (mode === "cut") assert.deepEqual(calls, [undefined, "7099"]);
} finally {
  await sql.end();
}
