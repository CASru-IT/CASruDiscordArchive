import { readFileSync } from "node:fs";
import { findFile, getPolicy, history, setPolicy, timeline } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { enable, listGuilds, setRule } from "@casru/scope/postgres";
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
const app = await buildApp({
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
app.addHook("onClose", () => sql.end());
process.once("SIGTERM", () => void app.close());
await app.listen({ port: 3000, host: "0.0.0.0" });
