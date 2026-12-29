import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ExportPort } from "@casru/archive";
import {
  erase,
  erasureGuard,
  exportMessageExists,
  findEmoji,
  findFile,
  findPosts,
  getPolicy,
  history,
  indexCatalog,
  indexPending,
  listExportMessageIds,
  pendingRemovals,
  prepareExportGuard,
  reactionDetail,
  readForExport,
  retryRemovals,
  searchAuthors,
  searchContext,
  setPolicy,
  timeline,
  vectorJobs,
  vectorMarks,
  vectorStore,
} from "@casru/archive/postgres";
import { capacityReader, volume } from "@casru/archive/volume";
import { createZipper } from "@casru/archive/zip";
import { listJobs, requestJob, resumeJob } from "@casru/backfill/postgres";
import { connect, credentialStore, modelSecret, modelStore } from "@casru/db";
import { enable, listGaps, listGuilds, readGuild, setRule } from "@casru/scope/postgres";
import { createSearch } from "@casru/search";
import { generation, managedGeneration } from "@casru/search/generation";
import { ensureIndex, searchIndex, vectorScores } from "@casru/search/opensearch";
import { openSimulator } from "@casru/simulator";
import { hash } from "@node-rs/argon2";
import { buildApp } from "./app.js";
import { archiveUsage } from "./archive-usage.js";
import { createExportService } from "./export-service.js";
import { modelActor } from "./model-settings.js";

const discord = process.env.APP_ENV === "discord";
if (!discord && !["local", "verify"].includes(process.env.APP_ENV ?? ""))
  throw Error("起動環境が不正です");
const { sql, db } = connect();
const models = managedGeneration(modelStore(sql), modelSecret());
const password = readFileSync("/run/secrets/admin_password", "utf8").trim();
// Only local environments load the short-password override.
if (password.length < (process.env.TRIAL_PASSWORD === "1" ? 4 : 16))
  throw Error("管理用パスワードを生成してください");
const passwordHash = await hash(password, {
  algorithm: 2,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
});
const storage = volume("/attachments");
const searchUrl = process.env.OPENSEARCH_URL || "http://search:9200";
const search = createSearch({
  guilds: () => listGuilds(db),
  pending: () => indexPending(db),
  posts: (ids, includeVersions) => findPosts(db, ids, includeVersions),
  index: searchIndex(searchUrl, indexCatalog(db).active, {
    validateRegex: async (name) => ensureIndex(searchUrl, name, false),
  }),
});
const vectors: import("./vector-search.js").Vectors = {
  ...vectorStore(db),
  guilds: () => listGuilds(db),
  model: generation({}),
  loadModel: () => models.model(modelActor()),
  scores: (space, query, ids, deadline, signal) =>
    vectorScores(searchUrl, space, query, ids, deadline, signal),
};
async function marks(ids: string[]) {
  const empty = new Map<string, { conversation: boolean; images: string[] }>();
  if (!ids.length) return empty;
  try {
    const model = await models.model(modelActor());
    const spaces = (["conversation", "image"] as const).flatMap((kind) => {
      try {
        return [{ kind, profile: model.profile(kind), dimensions: model.dimensions(kind) }];
      } catch {
        return [];
      }
    });
    return await vectorMarks(db, ids, spaces);
  } catch {
    return empty;
  }
}
const zipper = createZipper();
const exportPort: ExportPort = {
  marks,
  listGuilds: () => listGuilds(db),
  listPlaceMessageIds: (places) => listExportMessageIds(db, places),
  readMessage: (id) => readForExport(db, id),
  exists: (id) => exportMessageExists(db, id),
  anyErased: erasureGuard(db),
  prepareErasureGuard: async (places, signal, searchSnapshot) => {
    const client = connect().sql;
    try {
      const guard = await prepareExportGuard(client, places, signal, searchSnapshot);
      return {
        check: guard.check,
        ids: guard.ids,
        select: guard.select,
        snapshotRead: guard.snapshotRead,
        close: async () => {
          try {
            await guard.close();
          } finally {
            await client.end();
          }
        },
      };
    } catch (error) {
      await client.end();
      throw error;
    }
  },
  openFile: (key) => storage.read(key),
  zipper,
};
const capacity = capacityReader(process.env.CAPACITY_LIMITS);
const usage = archiveUsage(async () => {
  const [row] = await sql`select pg_database_size(current_database()) as bytes`;
  return Number(row?.bytes);
});
// A restart or a reconnect may have missed changes, so both count as one.
const boot = randomUUID();
let changed = 0;
const count = () => {
  changed++;
};
await sql.listen("archive_changes", count, count);
const app = await buildApp({
  vectorJobs: vectorJobs(
    db,
    () => listGuilds(db),
    () => capacity().level === "normal",
  ),
  capacity: () => ({ ...capacity(), archiveBytes: usage() }),
  marks,
  changes: () => `${boot}:${changed}`,
  vectors,
  models,
  searchPosts: search.page,
  erasureCount: () => vectors.erasureCount(),
  searchContext: (ids, anchor) => searchContext(db, ids, anchor),
  exportArchive: createExportService({ port: exportPort, search, vectors }),
  searchAuthors: (places, query) => searchAuthors(db, places, query),
  listGaps: () => listGaps(db),
  listJobs: () => listJobs(db),
  resumeJob: async (id) =>
    ["normal", "warning"].includes(capacity().level) ? resumeJob(db, id) : "limited",
  requestJob: (input) =>
    requestJob(db, readGuild, input, () => ["normal", "warning"].includes(capacity().level)),
  erase: (g, c, m, block) => erase(db, storage, g, c, m, block),
  pendingRemovals: () => pendingRemovals(db),
  getPolicy: () => getPolicy(db),
  setPolicy: (input) => setPolicy(db, input),
  file: async (g, c, m, id) => {
    const file = await findFile(db, g, c, m, id);
    if (!file) return;
    return { name: file.name, size: file.size, bytes: await storage.read(file.key) };
  },
  discord,
  simulate: discord ? async () => false : await openSimulator(sql),
  db,
  passwordHash,
  credentials: credentialStore(sql, modelSecret(), passwordHash),
  listGuilds: () => listGuilds(db),
  enable: (guild, enabled) => enable(db, guild, enabled),
  setRule: (guild, node, rule) => setRule(db, guild, node, rule),
  history: (guild, channel, message) => history(db, guild, channel, message),
  reactions: (guild, channel, message) => reactionDetail(db, guild, channel, message),
  emoji: async (id) => {
    const found = await findEmoji(db, id);
    if (!found) return;
    return { animated: found.animated, bytes: await storage.read(found.key) };
  },
  timeline: (guild, channel, around) => timeline(db, guild, channel, around),
});
let cleanup: Promise<void> | undefined;
function retry() {
  cleanup ??= retryRemovals(db, storage)
    .catch(() => {
      console.error("添付の消去を再試行します");
    })
    .finally(() => {
      cleanup = undefined;
    });
}
retry();
const timer = setInterval(retry, 30000);
timer.unref();
app.addHook("onClose", async () => {
  clearInterval(timer);
  await cleanup;
  await sql.end();
});
process.once("SIGTERM", () => void app.close());
await app.listen({ port: 3000, host: "0.0.0.0" });
