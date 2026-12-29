import { readFileSync, writeFileSync } from "node:fs";
import {
  claimIndex,
  completeEmojis,
  completeFiles,
  completeIndex,
  indexCatalog,
  persist,
  reactionQueue,
  readForIndex,
  recoverFiles,
  retryIndex,
  vectorJobs,
  vectorStore,
} from "@casru/archive/postgres";
import { capacityReader, volume } from "@casru/archive/volume";
import { runNext, type Services } from "@casru/backfill/postgres";
import { connect, credentialStore, modelSecret, modelStore } from "@casru/db";
import {
  addThreads,
  captureCheckpoint,
  discover,
  listGuilds,
  markSource,
  readGuild,
} from "@casru/scope/postgres";
import { indexStep, startIndexing } from "@casru/search";
import { managedGeneration, runVectorJob } from "@casru/search/generation";
import {
  ensureIndex,
  indexGeneration,
  removeIndex,
  writer,
  writeVector,
} from "@casru/search/opensearch";
import { listenMock } from "@casru/simulator";
import { PermissionFlagsBits } from "discord.js";
import { acceptLive } from "./gateway/capacity.js";
import { connectDiscord } from "./gateway/connect.js";
import { receive } from "./gateway/dispatch.js";
import { startInput } from "./gateway/input.js";
import { sample, sampleFile } from "./gateway/sample.js";
import { servers } from "./gateway/servers.js";
import { emojiImage } from "./history/discord.js";
import { archived, synthetic } from "./history/synthetic.js";

const mode = process.env.APP_ENV;
if (!["local", "verify", "discord"].includes(mode ?? "")) throw Error("起動環境が不正です");
let connection: Awaited<ReturnType<typeof connectDiscord>> | undefined;
let disconnected = false;
const { db, sql } = connect();
const models = managedGeneration(modelStore(sql), modelSecret());
const storage = volume("/attachments");
const capacity = capacityReader(process.env.CAPACITY_LIMITS);
const canFetch = () => ["normal", "warning"].includes(capacity().level);
await recoverFiles(db, storage);
const previous = await listGuilds(db);
async function mockDiscovery() {
  for (const server of servers) {
    const known = previous.find((g) => g.id === server.id);
    const parentId = server.id + "21";
    const restored = archived({ guildId: server.id, channelId: parentId })
      .filter((t) => known?.nodes.some((n) => n.id === t.id && !n.removed && n.accessible))
      .map((t) => ({ ...t, kind: "thread" as const, parentId, accessible: true }));
    await discover(db, { ...server, nodes: [...server.nodes, ...restored] });
  }
}
const history: Services = {
  canFetch,
  source: synthetic,
  readGuild,
  addThreads,
  save: (tx, post, guild) => persist(tx, post, "manual", async () => guild),
  finish: async (transfers) => {
    await completeFiles(db, storage, transfers, canFetch);
    await saveEmojis();
  },
  reactions: reactionQueue,
};
// Chosen by the mode alone: live events arrive before the connection finishes, and a saved image
// is never fetched again.
const fetchEmoji = mode === "discord" ? emojiImage : synthetic.image?.bind(synthetic);
async function saveEmojis() {
  if (fetchEmoji) await completeEmojis(db, storage, fetchEmoji, canFetch);
}
let stopping = false;
const searchUrl = process.env.OPENSEARCH_URL;
const catalog = indexCatalog(db);
async function prepareSearch(url: string) {
  const { active, building } = await catalog.current();
  const target = building?.initialized ? building : active;
  await ensureIndex(url, target.name, !target.initialized);
  if (!target.initialized) await catalog.prepared(target.name);
}
async function removeOld(url: string) {
  try {
    await catalog.cleanup((name) => removeIndex(url, name));
  } catch {
    console.error("不要な索引の削除を再試行します");
  }
  if (!stopping) setTimeout(() => removeOld(url), 60000).unref();
}
if (searchUrl) void removeOld(searchUrl);
async function removeVectors(url: string) {
  let delay = 5000;
  try {
    const count = await vectorStore(db).flush((row) => writeVector(url, row, null), 30);
    if (count === 4) delay = 0;
  } catch (error) {
    delay = 1000;
    console.error(
      error instanceof Error && /^ベクトル消去の再試行が必要です \(\d+\/\d+\)$/.test(error.message)
        ? error.message
        : "ベクトル消去のキュー処理に失敗しました",
    );
  }
  if (!stopping) setTimeout(() => removeVectors(url), delay).unref();
}
if (searchUrl) void removeVectors(searchUrl);
const builds = vectorJobs(
  db,
  () => listGuilds(db),
  () => capacity().level === "normal",
);
let nextPolicyCheck = 0;
async function buildVectors() {
  if (Date.now() >= nextPolicyCheck) {
    nextPolicyCheck = Date.now() + 30000;
    try {
      await builds.reconcilePolicies();
    } catch {
      console.error("ベクトル化の対象を確認できません");
    }
  }
  try {
    await runVectorJob(
      builds,
      vectorStore(db),
      storage,
      searchUrl,
      { load: () => models.model("bot") },
      () => stopping,
    );
  } catch {
    console.error("ベクトル構築の状態を確認できません");
  }
  if (!stopping) setTimeout(buildVectors, 3000).unref();
}
void buildVectors();
const stopIndexing = searchUrl
  ? startIndexing(
      indexStep({
        prepare: () => prepareSearch(searchUrl),
        claim: () => claimIndex(db),
        read: (id) => readForIndex(db, id),
        retry: (job, stage) => retryIndex(db, job, stage),
        complete: async (sequence) => {
          if (!stopping) await completeIndex(db, sequence);
        },
        write: async (doc, sequence) => {
          const { active, building } = await catalog.current();
          const generation = await indexGeneration(searchUrl, active.name, { sequence });
          if (generation === "missing" && !building?.initialized)
            throw Error("参照先の索引がありません");
          const writes: Promise<void>[] = [];
          if (generation !== "missing") {
            const legacy =
              generation === "current" ? false : generation === "oldest" ? "oldest" : true;
            writes.push(writer(searchUrl, [active.name], { legacy })(doc, sequence));
          }
          if (building?.initialized) writes.push(writer(searchUrl, [building.name])(doc, sequence));
          const outcomes = await Promise.allSettled(writes);
          if (outcomes.some((result) => result.status === "rejected"))
            throw Error("索引への反映に失敗しました");
        },
      }),
    )
  : undefined;
