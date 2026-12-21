import { connect } from "@casru/db";
import { discover } from "@casru/scope/postgres";
import { servers } from "./gateway/servers.js";

if (!["local", "verify"].includes(process.env.APP_ENV ?? "")) throw Error("合成データ専用です");
const { db, sql } = connect();
try {
  for (const server of servers) await discover(db, server);
} finally {
  await sql.end();
}
