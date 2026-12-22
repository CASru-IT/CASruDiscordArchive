import { EventEmitter } from "node:events";
import type { IncomingObservation } from "@casru/archive";
import type { SourceChange } from "@casru/scope";
import { expect } from "@playwright/test";
import { bindGateway } from "../../apps/bot/src/gateway/dispatch.js";
import { normalize } from "../../apps/bot/src/gateway/normalize.js";
import { Then, When } from "../fixtures.ts";

const base = { id: "123", channelId: "20", guildId: "1" };
const viewChannel = 1024n;
const messageContentIntent = 32768;

type GatewayClient = Parameters<typeof bindGateway>[0];
type ChannelStub = {
  id: string;
  guild?: { id: string; members: { me: object | null } };
  isTextBased: () => boolean;
  isDMBased: () => boolean;
  permissionsFor: () => { bitfield: bigint } | null;
};

function channelStub(options: {
  id: string;
  guildId?: string;
  text?: boolean;
  dm?: boolean;
  me?: boolean;
  permissions?: bigint | null;
}): ChannelStub {
  const {
    id,
    guildId = "1",
    text = true,
    dm = false,
    me = true,
    permissions = viewChannel,
  } = options;
  return {
    id,
    guild: { id: guildId, members: { me: me ? {} : null } },
    isTextBased: () => text,
    isDMBased: () => dm,
    permissionsFor: () => (permissions === null ? null : { bitfield: permissions }),
  };
}

function gatewayHarness(channels: ChannelStub[], intent = true) {
  let contentIntent = intent;
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    channels: { cache: new Map(channels.map((ch) => [ch.id, ch])) },
    options: {
      intents: {
        has: (bit: number) => bit === messageContentIntent && contentIntent,
      },
    },
  });
  return {
    client,
    gateway: client as unknown as GatewayClient,
    setIntent: (enabled: boolean) => {
      contentIntent = enabled;
    },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

When("本文が省略された編集通知を受け取る", async ({ discord }) => {
  discord.event = normalize("edit", { ...base, editedTimestamp: 1200 });
});
Then("本文を変更するイベントを発行しない", async ({ discord }) => {
  expect(discord.event).toBeNull();
});
When("元投稿のスナップショットを含む転送が届く", async ({ discord }) => {
  const input = {
    ...base,
    reference: { messageId: "42", type: 1 },
    content: "",
    createdTimestamp: 0,
    author: { username: "送信者" },
    messageSnapshots: [{ content: "元の本文", attachments: [{ url: "非公開" }] }],
  };
  discord.event = normalize("create", input);
});
Then("転送関係と参照先IDだけを元投稿の情報として残す", async ({ discord }) => {
  expect(discord.event).toEqual({
    ...base,
    kind: "create",
    createdAt: new Date(0).toISOString(),
    content: "",
    author: "送信者",
    reference: { kind: "forward", id: "42" },
  });
});

When("投稿の翌日に編集済みのメッセージを初めて取得する", async ({ discord }) => {
  discord.event = normalize("create", {
    ...base,
    author: { username: "葵" },
    content: "訂正版",
    createdTimestamp: 0,
    editedTimestamp: 86400000,
  });
});
Then("投稿日時と取得できた版の編集日時を区別して残す", async ({ discord }) => {
  expect(discord.event).toMatchObject({
    content: "訂正版",
    createdAt: "1970-01-01T00:00:00.000Z",
    editedAt: "1970-01-02T00:00:00.000Z",
  });
});
When("サーバーで1件の削除と2件の一括削除が届き、続いてDMの削除が届く", async ({ discord }) => {
  const results: unknown[] = [];
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    channels: { cache: new Map() },
  });
  bindGateway(
    client as unknown as GatewayClient,
    async (event) => {
      results.push(event);
      return true;
    },
    async () => {},
  );
  const where = { guild_id: "1", channel_id: "20" };
  client.ws.emit("MESSAGE_DELETE", { ...where, id: "121" });
  client.ws.emit("MESSAGE_DELETE_BULK", { ...where, ids: ["122", "123"] });
  client.ws.emit("MESSAGE_DELETE", { channel_id: "21", id: "124" });
  discord.event = results;
});
Then("サーバー内の3件だけが本文のない削除通知として保存先へ渡る", async ({ discord }) => {
  await expect
    .poll(() => discord.event)
    .toEqual(["121", "122", "123"].map((id) => ({ ...base, id, kind: "delete" })));
});

