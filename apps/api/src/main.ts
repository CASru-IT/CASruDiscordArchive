import { readFileSync } from "node:fs";
import { ExportScopeError, exportArchive } from "@casru/archive";
import {
  erase,
  erasureGuard,
  exportMessageExists,
  findFile,
  findPosts,
  getPolicy,
  history,
  indexCatalog,
  indexPending,
  listExportMessageIds,
  pendingRemovals,
  prepareExportGuard,
  readForExport,
  retryRemovals,
  setPolicy,
  timeline,
} from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { createZipper } from "@casru/archive/zip";
import { listJobs, requestJob, resumeJob } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { enable, listGaps, listGuilds, readGuild, setRule } from "@casru/scope/postgres";
import { createSearch } from "@casru/search";
import { ensureIndex, searchIndex } from "@casru/search/opensearch";
import { openSimulator } from "@casru/simulator";
import { hash } from "@node-rs/argon2";
import { buildApp } from "./app.js";

if (!["local", "verify"].includes(process.env.APP_ENV ?? "")) throw Error("模擬環境専用です");
const { sql, db } = connect();
const password = readFileSync("/run/secrets/admin_password", "utf8").trim();
if (password.length < 16) throw Error("管理用パスワードを生成してください");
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
const zipper = createZipper();
const app = await buildApp({
  searchPosts: search.page,
  exportArchive: async (input, signal) => {
    try {
      const { output } = await exportArchive(
        {
          listGuilds: () => listGuilds(db),
          listPlaceMessageIds: (places) => listExportMessageIds(db, places),
          readMessage: (id) => readForExport(db, id),
          exists: (id) => exportMessageExists(db, id),
          anyErased: erasureGuard(db),
          prepareErasureGuard: async (places, signal) => {
            const client = connect().sql;
            try {
              const guard = await prepareExportGuard(client, places, signal);
              return {
                check: guard.check,
                ids: guard.ids,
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
        },
        input,
        { signal },
      );
      return { kind: "stream", output };
    } catch (error) {
      if (error instanceof ExportScopeError && error.code === "unknown")
        return { kind: "unknown", unknown: error.unknown };
      throw error;
    }
  },
  listGaps: () => listGaps(db),
  listJobs: () => listJobs(db),
  resumeJob: (id) => resumeJob(db, id),
  requestJob: (input) => requestJob(db, readGuild, input),
  erase: (g, c, m, block) => erase(db, storage, g, c, m, block),
  pendingRemovals: () => pendingRemovals(db),
  getPolicy: () => getPolicy(db),
  setPolicy: (input) => setPolicy(db, input),
  file: async (g, c, m, id) => {
    const file = await findFile(db, g, c, m, id);
    if (!file) return;
    return { name: file.name, size: file.size, bytes: await storage.read(file.key) };
  },
  simulate: await openSimulator(sql),
  db,
  passwordHash,
  listGuilds: () => listGuilds(db),
  enable: (guild, enabled) => enable(db, guild, enabled),
  setRule: (guild, node, rule) => setRule(db, guild, node, rule),
  history: (guild, channel, message) => history(db, guild, channel, message),
  timeline: (guild, channel) => timeline(db, guild, channel),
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
