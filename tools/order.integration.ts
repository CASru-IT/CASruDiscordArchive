import { strict as assert } from "node:assert";
import { connect } from "@casru/db";
import { discover, readGuild } from "@casru/scope/postgres";

// Writes synthetic channels to a disposable database and reads the listing back.
if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");
const { db, sql } = connect();
const guild = "9890";
const listing = (positions: Record<string, number>) => ({
  id: guild,
  name: "合成",
  nodes: Object.entries(positions).map(([id, position]) => ({
    id,
    name: "合成",
    kind: "channel" as const,
    parentId: null,
    accessible: true,
    position,
  })),
});
const order = async () =>
  (await db.transaction((tx) => readGuild(tx, guild)))?.nodes.map((n) => n.id);
try {
  await discover(db, listing({ "9891": 2, "9892": 0, "9893": 1 }));
  assert.deepEqual(await order(), ["9892", "9893", "9891"]);
  await discover(db, listing({ "9891": 0, "9892": 1, "9893": 2 }));
  assert.deepEqual(await order(), ["9891", "9892", "9893"]);
  console.log("ok");
} finally {
  await sql.end();
}
