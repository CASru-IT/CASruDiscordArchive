import { strict as assert } from "node:assert";
import { persist, timeline } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { discover, enable, readGuild } from "@casru/scope/postgres";
import { buildApp } from "../apps/api/dist/app.js";
import { eraseAfterTargetRead } from "../features/api/timeline-race-db.ts";

if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");
const { db, sql } = connect();
const aroundGuild = "9890",
  aroundChannel = "9891";
try {
  if (process.argv[2] === "check") {
    const [row] = await sql`SELECT count(*)::int AS n FROM messages WHERE id = '980005'`;
    assert.equal(row?.n, 0);
    console.log("ok");
  } else {
    await discover(db, {
      id: aroundGuild,
      name: "合成",
      nodes: [
        { id: aroundChannel, name: "合成", kind: "channel", parentId: null, accessible: true },
      ],
    });
    await enable(db, aroundGuild, true);
    const enabledSince = (await db.transaction((tx) => readGuild(tx, aroundGuild)))?.enabledSince;
    assert.ok(enabledSince);
    await db.transaction(async (tx) =>
      persist(
        tx,
        {
          kind: "create",
          id: "980005",
          channelId: aroundChannel,
          guildId: aroundGuild,
          author: "合成",
          content: "本文",
          createdAt: enabledSince,
          reference: null,
        },
        "manual",
        (id) => readGuild(tx, id),
      ),
    );
    const racing = eraseAfterTargetRead(db, aroundGuild, aroundChannel, "980005");
    let selected = false;
    const app = await buildApp({
      db: {
        select: () => ({
          from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
        }),
      },
      timeline: async (guild: string, channel: string, around: string) => {
        selected = true;
        return timeline(racing, guild, channel, around);
      },
    } as unknown as Parameters<typeof buildApp>[0]);
    try {
      const res = await app.inject({
        headers: { host: "127.0.0.1:8123", "x-casru": "1" },
        cookies: { casru_session_8123: "synthetic" },
        method: "GET",
        url: `/api/guilds/${aroundGuild}/channels/${aroundChannel}/messages?around=980005`,
      });
      assert.equal(selected, true);
      assert.equal(res.statusCode, 404);
      assert.equal(await timeline(db, aroundGuild, aroundChannel, "980005"), null);
    } finally {
      await app.close();
    }
  }
} finally {
  await sql.end();
}
