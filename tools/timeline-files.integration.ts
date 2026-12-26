import { strict as assert } from "node:assert";
import {
  completeEmojis,
  findEmoji,
  persist,
  readForExport,
  timeline,
} from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { discover, enable, readGuild } from "@casru/scope/postgres";

// Writes synthetic records to a disposable database and reads the listing back.
if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");
const { db, sql } = connect();
const guild = "9870",
  channel = "9871",
  post = "987005";
try {
  await discover(db, {
    id: guild,
    name: "合成",
    nodes: [{ id: channel, name: "合成", kind: "channel", parentId: null, accessible: true }],
  });
  await enable(db, guild, true);
  const createdAt = (await db.transaction((tx) => readGuild(tx, guild)))?.enabledSince;
  assert.ok(createdAt);
  // Nothing here downloads the file, so opening it yields no bytes.
  const open = async () => (async function* () {})();
  const event = {
    kind: "create" as const,
    id: post,
    channelId: channel,
    guildId: guild,
    author: "合成",
    content: "本文",
    createdAt,
    reference: null,
    attachments: [
      { id: "1", name: "photo.png", size: 3, url: "https://example.invalid/photo.png", open },
    ],
  };
  const receive = (next: Parameters<typeof persist>[1]) =>
    db.transaction((tx) => persist(tx, next, "live", (id) => readGuild(tx, id)));
  const listed = async () =>
    (await timeline(db, guild, channel))?.map((row) =>
      row.attachments.map((file) => [file.name, file.size]),
    );
  await receive(event);
  assert.deepEqual(await listed(), [[["photo.png", 3]]]);
  await receive({
    ...event,
    kind: "edit",
    content: "直した本文",
    editedAt: new Date(Date.parse(createdAt) + 1).toISOString(),
    attachments: [],
  });
  assert.deepEqual(await listed(), [[]]);
  // A later reading of a saved post fills in what it carries besides the text.
  const extra = { embeds: [{ title: "合成の通知" }] };
  const editedAt = new Date(Date.parse(createdAt) + 1).toISOString();
  await receive({ ...event, content: "直した本文", editedAt, attachments: [], extra });
  // A reading from before the edit arrives late.
  await receive({ ...event, extra: { embeds: [{ title: "古い通知" }] } });
  assert.deepEqual(
    (await timeline(db, guild, channel))?.map((row) => row.extra),
    [extra],
  );
  // A link preview that arrives later fills in only a post that was never edited.
  const preview = { embeds: [{ title: "合成のプレビュー" }] };
  await receive({ ...event, id: "987008", content: "https://example.com", attachments: [] });
  const linked = { id: "987008", channelId: channel, guildId: guild };
  await receive({ ...linked, kind: "preview", extra: preview });
  const row = (await timeline(db, guild, channel))?.find((r) => r.id === "987008");
  assert.deepEqual([row?.extra, row?.edited], [preview, false]);
  // A custom emoji written in the text is saved like one used as a reaction, and is exported.
  await receive({ ...event, id: "987006", content: "<:ok:987007>", attachments: [] });
  const storage = { write: async () => {}, remove: async () => {} };
  await completeEmojis(db, storage, async () => new Uint8Array([1]));
  assert.ok(await findEmoji(db, "987007"));
  const exported = await readForExport(db, "987006");
  assert.deepEqual(
    exported?.emojis?.map((emoji) => [emoji.id, !!emoji.key]),
    [["987007", true]],
  );
  console.log("ok");
} finally {
  await sql.end();
}
