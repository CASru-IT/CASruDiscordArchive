import { writeFileSync } from "node:fs";
import { completeFiles, persist, recoverFiles } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, readGuild } from "@casru/scope/postgres";
import { listenMock } from "@casru/simulator";
import { PermissionFlagsBits } from "discord.js";
import { receive } from "./gateway/dispatch.js";
import { sample, sampleFile } from "./gateway/sample.js";
import { servers } from "./gateway/servers.js";

if (!["local", "verify"].includes(process.env.APP_ENV ?? "")) throw Error("合成データ専用です");
const { db, sql } = connect();
const storage = volume("/attachments");
await recoverFiles(db, storage);
for (const server of servers) await discover(db, server);
await listenMock(sql, async (guildId, channelId) => {
  const node = servers.find((s) => s.id === guildId)?.nodes.find((n) => n.id === channelId);
  if (!node || node.kind === "category") return false;
  const current = sample(guildId, channelId);
  const permissions = node.accessible ? PermissionFlagsBits.ViewChannel : 0n;
  const save: Parameters<typeof receive>[0] = async (event) => {
    const observed =
      event.kind === "create" ? { ...event, attachments: [sampleFile(event.id)] } : event;
    const saved = await db.transaction((tx) =>
      persist(tx, observed, "live", (id) => readGuild(tx, id)),
    );
    await completeFiles(db, storage, saved.transfers);
    return saved.status === "new";
  };
  // The fixture never contacts the CDN. The real transfer and policy still apply.
  const created = await receive(
    save,
    "create",
    { ...current, content: "打ち合わせ用のメモを共有します。" },
    permissions,
    true,
  );
  if (!created) return false;
  await receive(
    save,
    "edit",
    { ...current, editedTimestamp: current.createdTimestamp + 1, attachments: [] },
    permissions,
    true,
  );
  if (node.kind === "thread") await receive(save, "delete", current, permissions, true);
  return true;
});
writeFileSync("/tmp/bot.ready", "mock");
console.log("模擬Gatewayを開始しました");
process.once("SIGTERM", async () => {
  await sql.end({ timeout: 2 });
});
