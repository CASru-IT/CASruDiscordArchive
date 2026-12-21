import { strict as assert } from "node:assert";
import { buffer } from "node:stream/consumers";
import type { IncomingFile, IncomingObservation } from "@casru/archive";
import {
  completeFiles,
  erase,
  findFile,
  history,
  persist,
  recoverFiles,
  setPolicy,
  timeline,
} from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, enable, readGuild } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("検証用の隔離環境でのみ実行できます");
const { db, sql } = connect();
const storage = volume("/attachments");
const guildId = "9210",
  channelId = "9211",
  id = "9212";
const source = { guildId, channelId, id };
const file: IncomingFile = {
  id: "44",
  name: "日本語.txt",
  size: 5,
  open: async () =>
    (async function* () {
      yield Buffer.from("hello");
    })(),
};
const message: IncomingObservation = {
  ...source,
  kind: "create",
  content: "原稿",
  createdAt: new Date().toISOString(),
  author: "合成",
  reference: null,
  attachments: [file],
};
const stage = (event: IncomingObservation, mode: "live" | "manual" = "live") =>
  db.transaction((tx) => persist(tx, event, mode, (g) => readGuild(tx, g)));
const versions = () => history(db, guildId, channelId, id);
try {
  await discover(db, {
    id: guildId,
    name: "合成",
    nodes: [{ id: channelId, kind: "channel", name: "制作", parentId: null, accessible: true }],
  });
  await enable(db, guildId, true);
  const mb = 1_000_000;
  const large: IncomingObservation = {
    ...message,
    id: "9225",
    createdAt: new Date().toISOString(),
    attachments: [
      {
        id: "45",
        name: "sample.bin",
        size: 100 * mb,
        open: async () =>
          (async function* () {
            const block = new Uint8Array(mb);
            for (let i = 0; i < 100; i++) yield block;
          })(),
      },
    ],
  };
  await setPolicy(db, { maxBytes: 50 * mb, excludedExtensions: [] });
  const skipped = await stage(large, "manual");
  assert.equal(skipped.status, "new");
  assert.equal(skipped.transfers.length, 0);
  await setPolicy(db, { maxBytes: 150 * mb, excludedExtensions: [] });
  const filled = await stage(large, "manual");
  assert.equal(filled.status, "existing");
  assert.equal(filled.transfers.length, 1);
  await completeFiles(db, storage, filled.transfers);
  assert.equal((await findFile(db, guildId, channelId, large.id, "45"))?.size, 100 * mb);
  await erase(db, storage, guildId, channelId, large.id, false);
  message.createdAt = new Date().toISOString();
  await setPolicy(db, { maxBytes: 4, excludedExtensions: [] });
  const limited = await stage(message);
  assert.equal(limited.status, "new");
  assert.equal(limited.transfers.length, 0);
  assert.equal((await versions())[0]?.attachments[0]?.status, "oversize");
  await setPolicy(db, { maxBytes: 5, excludedExtensions: ["TXT"] });
  assert.equal((await stage(message, "manual")).transfers.length, 0);
  assert.equal((await versions())[0]?.attachments[0]?.status, "excluded");
  await setPolicy(db, { maxBytes: 5, excludedExtensions: [] });
  assert.equal((await stage(message)).transfers.length, 0);
  const failed = await stage(
    {
      ...message,
      attachments: [
        {
          ...file,
          open: async () => {
            throw Error("expired");
          },
        },
      ],
    },
    "manual",
  );
  await completeFiles(db, storage, failed.transfers);
  assert.equal((await versions())[0]?.attachments[0]?.status, "failed");
  assert.equal((await timeline(db, guildId, channelId))[0]?.content, "原稿");
  const interrupted = await stage(message, "manual");
  assert.equal(interrupted.transfers.length, 1);
  await recoverFiles(db, storage);
  assert.equal((await versions())[0]?.attachments[0]?.status, "interrupted");
  const retry = await stage(message, "manual");
  assert.equal(retry.status, "existing");
  await completeFiles(db, storage, retry.transfers);
  await completeFiles(db, storage, retry.transfers);
  await completeFiles(db, storage, interrupted.transfers);
  const row = await findFile(db, guildId, channelId, id, file.id);
  assert.ok(row);
  assert.equal((await buffer(await storage.read(row.key))).toString(), "hello");
  assert.equal(await findFile(db, guildId, "9999", id, file.id), undefined);
  assert.equal(
    (
      await stage(
        {
          ...message,
          attachments: [
            {
              ...file,
              open: async () => {
                throw Error("never");
              },
            },
          ],
        },
        "manual",
      )
    ).transfers.length,
    0,
  );
  assert.equal((await versions()).length, 1);
  const edit = {
    ...source,
    kind: "edit" as const,
    content: "更新",
    editedAt: new Date(Date.now() + 1000).toISOString(),
  };
  assert.equal((await stage(edit)).status, "revision");
  assert.equal((await versions())[0]?.attachments[0]?.status, "saved");
  const without = {
    ...source,
    kind: "edit" as const,
    editedAt: new Date(Date.now() + 2000).toISOString(),
    attachments: [],
  };
  assert.equal((await stage(without)).status, "revision");
  assert.equal((await stage(without)).status, "existing");
  assert.equal((await stage({ ...source, kind: "delete" })).status, "deleted");
  assert.deepEqual(
    (await versions()).map((v) => [v.content, v.attachments.length]),
    [
      ["更新", 0],
      ["更新", 1],
      ["原稿", 1],
    ],
  );
  // A late attachment-only edit also changes the inherited files of later partial updates.
  const early = { ...without, editedAt: new Date(Date.parse(edit.editedAt) - 500).toISOString() };
  assert.equal((await stage(early)).status, "revision");
  assert.deepEqual(
    (await versions()).map((v) => [v.content, v.attachments.length]),
    [
      ["更新", 0],
      ["更新", 0],
      ["原稿", 0],
      ["原稿", 1],
    ],
  );
  assert.equal((await stage(edit)).status, "existing");
  const middle = {
    ...edit,
    content: "差し替え",
    editedAt: new Date(Date.parse(edit.editedAt) + 500).toISOString(),
  };
  assert.equal((await stage(middle)).status, "revision");
  assert.equal((await versions())[0]?.content, "差し替え");
  // A full observation of an existing edit freezes the fields previously inherited.
  const prior = { ...message, id: "9230", attachments: [] };
  assert.equal((await stage(prior)).status, "new");
  const latest = {
    ...edit,
    id: prior.id,
    editedAt: new Date(Date.parse(edit.editedAt) + 3000).toISOString(),
  };
  const empty = {
    ...without,
    id: prior.id,
    editedAt: new Date(Date.parse(latest.editedAt) + 2000).toISOString(),
  };
  assert.equal((await stage(latest)).status, "revision");
  assert.equal((await stage({ ...prior, ...latest, kind: "create" }, "manual")).status, "existing");
  assert.equal((await stage(empty)).status, "revision");
  assert.equal(
    (await stage({ ...prior, ...empty, kind: "create", content: latest.content }, "manual")).status,
    "existing",
  );
  assert.equal((await stage({ ...middle, id: prior.id, attachments: [file] })).status, "revision");
  const late = {
    ...middle,
    id: prior.id,
    editedAt: new Date(Date.parse(latest.editedAt) + 1000).toISOString(),
  };
  assert.equal((await stage(late)).status, "revision");
  assert.deepEqual(
    (await history(db, guildId, channelId, prior.id)).map((v) => [v.content, v.attachments.length]),
    [
      ["更新", 0],
      ["差し替え", 0],
      ["更新", 0],
      ["差し替え", 1],
      ["原稿", 0],
    ],
  );
  await setPolicy(db, { maxBytes: null, excludedExtensions: [] });
} finally {
  await sql.end();
}
