import type { IncomingFile, IncomingObservation } from "@casru/archive";
import { completeFiles, persist } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { readGuild } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const [action, channelId = "", id = ""] = process.argv.slice(2);
const guildId = channelId.slice(0, 1);
const { db, sql } = connect();
const storage = volume("/attachments");
const save = (event: IncomingObservation, source: "live" | "manual" = "live") =>
  db.transaction((tx) => persist(tx, event, source, (g) => readGuild(tx, g)));

const file: IncomingFile = {
  id: "11",
  name: "議事録.txt",
  size: 2,
  open: async () =>
    (async function* () {
      yield Buffer.from("AB");
    })(),
};

try {
  const guild = await db.transaction((tx) => readGuild(tx, guildId));
  if (!guild?.enabledSince) throw Error("サーバーの保存が有効ではありません");
  const base = Date.parse(guild.enabledSince);
  const at = (ms: number) => new Date(base + ms).toISOString();
  const key = { guildId, channelId, id };

  if (action === "edit-only") {
    const result = await save({ ...key, kind: "edit", content: "先の編集", editedAt: at(3000) });
    console.log(JSON.stringify({ statuses: [result.status], times: [at(3000)] }));
  } else if (action === "create-only") {
    const result = await save({
      ...key,
      kind: "create",
      author: "合成",
      content: "初版",
      createdAt: at(1000),
      reference: null,
    });
    console.log(JSON.stringify({ statuses: [result.status], times: [at(1000)] }));
  } else if (action === "late-create") {
    const [t1, t2, t3] = [at(1000), at(3000), at(6000)];
    const first = await save(
      {
        ...key,
        kind: "create",
        author: "合成",
        content: "編集済みの版",
        createdAt: t1,
        editedAt: t2,
        reference: null,
      },
      "manual",
    );
    const second = await save({ ...key, kind: "edit", content: "最新の版", editedAt: t3 });
    const third = await save({
      ...key,
      kind: "create",
      author: "合成",
      content: "遅れた初版",
      createdAt: t1,
      reference: null,
    });
    console.log(
      JSON.stringify({
        statuses: [first.status, second.status, third.status],
        times: [t1, t2, t3],
      }),
    );
  } else if (action === "late-partial") {
    const [t1, t2, t3, t35, t4] = [at(1000), at(2000), at(3000), at(3500), at(4000)];
    const first = await save({
      ...key,
      kind: "create",
      author: "合成",
      content: "初版",
      createdAt: t1,
      attachments: [file],
      reference: null,
    });
    await completeFiles(db, storage, first.transfers);
    const second = await save({ ...key, kind: "edit", content: "更新後", editedAt: t3 });
    const third = await save({ ...key, kind: "edit", attachments: [], editedAt: t4 });
    const fourth = await save({ ...key, kind: "edit", attachments: [], editedAt: t2 });
    const fifth = await save({ ...key, kind: "edit", content: "差し替え", editedAt: t35 });
    console.log(
      JSON.stringify({
        statuses: [first.status, second.status, third.status, fourth.status, fifth.status],
        times: [t1, t2, t3, t35, t4],
      }),
    );
  } else throw Error("edit-only / create-only / late-create / late-partial");
} finally {
  await sql.end();
}
