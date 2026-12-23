import { strict as assert } from "node:assert";
import type { IncomingFile, IncomingObservation } from "@casru/archive";
import {
  completeFiles,
  erase,
  findFile,
  history,
  pendingRemovals,
  persist,
  recoverFiles,
  retryRemovals,
  timeline,
} from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, enable, readGuild } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");
const { db, sql } = connect();
const storage = volume("/attachments");
const guildId = "9300",
  channelId = "9301",
  id = "9302";
const save = (event: IncomingObservation, mode: "live" | "manual" = "live") =>
  db.transaction((tx) => persist(tx, event, mode, (g) => readGuild(tx, g)));
const contents = () => timeline(db, guildId, channelId);
const source = { guildId, channelId, id };
const file: IncomingFile = {
  id: "11",
  name: "議事録.txt",
  size: 1,
  open: async () =>
    (async function* () {
      yield Buffer.from("A");
    })(),
};
const message: IncomingObservation = {
  ...source,
  kind: "create",
  author: "合成",
  content: "削除対象",
  createdAt: "",
  attachments: [file],
  reference: null,
};
try {
  await discover(db, {
    id: guildId,
    name: "合成",
    nodes: [{ id: channelId, name: "合成", kind: "channel", parentId: null, accessible: true }],
  });
  await enable(db, guildId, true);
  message.createdAt = new Date().toISOString();
  const absent = { ...message, id: "9388" };
  assert.equal(await erase(db, storage, guildId, channelId, absent.id, true), undefined);
  assert.deepEqual(
    await erase(db, storage, guildId, channelId, absent.id, true, { restore: true }),
    { blocked: true, pending: 0 },
  );
  for (const mode of ["live", "manual"] as const)
    assert.equal((await save(absent, mode)).status, "blocked");
  const first = await save(message);
  await completeFiles(db, storage, first.transfers);
  assert.equal(await erase(db, storage, guildId, "9000", id, true), undefined);
  assert.deepEqual(await erase(db, storage, guildId, channelId, id, false), {
    blocked: false,
    pending: 0,
  });
  assert.equal((await contents()).length, 0);
  const retry = await save(message, "manual");
  assert.equal(retry.status, "new");
  await completeFiles(db, storage, retry.transfers);
  const stored = await findFile(db, guildId, channelId, id, file.id);
  assert.ok(stored);
  for (const [ref, kind] of [
    ["9303", "reply"],
    ["9304", "forward"],
  ] as const) {
    await save({ ...message, id: ref, content: kind, attachments: [], reference: { kind, id } });
  }
  const visible = (await contents()).filter((row) => row.id !== id);
  assert.deepEqual(
    visible.map((row) => row.referenceTarget?.id),
    [id, id],
  );
  const change = {
    ...source,
    kind: "edit" as const,
    content: "編集後",
    editedAt: new Date(Date.now() + 2000).toISOString(),
  };
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const loading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const delayed = {
    ...file,
    id: "12",
    open: async () => {
      started();
      await gate;
      return file.open();
    },
  };
  const pending = await save({ ...change, attachments: [file, delayed] });
  assert.equal(pending.transfers.length, 1);
  const completing = completeFiles(db, storage, pending.transfers);
  await loading;
  const failing = {
    remove: async () => {
      throw Error("消去失敗の再現");
    },
  };
  const erased = await erase(db, failing, guildId, channelId, id, true);
  assert.deepEqual(erased, { blocked: true, pending: 2 });
  assert.equal(await pendingRemovals(db), 2);
  assert.deepEqual(await history(db, guildId, channelId, id), []);
  assert.equal(await findFile(db, guildId, channelId, id, file.id), undefined);
  const remaining = await contents();
  assert.deepEqual(remaining.map((row) => row.content).sort(), ["forward", "reply"]);
  assert.ok(remaining.every((row) => row.referenceTarget === null));
  assert.deepEqual(
    (await Promise.all([save(message, "manual"), save(message), save(change)])).map(
      (x) => x.status,
    ),
    ["blocked", "blocked", "blocked"],
  );
  release();
  await completing;
  assert.equal(await findFile(db, guildId, channelId, id, "12"), undefined);
  await sql`UPDATE attachment_cleanup SET next_attempt=now()`;
  await retryRemovals(db, storage);
  assert.equal(await pendingRemovals(db), 0);
  await assert.rejects(storage.read(stored.key), { code: "ENOENT" });
  const [stats] =
    await sql`SELECT (select count(*)::int from message_revisions where message_id=${id}) as versions, (select count(*)::int from attachments where message_id=${id}) as files, (select count(*)::int from blocked_messages where message_id=${id}) as blocks`;
  assert.deepEqual(stats, { versions: 0, files: 0, blocks: 1 });
  // With a concurrent re-fetch, either execution order must leave no visible data.
  const race = { ...message, id: "9305", attachments: [] };
  await save(race);
  await Promise.all([save(race, "manual"), erase(db, storage, guildId, channelId, race.id, true)]);
  assert.equal((await save(race, "manual")).status, "blocked");
  assert.deepEqual(await history(db, guildId, channelId, race.id), []);
  // Power cut after the bytes arrive but before the writer can publish or clean up.
  const crash = { ...message, id: "9306" };
  const [inFlight] = (await save(crash)).transfers;
  assert.ok(inFlight);
  await erase(db, storage, guildId, channelId, crash.id, true);
  await retryRemovals(db, storage);
  await storage.write(inFlight.key, await file.open(), file.size);
  await recoverFiles(db, storage);
  await retryRemovals(db, storage);
  await assert.rejects(
    storage.read(inFlight.key),
    { code: "ENOENT" },
    "起動時に遅れて書かれたファイルを消去する",
  );
  assert.equal(await pendingRemovals(db), 0);
  assert.equal((await save(crash, "manual")).status, "blocked");
} finally {
  await sql.end();
}