async function poll() {
  let busy = false;
  try {
    if (mode !== "discord" || connection?.connected()) busy = await runNext(db, history);
    // Emojis first seen in live events.
    await saveEmojis();
  } catch {
    console.error("手動取得のDB接続を再試行します");
  }
  if (!stopping) setTimeout(poll, busy ? 0 : 750).unref();
}
const saveLive: Parameters<typeof receive>[0] = async (event) => {
  if (!acceptLive(capacity().level, event.kind)) {
    disconnected = true;
    return false;
  }
  const saved = await db.transaction((tx) => persist(tx, event, "live", (id) => readGuild(tx, id)));
  await history.finish(saved.transfers);
  return saved.status === "new";
};
async function simulator() {
  await mockDiscovery();
  await listenMock(sql, async (guildId, channelId) => {
    const node = servers.find((s) => s.id === guildId)?.nodes.find((n) => n.id === channelId);
    if (!node || node.kind === "category") return false;
    const current = sample(guildId, channelId);
    const permissions = node.accessible ? PermissionFlagsBits.ViewChannel : 0n;
    const save: Parameters<typeof receive>[0] = async (event) => {
      const observed =
        event.kind === "create" ? { ...event, attachments: [sampleFile(event.id)] } : event;
      return saveLive(observed);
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
    // Two people react and one takes it back, so there is a record to read.
    const react = (action: "add" | "remove", userId: string, userName: string) =>
      saveLive({
        guildId,
        channelId,
        id: current.id,
        kind: "react",
        action,
        emoji: { id: null, name: "👍", animated: false },
        userId,
        userName,
        burst: false,
      });
    await react("add", "501", "小林 葵");
    await react("add", "502", "三浦 透");
    await react("remove", "502", "三浦 透");
    if (node.kind === "thread") await receive(save, "delete", current, permissions, true);
    return true;
  });
}
const access = credentialStore(sql, modelSecret(), "");
let generation = 0;
let nextAttempt = 0;
async function maintain() {
  try {
    const row = await access.read();
    if (connection && !row.candidate) {
      if (connection.connected()) {
        if (row.state === "offline") await access.online();
        nextAttempt = 0;
        return;
      }
      disconnected = true;
      if (row.state === "connected") await access.offline();
      if (!nextAttempt) {
        nextAttempt = Date.now() + 60000;
        return;
      }
    }
    if (!row.candidate && Date.now() < nextAttempt) return;
    if (!row.candidate && !row.active && !readFileSync("/run/secrets/discord_token", "utf8").trim())
      return;
    const next = generation + 1;
    try {
      const ids = process.env.DISCORD_GUILDS;
      const encrypted = row.candidate ?? row.active;
      await startInput(
        "discord",
        ids,
        () =>
          encrypted ? access.open(encrypted) : readFileSync("/run/secrets/discord_token", "utf8"),
        simulator,
        async (allowed, token) => {
          const pending = await connectDiscord(
            allowed,
            token,
            await listGuilds(db),
            async (event) => generation === next && (await saveLive(event)),
            async (e) => {
              if (generation === next) await markSource(db, e);
            },
            async (g) => {
              if (generation === next) await discover(db, g);
            },
            () => {
              if (generation === next) disconnected = true;
            },
            async (id) => {
              if (stopping || !(await access.accept(row, id))) return false;
              generation = next;
              const old = connection;
              connection = undefined;
              await old?.close().catch(() => {});
              disconnected = true;
              return true;
            },
            ids === "auto",
          );
          if (stopping) {
            await pending.close();
            return;
          }
          connection = pending;
          history.source = pending.source;
          nextAttempt = 0;
        },
      );
    } catch {
      nextAttempt = Date.now() + 60000;
      await access.reject(row);
      console.warn("Discord接続を確認できません。管理画面で認証情報を確認してください");
    }
  } catch {
    console.error("Discord設定の確認を再試行します");
  } finally {
    if (!stopping) setTimeout(maintain, 3000).unref();
  }
}
if (mode === "discord") {
  disconnected = true;
  await access.offline();
  void maintain();
} else await simulator();
void poll();
async function monitor(interrupted: boolean) {
  let failed = false;
  try {
    if (capacity().level === "stop" || (mode === "discord" && !connection?.connected()))
      disconnected = true;
    else {
      const gap = disconnected;
      disconnected = false;
      await captureCheckpoint(db, interrupted || gap, connection?.confirmedAt());
    }
  } catch {
    failed = true;
    console.error("新着の記録先への接続を再確認します");
  }
  if (!stopping) setTimeout(() => monitor(failed), 3000).unref();
}
await monitor(true);
writeFileSync("/tmp/bot.ready", mode === "discord" ? "discord" : "mock");
console.log(mode === "discord" ? "Discord接続の監視を開始しました" : "模擬Gatewayを開始しました");
process.once("SIGTERM", async () => {
  stopping = true;
  stopIndexing?.();
  await connection?.close();
  await sql.end({ timeout: 2 });
});