When(
  "同じ投稿の保存が終わる前に、その投稿の編集と別の投稿を含む一括削除が届く",
  async ({ discord }) => {
    const { client, gateway } = gatewayHarness([channelStub({ id: "20" })]);
    let releaseCreate!: (saved: boolean) => void;
    const createDone = new Promise<boolean>((resolve) => {
      releaseCreate = resolve;
    });
    let allDone!: () => void;
    const finished = new Promise<void>((resolve) => {
      allDone = resolve;
    });
    const order: string[] = [];
    bindGateway(
      gateway,
      async (event) => {
        order.push(`${event.kind}:${event.id}`);
        if (event.kind === "delete" && event.id === "201") allDone();
        return event.kind === "create" ? createDone : true;
      },
      async () => {},
    );
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "20",
      id: "201",
      content: "初版",
      author: { username: "葵" },
      createdTimestamp: 1000,
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "20",
      id: "201",
      content: "編集後",
      edited_timestamp: "2026-01-01T00:00:02.000Z",
    });
    client.ws.emit("MESSAGE_DELETE_BULK", {
      guild_id: "1",
      channel_id: "20",
      ids: ["201", "202"],
    });
    await flushMicrotasks();
    const whileBlocked = [...order];
    releaseCreate(true);
    await finished;
    discord.event = { whileBlocked, afterRelease: order };
  },
);
Then(
  "別の投稿の削除は待たずに処理され、同じ投稿の編集と削除は保存の完了後に届いた順で処理される",
  async ({ discord }) => {
    expect(discord.event).toEqual({
      whileBlocked: ["create:201", "delete:202"],
      afterRelease: ["create:201", "delete:202", "edit:201", "delete:201"],
    });
  },
);

When("ある投稿の保存が失敗した後に、同じ投稿の削除通知が届く", async ({ discord }) => {
  const { client, gateway } = gatewayHarness([channelStub({ id: "20" })]);
  const received: string[] = [];
  const errors: string[] = [];
  let deleted!: () => void;
  const done = new Promise<void>((resolve) => {
    deleted = resolve;
  });
  bindGateway(
    gateway,
    async (event) => {
      received.push(`${event.kind}:${event.id}`);
      if (event.kind === "create") throw Error("一時的な保存失敗");
      deleted();
      return true;
    },
    async () => {},
  );
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  try {
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "20",
      id: "205",
      content: "失敗する本文",
      author: { username: "葵" },
      createdTimestamp: 1000,
    });
    client.ws.emit("MESSAGE_DELETE", { guild_id: "1", channel_id: "20", id: "205" });
    await done;
  } finally {
    console.error = originalError;
  }
  discord.event = { received, errors };
});
Then("失敗で止まらず、続く削除通知が保存先へ渡る", async ({ discord }) => {
  const result = discord.event as { received: string[]; errors: string[] };
  expect(result.received).toEqual(["create:205", "delete:205"]);
  expect(result.errors).toEqual(["通知の保存に失敗しました"]);
});

type PartialState = {
  client: ReturnType<typeof gatewayHarness>["client"];
  saved: IncomingObservation[];
};

