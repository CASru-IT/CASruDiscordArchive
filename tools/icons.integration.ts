import { strict as assert } from "node:assert";
import { persist } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { discover, enable, readGuild } from "@casru/scope/postgres";

// Writes synthetic records to a disposable database and reads the images back.
if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");
const { db, sql } = connect();
const guild = "9880",
  channel = "9881",
  post = "988005";
const avatar = `avatars/77/${"a".repeat(32)}`;
const server = (icon: string | null) => ({
  id: guild,
  name: "合成",
  icon,
  nodes: [
    { id: channel, name: "合成", kind: "channel" as const, parentId: null, accessible: true },
  ],
});
const icon = async () => (await db.transaction((tx) => readGuild(tx, guild)))?.icon ?? null;
try {
  if (process.argv[2] === "server") {
    await discover(db, server("b".repeat(32)));
    assert.equal(await icon(), "b".repeat(32));
    await discover(db, server("c".repeat(32)));
    assert.equal(await icon(), "c".repeat(32));
    await discover(db, server(null));
    assert.equal(await icon(), null);
  } else {
    await discover(db, server(null));
    await enable(db, guild, true);
    const createdAt = (await db.transaction((tx) => readGuild(tx, guild)))?.enabledSince;
    assert.ok(createdAt);
    const receive = (source: "live" | "manual", image?: string, id = post) =>
      db.transaction(async (tx) =>
        persist(
          tx,
          {
            kind: "create",
            id,
            channelId: channel,
            guildId: guild,
            author: "合成",
            content: "本文",
            createdAt,
            reference: null,
            ...(image ? { avatar: image } : {}),
          },
          source,
          (id) => readGuild(tx, id),
        ),
      );
    const stored = async (id = post) => {
      const [row] = await sql`SELECT avatar,
        (SELECT count(*)::int FROM message_revisions WHERE message_id = ${id}) AS versions
        FROM messages WHERE id = ${id}`;
      return { avatar: row?.avatar, versions: row?.versions };
    };
    await receive("live");
    assert.deepEqual(await stored(), { avatar: null, versions: 1 });
    const again = await receive("manual", avatar);
    assert.equal(again.status, "existing");
    assert.deepEqual(await stored(), { avatar, versions: 1 });
    await receive("live");
    assert.deepEqual(await stored(), { avatar, versions: 1 });
    // A post first received with an image keeps it.
    await receive("live", avatar, "988006");
    assert.deepEqual(await stored("988006"), { avatar, versions: 1 });
  }
  console.log("ok");
} finally {
  await sql.end();
}
