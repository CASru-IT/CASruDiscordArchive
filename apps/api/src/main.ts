import { readFileSync } from "node:fs";
import { timeline } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { enable, listGuilds, setRule } from "@casru/scope/postgres";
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
const app = await buildApp({
  db,
  passwordHash,
  listGuilds: () => listGuilds(db),
  enable: (guild, enabled) => enable(db, guild, enabled),
  setRule: (guild, node, rule) => setRule(db, guild, node, rule),
  timeline: (guild, channel) => timeline(db, guild, channel),
});
app.addHook("onClose", () => sql.end());
await app.listen({ port: 3000, host: "0.0.0.0" });
