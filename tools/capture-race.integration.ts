import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { erase, persist } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import type { Post } from "@casru/backfill";
import { listJobs, requestJob, runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { addThreads, enable, readGuild, setRule } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const { db, sql } = connect();
const guildId = "4",
  channelId = "403";
const storage = volume("/attachments");
const job = async () => {
  const requestId = randomUUID();
  assert.deepEqual(
    await requestJob(db, readGuild, {
      requestId,
      selection: [{ guildId, nodeId: channelId }],
      limit: 2,
    }),
    { id: requestId },
  );
  return requestId;
};
const progress = async (id: string) => (await listJobs(db)).find((j) => j.id === id)?.targets[0];
const collect = async (page: Services["source"]["page"]) =>
  runNext(db, {
    readGuild,
    addThreads,
    source: { page, threads: async () => [], readable: () => true },
    save: (tx, event, guild) => persist(tx, event, "manual", async () => guild),
    finish: async () => {},
  });
try {
  await enable(db, guildId, true);
  // The first instant that counts as captured after enabling.
  const guild = await db.transaction((tx) => readGuild(tx, guildId));
  const at = Date.parse(guild?.enabledSince ?? "");
  const post = (n: number): Post => ({
    guildId,
    channelId,
    kind: "create",
    id: String((BigInt(at - 1420070400000) << 22n) + BigInt(n)),
    author: "合成",
    content: "企画",
    createdAt: new Date(at).toISOString(),
    reference: null,
  });
  const live = (p: Post) => db.transaction((tx) => persist(tx, p, "live", (g) => readGuild(tx, g)));
  const id = await job();
  await collect(async () => {
    await live(post(5));
    await live(post(4));
    await erase(db, storage, guildId, channelId, post(4).id, true);
    return [5, 4, 3, 2, 1].map(post);
  });
  const target = await progress(id);
  assert.equal(target?.scanned, 4);
  assert.equal(target?.added, 2);
  await erase(db, storage, guildId, channelId, post(3).id, true);
  assert.equal((await progress(id))?.added, 2);
  assert.equal((await live(post(3))).status, "blocked");
  const repeat = await job();
  await collect(async () => [5, 4, 3, 2, 1].map(post));
  assert.equal((await progress(repeat))?.added, 1);
  const last = await job();
  await collect(async () => {
    await setRule(db, guildId, channelId, "exclude");
    return [post(6)];
  });
  assert.equal((await progress(last))?.reason, "excluded");
  assert.deepEqual(
    (await sql`select id from messages where channel_id=${channelId} order by id`).map((r) => r.id),
    [1, 2, 5].map((n) => post(n).id),
  );
  console.log("OK: live capture, erasure and scope races");
} finally {
  await sql.end();
}
