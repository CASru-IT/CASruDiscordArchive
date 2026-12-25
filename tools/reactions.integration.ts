import { strict as assert } from "node:assert";
import type { IncomingObservation } from "@casru/archive";
import * as archive from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { readGuild } from "@casru/scope/postgres";
import { bindGateway } from "../apps/bot/dist/gateway/dispatch.js";
import { channelStub, gatewayStub, viewChannel } from "../features/discord/stub.ts";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const [action = "", channelId = "", id = ""] = process.argv.slice(2);
const guildId = channelId.slice(0, 1);
const { db, sql } = connect();
const save = (event: IncomingObservation, source: "live" | "manual" = "live") =>
  db.transaction((tx) => archive.persist(tx, event, source, (g) => readGuild(tx, g)));

const channel = channelStub({ id: channelId, guildId, permissions: viewChannel });
const excluded = channelStub({ id: "114", permissions: 0n });
const { client } = gatewayStub([channel, excluded]);
const pending: Promise<unknown>[] = [];
let deleted!: () => void;
const drained = new Promise<void>((resolve) => {
  deleted = resolve;
});
bindGateway(
  client as unknown as Parameters<typeof bindGateway>[0],
  (event) => {
    const work = save(event).then((saved) => {
      if (event.kind === "delete") deleted();
      return saved.status === "new";
    });
    pending.push(work);
    return work;
  },
  async () => {},
);

// Apart from the synthetic history's people, whose names would otherwise replace these.
const people = { 葵: "511", 透: "512" } as const;
const party = { id: "1901", name: "party" };
type Name = keyof typeof people;
function react(
  kind: "ADD" | "REMOVE" | "REMOVE_ALL" | "REMOVE_EMOJI",
  options: {
    who?: Name;
    emoji?: string | typeof party;
    message?: string;
    channel?: string;
    burst?: boolean;
  } = {},
) {
  const { who, emoji, message = id, channel: at = channelId, burst = false } = options;
  client.ws.emit(`MESSAGE_REACTION_${kind}`, {
    guild_id: guildId,
    channel_id: at,
    message_id: message,
    ...(who ? { user_id: people[who] } : {}),
    ...(who && kind === "ADD" ? { member: { user: { id: people[who], username: who } } } : {}),
    ...(emoji ? { emoji: typeof emoji === "string" ? { id: null, name: emoji } : emoji } : {}),
    burst,
  });
}
const post = (createdAt: string) => ({
  guildId,
  channelId,
  id,
  kind: "create" as const,
  author: "合成",
  content: "リアクションの対象",
  createdAt,
  reference: null,
});

try {
  const guild = await db.transaction((tx) => readGuild(tx, guildId));
  if (!guild?.enabledSince) throw Error("サーバーの保存が有効ではありません");
  const at = new Date(Date.parse(guild.enabledSince) + 1000).toISOString();

  if (action === "live") {
    assert.equal((await save(post(at))).status, "new");
    react("ADD", { who: "透", emoji: "🎉" });
    react("REMOVE_ALL");
    react("ADD", { who: "葵", emoji: "👍" });
    react("ADD", { who: "葵", emoji: "👍" });
    react("ADD", { who: "透", emoji: "👍" });
    react("REMOVE", { who: "透", emoji: "👍" });
    react("ADD", { who: "葵", emoji: party });
    react("REMOVE_EMOJI", { emoji: party });
    react("ADD", { who: "葵", emoji: "👍", message: "9602", channel: "114" });
    react("ADD", { who: "葵", emoji: "👍", message: "9603" });
    // A later event of the same post is applied after every reaction above.
    client.ws.emit("MESSAGE_DELETE", { guild_id: guildId, channel_id: channelId, id });
    await drained;
    await Promise.all(pending);
  } else if (action === "add") {
    // Saving a different body for an existing post would add a revision to it.
    if (!(await archive.findPosts(db, [id])).length) await save(post(at));
    react("ADD", { who: "葵", emoji: "🎉" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    while (pending.length) await pending.shift();
  } else if (action === "thumbs") {
    react("ADD", { who: "透", emoji: "👍" });
    while (pending.length) await pending.shift();
  } else if (action === "super") {
    react("ADD", { who: "葵", emoji: "✨" });
    react("ADD", { who: "葵", emoji: "✨", burst: true });
    react("REMOVE", { who: "葵", emoji: "✨", burst: true });
    while (pending.length) await pending.shift();
  } else if (action === "unseen") {
    // 透 was added while nothing observed it; only the removal arrives.
    assert.equal((await save(post(at))).status, "new");
    react("ADD", { who: "葵", emoji: "👍" });
    react("REMOVE", { who: "透", emoji: "👍" });
    while (pending.length) await pending.shift();
  } else if (action === "late-super") {
    const queue = archive.reactionQueue;
    const page = async (burst: number) => {
      const emoji = { id: null, name: "✨", animated: false };
      const mark = await queue.mark(db);
      await save(
        { ...post(at), reactions: { mark, items: [{ emoji, count: 1, burst }] } },
        "manual",
      );
    };
    await page(0);
    // Arrives after the page said there is no super reaction and before the list is read.
    react("ADD", { who: "透", emoji: "✨", burst: true });
    while (pending.length) await pending.shift();
    const listed = await queue.mark(db);
    await queue.apply(
      db,
      { messageId: id, emojiKey: "✨" },
      [{ id: people.葵, name: "葵", burst: false }],
      listed,
    );
  } else if (action === "race") {
    assert.equal((await save(post(at))).status, "new");
    const queue = (archive as Partial<typeof archive>).reactionQueue;
    const live = async (who: Name, emoji: string) => {
      react("ADD", { who, emoji });
      await new Promise<void>((resolve) => setImmediate(resolve));
      while (pending.length) await pending.shift();
    };
    // The page was requested before these arrived, so it lists neither.
    const mark = (await queue?.mark(db)) ?? "0";
    await live("透", "🎉");
    const thumbs = { id: null, name: "👍", animated: false };
    await save(
      { ...post(at), reactions: { mark, items: [{ emoji: thumbs, count: 1, burst: 0 }] } },
      "manual",
    );
    const listed = (await queue?.mark(db)) ?? "0";
    await live("葵", "👍");
    await live("透", "👍");
    react("REMOVE", { who: "透", emoji: "👍" });
    while (pending.length) await pending.shift();
    await queue?.apply(
      db,
      { messageId: id, emojiKey: "👍" },
      [
        { id: "601", name: "三浦 透", burst: false },
        { id: people.透, name: "透", burst: false },
      ],
      listed,
    );
  } else throw Error("live / add / thumbs / super / unseen / late-super / race");
} finally {
  await sql.end();
}
