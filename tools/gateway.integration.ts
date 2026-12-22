import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { persist } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { markSource, readGuild } from "@casru/scope/postgres";
import { bindGateway } from "../apps/bot/dist/gateway/dispatch.js";

if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");

const viewChannel = 1024n;
const messageContentIntent = 32768;
const [action = ""] = process.argv.slice(2);
const { db, sql } = connect();

type GatewayClient = Parameters<typeof bindGateway>[0];

function makeChannel(id: string, options: { dm?: boolean; permissions?: bigint } = {}) {
  const { dm = false, permissions = viewChannel } = options;
  return {
    id,
    guild: dm ? undefined : { id: "1", members: { me: {} } },
    isTextBased: () => true,
    isDMBased: () => dm,
    permissionsFor: () => ({ bitfield: permissions }),
  };
}

function createHarness() {
  let contentIntent = true;
  const chat = makeChannel("101", { permissions: viewChannel });
  const thread = makeChannel("112", { permissions: viewChannel });
  const accounting = makeChannel("114", { permissions: 0n });
  const dm = makeChannel("999", { dm: true });
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    channels: {
      cache: new Map([
        [chat.id, chat],
        [thread.id, thread],
        [accounting.id, accounting],
        [dm.id, dm],
      ]),
    },
    options: {
      intents: { has: (bit: number) => bit === messageContentIntent && contentIntent },
    },
  });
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
    while (saveDone < expectedSaves || sourceDone < expectedSources || active.size > 0) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(saveStarted, expectedSaves);
    assert.equal(saveDone, expectedSaves);
    assert.equal(sourceStarted, expectedSources);
    assert.equal(sourceDone, expectedSources);
    assert.equal(active.size, 0);
  }
  return {
    client,
    chat,
    setIntent: (enabled: boolean) => {
      contentIntent = enabled;
    },
    waitFor,
  };
}

async function baseTimestamp() {
  const guild = await db.transaction((tx) => readGuild(tx, "1"));
  assert.ok(guild?.enabledSince, "サーバーが有効化されていません");
  return Date.parse(guild.enabledSince);
}

try {
  const base = await baseTimestamp();
  const harness = createHarness();
  const { client, chat } = harness;
  if (action === "lifecycle") {
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9401",
      content: "初版です",
      author: { username: "葵" },
      createdTimestamp: base + 1000,
    });
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9402",
      content: "二件目です",
      author: { username: "透" },
      createdTimestamp: base + 1500,
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "101",
      id: "9401",
      content: "編集後です",
      edited_timestamp: new Date(base + 2000).toISOString(),
    });
    const cached = {
      guild: chat.guild,
      channel: chat,
      id: "9401",
      guildId: "1",
      channelId: "101",
      content: "古い本文",
      editedTimestamp: base + 2000,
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
    client.ws.emit("MESSAGE_DELETE_BULK", {
      guild_id: "1",
      channel_id: "101",
      ids: ["9401", "9402", "9499"],
    });
    client.ws.emit("MESSAGE_DELETE", { channel_id: "999", id: "9498" });
    await harness.waitFor(6, 0);
  } else if (action === "blocked") {
    const emit = (id: string, channelId: string, guildId: string | null = "1") =>
      client.emit("messageCreate", {
        guildId,
        channelId,
        id,
        content: "保存されない本文",
        author: { username: "葵" },
        createdTimestamp: base + 1000,
      });
    emit("9501", "114");
    emit("9502", "999", null);
    emit("9503", "998");
    harness.setIntent(false);
    emit("9504", "101");
    await harness.waitFor(0, 0);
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
  } else if (action === "guild-unavailable") {
    client.ws.emit("GUILD_DELETE", { id: "1", unavailable: true });
    await harness.waitFor(0, 1);
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9605",
      content: "障害中の投稿",
      author: { username: "葵" },
      createdTimestamp: base + 2000,
    });
    await harness.waitFor(1, 1);
  } else if (action === "guild-left") {
    client.ws.emit("GUILD_DELETE", { id: "1" });
    await harness.waitFor(0, 1);
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "101",
      id: "9606",
      content: "離脱後の投稿",
      author: { username: "葵" },
      createdTimestamp: base + 3000,
    });
    await harness.waitFor(1, 1);
  } else {
    throw Error(
      "lifecycle / blocked / seed-sources / lose-places / guild-unavailable / guild-left",
    );
  }
} finally {
  await sql.end();
}
