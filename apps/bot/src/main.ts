import { writeFileSync } from "node:fs";
import {
  claimIndex,
  completeFiles,
  completeIndex,
  persist,
  readForIndex,
  recoverFiles,
  retryIndex,
} from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import {
  addThreads,
  captureCheckpoint,
  discover,
  listGuilds,
  readGuild,
} from "@casru/scope/postgres";
import { indexStep, startIndexing } from "@casru/search";
import { ensureIndex, writer } from "@casru/search/opensearch";
import { listenMock } from "@casru/simulator";
import { PermissionFlagsBits } from "discord.js";
import { receive } from "./gateway/dispatch.js";
import { sample, sampleFile } from "./gateway/sample.js";
import { servers } from "./gateway/servers.js";
import { archived, synthetic } from "./history/synthetic.js";

if (!["local", "verify"].includes(process.env.APP_ENV ?? "")) throw Error("合成データ専用です");
const { db, sql } = connect();
const storage = volume("/attachments");
await recoverFiles(db, storage);
const previous = await listGuilds(db);
for (const server of servers) {
  const known = previous.find((g) => g.id === server.id);
  const parentId = server.id + "21";
  const restored = archived({ guildId: server.id, channelId: parentId })
    .filter((t) => known?.nodes.some((n) => n.id === t.id && !n.removed && n.accessible))
    .map((t) => ({ ...t, kind: "thread" as const, parentId, accessible: true }));
  await discover(db, { ...server, nodes: [...server.nodes, ...restored] });
}
const history: Services = {
  source: synthetic,
  readGuild,
  addThreads,
  save: (tx, post, guild) => persist(tx, post, "manual", async () => guild),
  finish: (transfers) => completeFiles(db, storage, transfers),
};
let stopping = false;
const searchUrl = process.env.OPENSEARCH_URL;
const indexName = "posts-v1";
const stopIndexing = searchUrl
  ? startIndexing(
      indexStep({
        prepare: () => ensureIndex(searchUrl, indexName),
        claim: () => claimIndex(db),
        read: (id) => readForIndex(db, id),
        retry: (job, stage) => retryIndex(db, job, stage),
        complete: async (sequence) => {
          if (!stopping) await completeIndex(db, sequence);
        },
        write: writer(searchUrl, [indexName]),
      }),
    )
  : undefined;
async function poll() {
  let busy = false;
  try {
    busy = await runNext(db, history);
  } catch {
    console.error("手動取得のDB接続を再試行します");
  }
  if (!stopping) setTimeout(poll, busy ? 0 : 750).unref();
}
void poll();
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
async function monitor(interrupted: boolean) {
  let failed = false;
  try {
    await captureCheckpoint(db, interrupted);
  } catch {
    failed = true;
    console.error("新着の記録先への接続を再確認します");
  }
  if (!stopping) setTimeout(() => monitor(failed), 3000).unref();
}
await monitor(true);
writeFileSync("/tmp/bot.ready", "mock");
console.log("模擬Gatewayを開始しました");
process.once("SIGTERM", async () => {
  stopping = true;
  stopIndexing?.();
  await sql.end({ timeout: 2 });
});
