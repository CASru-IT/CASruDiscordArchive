// Runs beside the bot in a disposable environment, holding one attachment halfway through its copy.
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import type { IncomingFile, IncomingObservation } from "@casru/archive";
import { completeFiles, persist } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { readGuild } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");
const [action, channelId = "", id = ""] = process.argv.slice(2);
const { db, sql } = connect();
const guildId = channelId.slice(0, 1);
// Observing the same post again must not look like another version.
const [prior] = await sql<{ created_at: string }[]>`select created_at from messages where id=${id}`;
const file: IncomingFile = {
  id: "11",
  name: "議事録.txt",
  size: 2,
  open: async () => {
    if (action === "fail") throw Error("転送失敗の再現");
    return (async function* () {
      yield Buffer.from("A");
      if (action === "full") throw Object.assign(Error("空き容量不足の再現"), { code: "ENOSPC" });
      writeFileSync("/tmp/transfer.started", String(process.pid));
      while (!existsSync("/tmp/transfer.release")) await wait(50);
      yield Buffer.from("B");
    })();
  },
};
const post: IncomingObservation = {
  guildId,
  channelId,
  id,
  kind: "create",
  author: "合成",
  content: "添付のある投稿",
  createdAt: new Date(prior?.created_at ?? Date.now()).toISOString(),
  attachments: [file],
  reference: null,
};
const save = (event: IncomingObservation, source: "live" | "manual") =>
  db.transaction((tx) => persist(tx, event, source, (guild) => readGuild(tx, guild)));
try {
  if (action === "hold" || action === "capture" || action === "fail" || action === "full") {
    const manual = action !== "hold";
    if (manual) writeFileSync("/tmp/transfer.release", "");
    const { status, transfers } = await save(post, manual ? "manual" : "live");
    if (status !== "new" && status !== "existing") throw Error(status);
    await completeFiles(db, volume("/attachments"), transfers);
    writeFileSync("/tmp/transfer.finished", "");
  } else if (action === "replay") {
    const edit: IncomingObservation = {
      ...{ guildId, channelId, id, kind: "edit", content: "遅れた編集" },
      editedAt: new Date().toISOString(),
    };
    const results = [
      await save(post, "live"),
      await save(edit, "live"),
      await save(post, "manual"),
    ];
    console.log(results.map((r) => r.status).join(","));
  } else throw Error("hold / capture / fail / full / replay");
} finally {
  await sql.end();
}
