import { strict as assert } from "node:assert";
import { persist } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { discover, markSource, readGuild } from "@casru/scope/postgres";
import { bindGateway } from "../apps/bot/dist/gateway/dispatch.js";
import { servers } from "../apps/bot/dist/gateway/servers.js";
import { channelStub, gatewayStub, viewChannel } from "../features/discord/stub.ts";

if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");

const [action = ""] = process.argv.slice(2);
const { db, sql } = connect();
type GatewayClient = Parameters<typeof bindGateway>[0];

function createHarness() {
  const chat = channelStub({ id: "101", permissions: viewChannel });
  const thread = channelStub({ id: "112", permissions: viewChannel });
  const accounting = channelStub({ id: "114", permissions: 0n });
  const dm = channelStub({ id: "999", dm: true });
  const { client, setIntent } = gatewayStub([chat, thread, accounting, dm]);
  let saveStarted = 0;
  let saveDone = 0;
  let sourceStarted = 0;
  let sourceDone = 0;
  const active = new Set<Promise<unknown>>();
  const waiters: (() => void)[] = [];
  const notify = () => {
    for (const wake of waiters.splice(0)) wake();
  };
  const track = <T>(work: Promise<T>) => {
    active.add(work);
    return work.finally(() => {
      active.delete(work);
      notify();
    });
  };
  bindGateway(
    client as unknown as GatewayClient,
    (event) => {
      saveStarted++;
      return track(
        db
          .transaction((tx) => persist(tx, event, "live", (id) => readGuild(tx, id)))
          .then((saved) => saved.status === "new")
          .finally(() => {
            saveDone++;
          }),
      );
    },
    (event) => {
      sourceStarted++;
      return track(
        markSource(db, event).finally(() => {
          sourceDone++;
        }),
      );
    },
  );
  async function waitFor(expectedSaves: number, expectedSources: number) {
    assert.ok(expectedSaves > 0 || expectedSources > 0, "完了事象を待つ件数が必要です");
    while (saveDone < expectedSaves || sourceDone < expectedSources || active.size > 0) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    assert.equal(saveStarted, expectedSaves);
    assert.equal(saveDone, expectedSaves);
    assert.equal(sourceStarted, expectedSources);
    assert.equal(sourceDone, expectedSources);
    assert.equal(active.size, 0);
  }
  return { client, chat, setIntent, waitFor };
}

async function readCasru() {
  const guild = await db.transaction((tx) => readGuild(tx, "1"));
  assert.ok(guild?.enabledSince, "サーバーが有効化されていません");
  return guild;
}

