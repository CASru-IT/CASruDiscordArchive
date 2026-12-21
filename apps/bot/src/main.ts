import { writeFileSync } from "node:fs";
import { completeFiles, persist, recoverFiles } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, readGuild } from "@casru/scope/postgres";
import { listenMock } from "@casru/simulator";
import { PermissionFlagsBits } from "discord.js";
import { receive } from "./gateway/dispatch.js";
import { sample } from "./gateway/sample.js";
import { servers } from "./gateway/servers.js";

if (!["local", "verify"].includes(process.env.APP_ENV ?? "")) throw Error("合成データ専用です");
const { db, sql } = connect();
const storage = volume("/attachments");
await recoverFiles(db, storage);
for (const server of servers) await discover(db, server);
await listenMock(sql, async (guildId, channelId) => {
  const node = servers.find((s) => s.id === guildId)?.nodes.find((n) => n.id === channelId);
  if (!node || node.kind === "category") return false;
  return receive(
    async (event) => {
      const saved = await db.transaction((tx) =>
        persist(tx, event, "live", (id) => readGuild(tx, id)),
      );
      await completeFiles(db, storage, saved.transfers);
      return saved.status === "new";
    },
    "create",
    sample(guildId, channelId),
    node.accessible ? PermissionFlagsBits.ViewChannel : 0n,
    true,
  );
});
writeFileSync("/tmp/bot.ready", "mock");
console.log("模擬Gatewayを開始しました");
process.once("SIGTERM", async () => {
  await sql.end({ timeout: 2 });
});