When(
  "本文と添付が省略された更新、編集時刻が欠けたか不正な更新、必須項目が欠けた新着を受け取る",
  async ({ discord }) => {
    const channel = channelStub({ id: "20" });
    const { client, gateway } = gatewayHarness([channel]);
    const saved: IncomingObservation[] = [];
    bindGateway(
      gateway,
      async (event) => {
        saved.push(event);
        return true;
      },
      async () => {},
    );
    const cached = {
      guild: channel.guild,
      channel,
      id: "301",
      guildId: "1",
      channelId: "20",
      content: "キャッシュ済みの本文",
      editedTimestamp: 1500,
      inGuild: () => true,
    };
    // Embed-only raw update + high-level cached update must not rewrite body.
    client.ws.emit("MESSAGE_UPDATE", { guild_id: "1", channel_id: "20", id: "301", embeds: [] });
    client.emit("messageUpdate", cached, cached);
    // Missing guild_id, channel_id, id, edited_timestamp, or invalid edited_timestamp.
    client.ws.emit("MESSAGE_UPDATE", {
      channel_id: "20",
      id: "301",
      content: "DM更新",
      edited_timestamp: "2026-01-01T00:00:00.000Z",
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      id: "301",
      content: "場所欠落",
      edited_timestamp: "2026-01-01T00:00:00.000Z",
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "20",
      content: "ID欠落",
      edited_timestamp: "2026-01-01T00:00:00.000Z",
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "20",
      id: "301",
      content: "時刻欠落",
    });
    client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "20",
      id: "301",
      content: "不正時刻",
      edited_timestamp: "not-a-timestamp",
    });
    // Missing required fields on MessageCreate.
    client.emit("messageCreate", {
      guildId: "1",
      channelId: "20",
      id: "302",
      content: "投稿者なし",
      createdTimestamp: 1000,
    });
    await flushMicrotasks();
    discord.event = { client, saved } satisfies PartialState;
  },
);
Then("キャッシュの本文を含む更新があっても保存先へ渡らない", async ({ discord }) => {
  const state = discord.event as PartialState;
  expect(state.saved).toEqual([]);
});
When("空文字の本文の編集と添付だけの編集を受け取る", async ({ discord }) => {
  const { client, saved } = discord.event as PartialState;
  client.ws.emit("MESSAGE_UPDATE", {
    guild_id: "1",
    channel_id: "20",
    id: "301",
    content: "",
    edited_timestamp: "2026-01-01T00:00:01.000Z",
  });
  client.ws.emit("MESSAGE_UPDATE", {
    guild_id: "1",
    channel_id: "20",
    id: "301",
    attachments: [
      {
        id: "701",
        filename: "資料.txt",
        size: 12,
        url: "https://cdn.discordapp.com/attachments/20/701/doc.txt",
      },
    ],
    edited_timestamp: "2026-01-01T00:00:02.000Z",
  });
  await expect.poll(() => saved.length).toBe(2);
});
Then("それぞれ明示した項目だけを含む編集として保存先へ渡る", async ({ discord }) => {
  const { saved } = discord.event as PartialState;
  expect(saved[0]).toEqual({
    guildId: "1",
    channelId: "20",
    id: "301",
    kind: "edit",
    content: "",
    editedAt: "2026-01-01T00:00:01.000Z",
  });
  expect(saved[1]).toMatchObject({
    guildId: "1",
    channelId: "20",
    id: "301",
    kind: "edit",
    editedAt: "2026-01-01T00:00:02.000Z",
    attachments: [{ id: "701", name: "資料.txt", size: 12 }],
  });
  expect(saved[1]).not.toHaveProperty("content");
});

type FilterState = {
  harness: ReturnType<typeof gatewayHarness>;
  saved: IncomingObservation[];
};

