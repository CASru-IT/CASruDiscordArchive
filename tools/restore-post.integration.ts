import { strict as assert } from "node:assert";
import { erase, pendingRemovals, persist } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { readGuild } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("復旧演習専用");
const [operation, id] = process.argv.slice(2);
assert(id && /^\d+$/.test(id));
const { db, sql } = connect();
try {
  const guildId = "4",
    channelId = "401";
  const storage = volume("/attachments");
  if (operation === "erase") {
    assert.deepEqual(await erase(db, storage, guildId, channelId, id, true), {
      blocked: true,
      pending: 0,
    });
    assert.equal(await pendingRemovals(db), 0);
  } else {
    assert.equal(operation, "replay");
    for (const mode of ["live", "manual"] as const) {
      const result: Awaited<ReturnType<typeof persist>> = await db.transaction((tx) =>
        persist(
          tx,
          {
            kind: "create",
            guildId,
            channelId,
            id,
            author: "合成",
            createdAt: new Date().toISOString(),
            content: "再取得禁止の確認",
            reference: null,
          },
          mode,
          (g) => readGuild(tx, g),
        ),
      );
      assert.equal(result.status, "blocked");
    }
  }
} finally {
  await sql.end();
}
