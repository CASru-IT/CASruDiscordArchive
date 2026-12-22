import { strict as assert } from "node:assert";
import type { IncomingObservation as Observation } from "@casru/archive";
import { erase, history, persist, searchAuthors, timeline } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { discover, enable, markSource, readGuild, setRule } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("検証用の隔離環境でのみ実行できます");
const { db, sql } = connect();
const guildId = "9100",
  channelId = "9101";
const save = (input: Observation, source: "live" | "manual" = "live") =>
  db.transaction(
    async (tx) => (await persist(tx, input, source, (id) => readGuild(tx, id))).status,
  );

async function counts(id: string, n: number) {
  const [row] = await sql`SELECT
  (SELECT count(*)::int FROM messages WHERE id=${id}) AS messages,
  (SELECT count(*)::int FROM message_revisions WHERE message_id=${id}) AS revisions,
  (SELECT count(*)::int FROM search_outbox WHERE message_id=${id}) AS requests`;
  assert.deepEqual(row, { messages: n, revisions: n, requests: n });
}
try {
  await discover(db, {
    id: guildId,
    name: "試験",
    nodes: [{ id: channelId, name: "試験", accessible: true, kind: "channel", parentId: null }],
  });
  const event: Observation = {
    kind: "create",
    id: "9102",
    channelId,
    guildId,
    author: "合成",
    content: "本文",
    createdAt: new Date().toISOString(),
    reference: null,
  };
  assert.equal(await save(event), "skipped");
  await enable(db, guildId, true);
  const stored = () => db.transaction((tx) => readGuild(tx, guildId));
  const enabledSince = (await stored())?.enabledSince;
  assert.ok(enabledSince);
  event.createdAt = enabledSince;
  const both = await Promise.all([save(event), save(event, "manual")]);
  assert.deepEqual(both.sort(), ["existing", "new"]);
  await counts(event.id, 1);
  const after = (ms: number) => new Date(Date.parse(enabledSince) + ms).toISOString();
  const edit = {
    ...event,
    kind: "edit" as const,
    editedAt: after(5000),
    content: "新版",
  };
  assert.equal(await save(edit), "revision");
  assert.equal(await save(edit), "existing");
  assert.equal(await save({ ...edit, content: "中間", editedAt: after(2000) }), "revision");
  assert.equal((await timeline(db, guildId, channelId))[0]?.content, "新版");
  assert.equal(await save({ ...edit, id: "9103" }), "skipped");
  assert.equal(await save({ ...event, kind: "delete" }), "deleted");
  assert.ok((await timeline(db, guildId, channelId))[0]?.deletedAt);
  assert.equal(await save({ ...event, kind: "delete" }), "existing");
  assert.deepEqual(
    (await history(db, guildId, channelId, event.id)).map((r) => [r.current, r.content]),
    [
      [true, "新版"],
      [false, "中間"],
      [false, "本文"],
    ],
  );
  assert.deepEqual(await history(db, guildId, "9123", event.id), []);
  assert.deepEqual(await history(db, "9123", channelId, event.id), []);
  // First observed as edited: this is the earliest known version, not an invented original.
  const already = { ...event, id: "9119", editedAt: edit.editedAt };
  assert.equal(await save(already, "manual"), "new");
  assert.equal(
    (await timeline(db, guildId, channelId)).find((m) => m.id === already.id)?.edited,
    true,
  );
  assert.equal(
    await save({ ...already, content: "", editedAt: after(10000) }, "manual"),
    "revision",
  );
  assert.equal(await save(already, "manual"), "existing");
  assert.deepEqual(
    (await history(db, guildId, channelId, already.id)).map((r) => r.content),
    ["", "本文"],
  );
  assert.equal(await save({ ...event, id: already.id, content: "遅れた初版" }), "revision");
  assert.deepEqual(
    (await history(db, guildId, channelId, already.id)).map((r) => [r.content, r.current]),
    [
      ["", true],
      ["本文", false],
      ["遅れた初版", false],
    ],
  );
  await sql`INSERT INTO blocked_messages(guild_id,message_id) VALUES(${guildId}, ${already.id})`;
  assert.deepEqual(await history(db, guildId, channelId, already.id), []);
  await sql`INSERT INTO blocked_messages(guild_id,message_id) VALUES(${guildId}, '9104')`;
  for (const source of ["live", "manual"] as const)
    assert.equal(await save({ ...event, id: "9104" }, source), "blocked");
  await counts("9104", 0);
  // Only this transaction sees the deliberate write failure. The constraint is rolled back too.
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.execute(
        "ALTER TABLE search_outbox ADD CONSTRAINT fail_outbox CHECK (message_id <> '9105')",
      );
      await persist(tx, { ...event, id: "9105" }, "live", (id) => readGuild(tx, id));
    }),
    (error) =>
      error instanceof Error &&
      (error.cause as { constraint_name?: string })?.constraint_name === "fail_outbox",
  );
  await counts("9105", 0);
  const firstPost = {
    ...event,
    id: "9107",
    channelId: "9110",
  };
  await discover(db, {
    id: guildId,
    name: "試験",
    nodes: [
      { id: channelId, name: "試験", kind: "channel", parentId: null, accessible: true },
      { id: "9110", name: "新規", kind: "thread", parentId: channelId, accessible: true },
    ],
  });
  assert.equal(await save(firstPost), "new");
  await setRule(db, guildId, channelId, "exclude");
  const deletion = {
    kind: "delete" as const,
    id: firstPost.id,
    guildId,
    channelId: firstPost.channelId,
  };
  assert.equal(await save({ ...deletion, id: "9876" }), "skipped");
  assert.equal(await save({ ...deletion, channelId }), "skipped");
  assert.equal(await save({ ...deletion, id: already.id, channelId }), "blocked");
  assert.equal(await save(deletion), "deleted");
  assert.ok((await timeline(db, guildId, firstPost.channelId))[0]?.deletedAt);
  assert.equal(
    (await history(db, guildId, firstPost.channelId, firstPost.id))[0]?.content,
    firstPost.content,
  );
  await setRule(db, guildId, channelId, "inherit");
  const since = (await stored())?.nodes.find((n) => n.id === channelId)?.since;
  assert.ok(since);
  const createdAt = new Date(Date.parse(since) - 1).toISOString();
  assert.equal(await save({ ...firstPost, id: "9108", createdAt }), "skipped");
  assert.equal(await save({ ...event, id: "9106", createdAt }), "skipped");
  assert.equal(await save({ ...event, id: "9106" }, "manual"), "new");
  for (const state of ["unavailable", "left", "removed"] as const) {
    await markSource(db, { guildId, channelId, state });
    const guild = await db.transaction((tx) => readGuild(tx, guildId));
    assert.ok(guild);
    if (state === "removed")
      assert.equal(guild.nodes.find((n) => n.id === channelId)?.removed, true);
    else assert.equal(guild.source, state);
    assert.equal(guild.nodes.find((n) => n.id === channelId)?.name, "試験");
    assert.equal(
      (await timeline(db, guildId, channelId)).find((row) => row.id === "9106")?.deletedAt,
      null,
    );
    assert.equal((await history(db, guildId, channelId, event.id)).length, 3);
    assert.equal(await save({ ...event, id: "9120" }, "manual"), "skipped");
  }
  // 100件より古い合成投稿を中心に、その前後を読み直す。
  const aroundGuild = "9890",
    aroundChannel = "9891";
  await discover(db, {
    id: aroundGuild,
    name: "合成",
    nodes: [{ id: aroundChannel, name: "合成", kind: "channel", parentId: null, accessible: true }],
  });
  await enable(db, aroundGuild, true);
  for (let i = 0; i < 120; i++) {
    assert.equal(
      await save(
        {
          ...event,
          guildId: aroundGuild,
          channelId: aroundChannel,
          id: String(980000 + i),
          createdAt: after(i * 1000),
        },
        "manual",
      ),
      "new",
    );
  }
  const latest = await timeline(db, aroundGuild, aroundChannel);
  assert.equal(latest?.length, 100);
  assert.equal(
    latest?.some((row) => row.id === "980005"),
    false,
  );
  const around = await timeline(db, aroundGuild, aroundChannel, "980005");
  assert.ok(around?.some((row) => row.id === "980005"));
  assert.ok(around?.some((row) => row.id === "980004"));
  assert.ok(around?.some((row) => row.id === "980006"));
  assert.equal(await timeline(db, aroundGuild, "999999", "980005"), null);
  // Pause after the real target SELECT, erase on another connection, then resume.
  const racing = Object.create(db) as typeof db;
  racing.select = ((fields?: Record<string, unknown>) => {
    const query = db.select(fields as never);
    if (!fields || Object.keys(fields).sort().join(",") !== "createdAt,id") return query;
    const from = query.from.bind(query);
    query.from = ((...args: Parameters<typeof query.from>) => {
      const source = from(...args);
      const where = source.where.bind(source);
      source.where = ((...conditions: Parameters<typeof source.where>) => {
        const filtered = where(...conditions);
        const limit = filtered.limit.bind(filtered);
        filtered.limit = ((...limits: Parameters<typeof filtered.limit>) => {
          const result = limit(...limits);
          return Promise.resolve(result).then(async (rows) => {
            assert.deepEqual(
              await erase(
                db,
                { remove: async () => {} },
                aroundGuild,
                aroundChannel,
                "980005",
                true,
              ),
              { blocked: true, pending: 0 },
            );
            return rows;
          }) as unknown as typeof result;
        }) as typeof filtered.limit;
        return filtered;
      }) as typeof source.where;
      return source;
    }) as typeof query.from;
    return query;
  }) as typeof db.select;
  const raced = await timeline(racing, aroundGuild, aroundChannel, "980005");
  assert.equal(raced, null);
  assert.equal(await timeline(db, aroundGuild, aroundChannel, "980005"), null);
  const otherGuild = "9892",
    otherChannel = "9893";
  await discover(db, {
    id: otherGuild,
    name: "別の合成サーバー",
    nodes: [
      { id: otherChannel, name: "別の合成", kind: "channel", parentId: null, accessible: true },
    ],
  });
  await enable(db, otherGuild, true);
  for (const [guild, channel, id, author] of [
    [aroundGuild, aroundChannel, "9894", "佐藤"],
    [otherGuild, otherChannel, "9895", "佐藤"],
    [otherGuild, otherChannel, "9896", "佐久間"],
  ] as const)
    assert.equal(
      await save({ ...event, guildId: guild, channelId: channel, id, author }, "manual"),
      "new",
    );
  assert.deepEqual(
    await searchAuthors(
      db,
      [
        { guildId: aroundGuild, channelId: aroundChannel },
        { guildId: otherGuild, channelId: otherChannel },
      ],
      "佐藤",
    ),
    [{ name: "佐藤", guildIds: [aroundGuild, otherGuild] }],
  );
  assert.deepEqual(
    await searchAuthors(db, [{ guildId: otherGuild, channelId: otherChannel }], "佐"),
    [
      { name: "佐久間", guildIds: [otherGuild] },
      { name: "佐藤", guildIds: [otherGuild] },
    ],
  );
  await sql`DELETE FROM messages WHERE id = ${"9895"}`;
  assert.deepEqual(
    await searchAuthors(db, [{ guildId: otherGuild, channelId: otherChannel }], "佐藤"),
    [],
  );
  // 上限をまたいでも同名候補の所属を途中で切り捨てない。
  await sql`INSERT INTO messages (id, guild_id, channel_id, author, created_at)
    SELECT 'candidate-' || n, 'candidate-guild-' || n, 'candidate-channel-' || n, '同名候補', now() FROM generate_series(1,205) AS n`;
  const manyPlaces = Array.from({ length: 205 }, (_, index) => ({
    guildId: `candidate-guild-${index + 1}`,
    channelId: `candidate-channel-${index + 1}`,
  }));
  const manyAuthors = await searchAuthors(db, manyPlaces, "同名候補");
  assert.equal(manyAuthors.length, 1);
  assert.equal(manyAuthors[0]?.guildIds.length, 205);
} finally {
  await sql.end();
}