try {
  const guild = await readCasru();
  const base = Date.parse(guild.enabledSince ?? "");
  const harness = createHarness();
  const { client, chat } = harness;
  if (action === "lifecycle") {
    // Rejected notifications arrive first; completion of subsequent valid saves proves none were stored.
    const emitBlocked = (id: string, channelId: string, guildId: string | null = "1") =>
      client.emit("messageCreate", {
        guildId,
        channelId,
        id,
        content: "保存されない本文",
        author: { username: "葵" },
        createdTimestamp: base + 500,
      });
    emitBlocked("9501", "114");
    emitBlocked("9502", "999", null);
    emitBlocked("9503", "998");
    harness.setIntent(false);
    emitBlocked("9504", "101");
    harness.setIntent(true);

    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9401",
      content: "初版です",
      author: { username: "葵" },
      createdTimestamp: base + 1000,
      attachments: new Map([
        [
          "9411",
          {
            id: "9411",
            name: "memo.txt",
            size: 2,
            url: "https://cdn.discordapp.com/attachments/101/9411/memo.txt",
          },
        ],
      ]),
    });
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9402",
      content: "二件目です",
      author: { username: "透" },
      createdTimestamp: base + 1500,
    });
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9403",
      content: "三件目です",
      author: { username: "凛" },
      createdTimestamp: base + 1600,
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "101",
      id: "9401",
      content: "編集後です",
      edited_timestamp: new Date(base + 2000).toISOString(),
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "101",
      id: "9401",
      content: "",
      edited_timestamp: new Date(base + 3000).toISOString(),
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "101",
      id: "9401",
      attachments: [],
      edited_timestamp: new Date(base + 4000).toISOString(),
    });
    const cached = {
      guild: chat.guild,
      channel: chat,
      id: "9401",
      guildId: "1",
      channelId: "101",
      content: "古い本文",
      editedTimestamp: base + 4000,
      inGuild: () => true,
    };
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "101",
      id: "9401",
      embeds: [],
    });
    client.emit("messageUpdate", cached, cached);
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "101",
      id: "9401",
      content: "時刻欠落",
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "101",
      id: "9401",
      content: "不正時刻",
      edited_timestamp: "invalid",
    });
    client.ws.emit("MESSAGE_DELETE", { guild_id: "1", channel_id: "101", id: "9401" });
    client.ws.emit("MESSAGE_DELETE_BULK", {
      guild_id: "1",
      channel_id: "101",
      ids: ["9402", "9403", "9499"],
    });
    client.ws.emit("MESSAGE_DELETE", { channel_id: "999", id: "9498" });
    await harness.waitFor(10, 0);
  } else if (action === "seed-sources") {
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9601",
      content: "チャンネルの投稿",
      author: { username: "葵" },
      createdTimestamp: base + 1000,
    });
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "112",
      id: "9602",
      content: "スレッドの投稿",
      author: { username: "透" },
      createdTimestamp: base + 1500,
    });
    await harness.waitFor(2, 0);
  } else if (action === "lose-places") {
    client.ws.emit("CHANNEL_DELETE", { guild_id: "1", id: "101" });
    client.ws.emit("THREAD_DELETE", { guild_id: "1", id: "112" });
    await harness.waitFor(0, 2);
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9603",
      content: "消失後のチャンネル投稿",
      author: { username: "葵" },
      createdTimestamp: base + 2000,
    });
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "112",
      id: "9604",
      content: "消失後のスレッド投稿",
      author: { username: "透" },
      createdTimestamp: base + 2500,
    });
    await harness.waitFor(2, 2);
  } else if (action === "guild-unavailable" || action === "guild-left") {
    const unavailable = action === "guild-unavailable";
    client.ws.emit("GUILD_DELETE", unavailable ? { id: "1", unavailable: true } : { id: "1" });
    await harness.waitFor(0, 1);
    const offset = unavailable ? 2000 : 3000;
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: unavailable ? "9605" : "9607",
      content: unavailable ? "障害中のチャンネル投稿" : "離脱後のチャンネル投稿",
      author: { username: "葵" },
      createdTimestamp: base + offset,
    });
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "112",
      id: unavailable ? "9606" : "9608",
      content: unavailable ? "障害中のスレッド投稿" : "離脱後のスレッド投稿",
      author: { username: "透" },
      createdTimestamp: base + offset + 500,
    });
    await harness.waitFor(2, 1);
  } else if (action === "rediscover") {
    const casru = servers.find((s) => s.id === "1");
    assert.ok(casru, "サーバー定義が見つかりません");
    await discover(db, {
      ...casru,
      nodes: casru.nodes.filter((n) => n.id !== "112"),
    });
    const reopened = await readCasru();
    const since = reopened.nodes.find((n) => n.id === "101")?.since;
    assert.ok(since, "対象復帰時刻が記録されていません");
    const boundary = Date.parse(since);
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9609",
      content: "復帰前の投稿",
      author: { username: "葵" },
      createdTimestamp: boundary - 1000,
    });
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9610",
      content: "復帰後の投稿",
      author: { username: "葵" },
      createdTimestamp: boundary + 1000,
    });
    await harness.waitFor(2, 0);
  } else {
    throw Error(
      "lifecycle / seed-sources / lose-places / guild-unavailable / guild-left / rediscover",
    );
  }
} finally {
  await sql.end();
}