When(
  "閲覧権限のない場所、本文取得の許可がない状態、個人宛て、未登録や不一致のチャンネルから通知が届く",
  async ({ discord }) => {
    const harness = gatewayHarness([
      channelStub({ id: "20", permissions: viewChannel }),
      channelStub({ id: "21", permissions: 0n }),
      channelStub({ id: "22", permissions: null }),
      channelStub({ id: "23", dm: true }),
      channelStub({ id: "24", text: false }),
      channelStub({ id: "25", guildId: "9" }),
      channelStub({ id: "26", me: false }),
    ]);
    const saved: IncomingObservation[] = [];
    bindGateway(
      harness.gateway,
      async (event) => {
        saved.push(event);
        return true;
      },
      async () => {},
    );
    const send = (id: string, channelId: string, guildId: string | null = "1") =>
      harness.client.emit("messageCreate", {
        id,
        guildId,
        channelId,
        content: "保存されない本文",
        author: { username: "葵" },
        createdTimestamp: 1000,
      });
    // Denied / missing permissions, DM, non-text, guild mismatch, missing me, unknown channel.
    send("401", "21");
    send("402", "22");
    send("403", "23", null);
    send("404", "24");
    send("405", "25");
    send("406", "26");
    send("407", "99");
    // Readable channel while MessageContent intent is disabled.
    harness.setIntent(false);
    send("408", "20");
    harness.client.ws.emit("MESSAGE_UPDATE", {
      guild_id: "1",
      channel_id: "20",
      id: "408",
      content: "許可なしの編集",
      edited_timestamp: "2026-01-01T00:00:01.000Z",
    });
    await flushMicrotasks();
    discord.event = { harness, saved } satisfies FilterState;
  },
);
Then("どの通知も保存先へ渡らない", async ({ discord }) => {
  const { saved } = discord.event as FilterState;
  expect(saved).toEqual([]);
});
When("閲覧権限と本文取得の許可があるサーバーのチャンネルに新着が届く", async ({ discord }) => {
  const { harness, saved } = discord.event as FilterState;
  harness.setIntent(true);
  harness.client.emit("messageCreate", {
    id: "409",
    guildId: "1",
    channelId: "20",
    content: "閲覧できる新着",
    author: { username: "葵" },
    createdTimestamp: 2000,
    reference: { type: 0, messageId: "400" },
    attachments: new Map([
      [
        "801",
        {
          id: "801",
          name: "メモ.txt",
          size: 4,
          url: "https://cdn.discordapp.com/attachments/20/801/memo.txt",
        },
      ],
    ]),
  });
  await expect.poll(() => saved.length).toBe(1);
});
Then("その投稿だけが保存先へ渡る", async ({ discord }) => {
  const { saved } = discord.event as FilterState;
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    kind: "create",
    guildId: "1",
    channelId: "20",
    id: "409",
    content: "閲覧できる新着",
    author: "葵",
    reference: { kind: "reply", id: "400" },
    attachments: [{ id: "801", name: "メモ.txt", size: 4 }],
  });
});

When(
  "チャンネル削除、スレッド削除、サーバーの一時障害、Botの離脱、個人宛てのチャンネル削除が届く",
  async ({ discord }) => {
    const { client, gateway } = gatewayHarness([]);
    const saved: IncomingObservation[] = [];
    const sources: SourceChange[] = [];
    const errors: string[] = [];
    let failedOnce = false;
    bindGateway(
      gateway,
      async (event) => {
        saved.push(event);
        return true;
      },
      async (event) => {
        sources.push(event);
        if (!failedOnce) {
          failedOnce = true;
          throw Error("一時的な状態記録失敗");
        }
      },
    );
    const originalError = console.error;
    console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
    try {
      client.ws.emit("CHANNEL_DELETE", { guild_id: "1", id: "20" });
      client.ws.emit("THREAD_DELETE", { guild_id: "1", id: "21" });
      client.ws.emit("GUILD_DELETE", { id: "1", unavailable: true });
      client.ws.emit("GUILD_DELETE", { id: "1" });
      client.ws.emit("CHANNEL_DELETE", { id: "99" });
      await flushMicrotasks();
    } finally {
      console.error = originalError;
    }
    discord.event = { saved, sources, errors };
  },
);
Then("投稿の削除としては扱わず、サーバー内の取得元の状態変化だけを伝える", async ({ discord }) => {
  expect(discord.event).toEqual({
    saved: [],
    sources: [
      { guildId: "1", channelId: "20", state: "removed" },
      { guildId: "1", channelId: "21", state: "removed" },
      { guildId: "1", state: "unavailable" },
      { guildId: "1", state: "left" },
    ],
    errors: ["取得元の状態を記録できませんでした"],
  });
});
