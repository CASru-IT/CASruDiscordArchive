import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { HistoryDenied } from "@casru/backfill";
import { PermissionFlagsBits as bits, ChannelType, Client, Events, RESTEvents } from "discord.js";
import { expect, it, vi } from "vitest";
import { clientHistory, historyTransport } from "../history/discord.js";
import { connectDiscord } from "./connect.js";
import { bindGateway } from "./dispatch.js";

const place = { guildId: "1", channelId: "2" };
function fixture() {
  const channels = new Map();
  const guild = {
    id: "1",
    name: "合成",
    available: true,
    members: { me: { id: "8" } },
    channels: { cache: channels },
  };
  const get = vi.fn();
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    isReady: () => true,
    options: { intents: { has: () => true } },
    guilds: { cache: new Map([["1", guild]]) },
    channels: { cache: channels, fetch: vi.fn() },
    rest: { get },
  });
  const permissions = {
    has: (flag: bigint) => Boolean(permissions.bitfield & flag),
    bitfield: bits.ViewChannel | bits.ReadMessageHistory,
  };

  const channel = {
    id: "2",
    guild,
    guildId: "1",
    type: ChannelType.GuildText,
    name: "広場",
    parentId: "3",
    isVoiceBased: () => false,
    isDMBased: () => false,
    isThread: () => false,
    isTextBased: () => true,
    permissionsFor: () => permissions,
  };
  channels.set("2", channel);
  channels.set("3", {
    ...channel,
    id: "3",
    type: ChannelType.GuildCategory,
    name: "合成カテゴリ",
    parentId: null,
    isTextBased: () => false,
  });
  const thread = (id: string) => ({
    ...channel,
    type: ChannelType.PublicThread,
    id,
    name: "話題",
    parentId: "2",
    isThread: () => true,
    archivedAt: new Date(100),
  });
  channels.set("4", thread("4"));
  return { client: client as unknown as Client, guild, channel, permissions, get, thread };
}

it("許可した参加先だけの階層を検出し、ロール変更で閲覧不能になった場所を反映する", async () => {
  const { client, guild, permissions } = fixture();
  const discover = vi.fn(async () => {});
  const save = vi.fn(async () => true);
  client.guilds.cache.set("55", { ...guild, id: "55" } as never);
  const session = bindGateway(client, save, async () => {}, { allowed: new Set(["1"]), discover });
  client.emit(Events.ClientReady, client as Client<true>);
  await session?.settled();
  expect(discover).toHaveBeenCalledTimes(1);
  expect(discover).toHaveBeenCalledWith({
    id: "1",
    name: "合成",
    nodes: expect.arrayContaining([
      { id: "2", name: "広場", kind: "channel", position: 0, parentId: "3", accessible: true },
      {
        id: "3",
        name: "合成カテゴリ",
        kind: "category",
        position: 1,
        parentId: null,
        accessible: true,
      },
      { id: "4", name: "話題", kind: "thread", parentId: "2", accessible: true },
    ]),
  });
  permissions.bitfield = 0n;
  client.emit(Events.GuildRoleUpdate, { guild } as never, { guild } as never);
  await session?.settled();
  expect(discover).toHaveBeenLastCalledWith(
    expect.objectContaining({
      nodes: expect.arrayContaining([expect.objectContaining({ id: "2", accessible: false })]),
    }),
  );
  client.emit(Events.GuildCreate, { ...guild, id: "5" } as never);
  client.ws.emit("MESSAGE_DELETE" as never, { guild_id: "5", channel_id: "6", id: "7" } as never);
  await session?.settled();
  expect(discover).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
});

it("実際の接続設定でSDKが429を再試行する直前にも権限を確認する", async () => {
  const { client: local, permissions } = fixture();
  let calls = 0;
  const server = createServer((_, response) => {
    calls++;
    response.writeHead(calls === 1 ? 429 : 200, {
      "content-type": "application/json",
      "retry-after": "0.01",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset-after": "0.01",
      via: "test",
    });
    response.end(calls === 1 ? '{"retry_after":0.01}' : "[]");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const login = vi.spyOn(Client.prototype, "login").mockImplementation(async function (
    this: Client,
  ) {
    this.emit(Events.ClientReady, this as Client<true>);
    return "synthetic";
  });
  try {
    const connection = await connectDiscord(
      new Set(),
      "synthetic",
      [],
      async () => true,
      async () => {},
      async () => {},
      () => {},
    );
    try {
      const real = login.mock.contexts[0] as Client;
      const address = server.address();
      if (!address || typeof address === "string") throw Error("試験用ポートなし");
      expect(real.rest.options.makeRequest).toBe(historyTransport);
      real.rest.options.api = "http://127.0.0.1:" + address.port;
      real.rest.setToken("synthetic");
      real.rest.once(RESTEvents.RateLimited, () => {
        permissions.bitfield = 0n;
      });
      Object.assign(local, { rest: real.rest });
      const source = clientHistory(local, new Set(["1"]));
      await expect(source.page(place, "11")).rejects.toBeInstanceOf(HistoryDenied);
      expect(calls).toBe(1);
      expect(permissions.bitfield).toBe(0n);
    } finally {
      await connection.close();
    }
  } finally {
    login.mockRestore();
    server.close();
  }
});

it("チャンネルをまたぐ一括取得でも直近60秒に最大100件を30回まで要求する", async () => {
  vi.useFakeTimers();
  try {
    const { client, get } = fixture();
    const source = clientHistory(client, new Set(["1"]));
    get.mockResolvedValue([]);
    const pages = Promise.all(
      Array.from({ length: 31 }, (_, i) =>
        source.page({ ...place, channelId: i % 2 ? "4" : "2" }, String(100 - i)),
      ),
    );
    await vi.advanceTimersByTimeAsync(59999);
    expect(get).toHaveBeenCalledTimes(30);
    expect(get.mock.calls.every(([, options]) => options.query.get("limit") === "100")).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await pages;
    expect(get).toHaveBeenCalledTimes(31);
  } finally {
    vi.useRealTimers();
  }
});

it("429の待機中は別の要求も送らない", async () => {
  vi.useFakeTimers();
  try {
    const { client, get } = fixture();
    const source = clientHistory(client, new Set(["1"]));
    get.mockRejectedValueOnce({ status: 429, retry_after: 3 }).mockResolvedValue([]);
    const pages = Promise.all([source.page(place, "11"), source.page(place, "9")]);
    await vi.advanceTimersByTimeAsync(2999);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2001);
    await pages;
    expect(get).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("手動取得の間隔を共有し、429の指定と待機中の権限喪失を反映する", async () => {
  vi.useFakeTimers();
  try {
    const { client, get, permissions } = fixture();
    const source = clientHistory(client, new Set(["1"]));
    const times: number[] = [];
    get.mockImplementation(async () => {
      times.push(performance.now());
      if (times.length === 2) throw { status: 429, retry_after: 2.5 };
      return [];
    });
    await source.page(place, "11");
    await vi.advanceTimersByTimeAsync(300);
    const next = source.page({ ...place, channelId: "4" }, "10");
    await vi.advanceTimersByTimeAsync(4500);
    await next;
    expect(times).toEqual([0, 2000, 4500]);
    const denied = expect(source.page(place, "9")).rejects.toBeInstanceOf(HistoryDenied);
    await vi.advanceTimersByTimeAsync(100);
    permissions.bitfield = 0n;
    await vi.advanceTimersByTimeAsync(2000);
    await denied;
    expect(get).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("履歴は読める対象に限定し、上限と添付、権限喪失、取得拒否を区別する", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { client, get, permissions, guild } = fixture();
  const source = clientHistory(client, new Set(["1"]));
  const denied = clientHistory(client, new Set());
  expect(denied.readable(place)).toBe(false);
  await expect(denied.page(place, "11")).rejects.toBeInstanceOf(HistoryDenied);
  await expect(denied.threads(place)).rejects.toBeInstanceOf(HistoryDenied);
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValueOnce([
    {
      channel_id: "2",
      id: "9",
      timestamp: new Date(10).toISOString(),
      content: "合成",
      author: { username: "投稿者" },
      attachments: [
        { id: "10", size: 1, filename: "a", url: "https://cdn.discordapp.com/attachments/a" },
      ],
    },
  ]);
  const posts = await source.page(place, "11");
  expect(get).toHaveBeenCalledWith("/channels/2/messages", {
    query: new URLSearchParams({ before: "11", limit: "100" }),
  });
  expect(posts).toMatchObject([
    { ...place, id: "9", kind: "create", content: "合成", attachments: [{ id: "10", name: "a" }] },
  ]);
  expect(JSON.stringify(posts)).not.toContain("https:");
  get.mockRejectedValueOnce({ status: 403 });
  await expect(source.page(place, "11")).rejects.toBeInstanceOf(HistoryDenied);
  get.mockRejectedValueOnce({ status: 503 });
  await expect(source.page(place, "11")).rejects.not.toBeInstanceOf(HistoryDenied);
  guild.available = false;
  expect(source.readable(place)).toBe(false);
  guild.available = true;
  permissions.bitfield = bits.ViewChannel;
  expect(source.readable(place)).toBe(false);
  await expect(source.page(place, "11")).rejects.toBeInstanceOf(HistoryDenied);
  expect(get).toHaveBeenCalledTimes(3);
});

it("公開と参加した非公開の次ページまで列挙し、キャッシュにないスレッドを確認する", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { client, get, permissions } = fixture();
  const source = clientHistory(client, new Set(["1"]));
  const batch = (id: string, has_more = false) => ({
    threads: [
      {
        id,
        parent_id: "2",
        name: "合成",
        thread_metadata: { archive_timestamp: "2020-01-01T00:00:00Z" },
      },
    ],
    has_more,
  });
  get
    .mockResolvedValueOnce(batch("4"))
    .mockResolvedValueOnce(batch("5", true))
    .mockResolvedValueOnce(batch("6"))
    .mockResolvedValueOnce(batch("7", true))
    .mockResolvedValueOnce(batch("8"));
  expect((await source.threads(place)).map((t) => t.id).sort()).toEqual(["4", "5", "6", "7", "8"]);
  expect(client.channels.fetch).toHaveBeenCalledTimes(4);
  expect(performance.now()).toBe(8000);
  expect(get.mock.calls[2]?.[1].query.get("before")).toBe("2020-01-01T00:00:00Z");
  expect(get.mock.calls[4]?.[1].query.get("before")).toBe("7");
  permissions.bitfield |= bits.ManageThreads;
  get
    .mockResolvedValueOnce(batch("4"))
    .mockResolvedValueOnce(batch("5"))
    .mockResolvedValueOnce(batch("7"));
  await source.threads(place);
  expect(get.mock.calls.at(-1)?.[0]).toBe("/channels/2/threads/archived/private");
});

it("検出失敗で受信を止め、再検出後に許可した場所の新着だけを保存する", async () => {
  const { client, guild, channel } = fixture();
  const discover = vi.fn(async () => {}).mockRejectedValueOnce(Error("合成"));
  const mark = vi.fn(async () => {});
  const save = vi.fn(async () => true);
  const state = bindGateway(client, save, mark, { allowed: new Set(["1"]), discover });
  const post = {
    ...place,
    id: "12",
    content: "合成",
    author: { username: "人" },
    createdTimestamp: 42,
  };
  const emit = () => client.emit(Events.MessageCreate, post as never);
  client.emit(Events.GuildCreate, guild as never);
  emit();
  await state.settled();
  expect(save).not.toHaveBeenCalled();
  client.emit(Events.ChannelUpdate, channel as never, channel as never);
  emit();
  await state.settled();
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "create", id: "12" }),
  );
  const other = { ...guild, id: "5" };
  guild.channels.cache.set("6", { ...channel, id: "6", guild: other, guildId: "5" });
  client.emit(Events.MessageCreate, { ...post, guildId: "5", channelId: "6" } as never);
  const raw = client.ws as unknown as EventEmitter;
  const foreign = { guild_id: "5", channel_id: "6", id: "12" };
  raw.emit("MESSAGE_UPDATE", {
    ...foreign,
    content: "編集",
    edited_timestamp: "2025-01-01T00:00:00Z",
  });
  raw.emit("MESSAGE_DELETE_BULK", { ...foreign, ids: ["12"] });
  raw.emit("CHANNEL_DELETE", foreign);
  raw.emit("THREAD_DELETE", foreign);
  raw.emit("GUILD_DELETE", { id: "5" });
  await state.settled();
  expect(save).toHaveBeenCalledTimes(1);
  expect(mark.mock.calls).not.toContainEqual([expect.objectContaining({ guildId: "5" })]);
});

it("検出中に離脱したら古い参加状態に戻さず、Bot自身の権限と非公開の参加を再確認する", async () => {
  const { client, guild, thread, permissions } = fixture();
  const item = { ...thread("5"), type: ChannelType.PrivateThread, joined: false };
  guild.channels.cache.set("5", item);
  const history = clientHistory(client, new Set(["1"]));
  expect(history.readable({ ...place, channelId: "5" })).toBe(false);
  function signal() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { resolve, promise };
  }
  const pending = signal();
  const started = signal();
  const events: string[] = [];
  const discover = vi.fn(async (g: { nodes: { id: string; accessible: boolean }[] }) => {
    events.push("start");
    started.resolve();
    await pending.promise;
    events.push(g.nodes.find((n) => n.id === "5")?.accessible ? "access" : "denied");
  });
  const state = bindGateway(
    client,
    async () => true,
    async (e) => {
      events.push(e.state);
    },
    { allowed: new Set(["1"]), discover },
  );
  client.emit(Events.ThreadCreate, item as never, true);
  await started.promise;
  (client.ws as unknown as EventEmitter).emit("GUILD_DELETE", { id: "1" });
  pending.resolve();
  await state.settled();
  expect(events).toEqual(["start", "denied", "left"]);
  expect(state.ready("1")).toBe(false);
  client.emit(Events.GuildCreate, guild as never);
  await state.settled();
  expect(events.at(-1)).toBe("denied");
  permissions.bitfield |= bits.ManageThreads;
  const me = { guild, id: "8" };
  client.emit(Events.GuildMemberUpdate, me as never, me as never);
  await state.settled();
  expect(events.at(-1)).toBe("access");
  permissions.bitfield &= ~bits.ManageThreads;
  client.emit(Events.GuildMemberUpdate, me as never, me as never);
  await state.settled();
  expect(events.at(-1)).toBe("denied");
  expect(history.readable({ ...place, channelId: "5" })).toBe(false);
  const calls = discover.mock.calls.length;
  item.joined = true;
  client.emit(Events.ThreadMembersUpdate, new Map() as never, new Map() as never, item as never);
  await state.settled();
  expect(discover).toHaveBeenCalledTimes(calls + 1);
  expect(events.slice(-2)).toEqual(["start", "access"]);
  expect(history.readable({ ...place, channelId: "5" })).toBe(true);
});

it("模擬起動では秘密に触れず、接続先と秘密が欠けたときやログイン失敗時に秘密を出さない", async () => {
  const { startInput } = await import("./input.js");
  const mock = vi.fn(async () => {});
  const secret = vi.fn(() => "synthetic.credential");
  const connect = vi.fn(async () => {
    throw Error("synthetic.credential");
  });
  await startInput("local", undefined, secret, mock, connect);
  expect(mock).toHaveBeenCalledOnce();
  expect(secret).not.toHaveBeenCalled();
  for (const ids of [undefined, "", "0", "x", "1,"]) {
    await expect(startInput("discord", ids, secret, mock, connect)).rejects.toThrow(/接続/);
  }
  for (const read of [
    () => "",
    () => {
      throw Error("synthetic.credential");
    },
  ]) {
    await expect(startInput("discord", "1", read, mock, connect)).rejects.toThrow(
      /^Discordの接続設定を確認してください$/,
    );
  }
  expect(connect).not.toHaveBeenCalled();
  await expect(startInput("discord", "1", secret, mock, connect)).rejects.toThrow(
    /^Discordの接続設定を確認してください$/,
  );
  expect(connect).toHaveBeenCalledExactlyOnceWith(new Set(["1"]), "synthetic.credential");
  await expect(startInput("discord", "1", secret, mock, connect)).rejects.not.toHaveProperty(
    "cause",
  );
  expect(mock).toHaveBeenCalledOnce();
});

it("再検出中は同じ投稿の新着・編集・削除の順を保ち、再検出失敗から復帰するまで保存しない", async () => {
  const { client, guild, channel } = fixture();
  const discover = vi.fn(async () => {});
  const events: string[] = [];
  const state = bindGateway(
    client,
    async (e) => {
      events.push(e.kind);
      return true;
    },
    async () => {},
    { allowed: new Set(["1"]), discover },
  );
  const emit = () =>
    client.emit(Events.MessageCreate, {
      ...place,
      id: "14",
      author: { username: "合成" },
      createdTimestamp: 10,
      content: "合成",
    } as never);
  client.emit(Events.GuildCreate, guild as never);
  emit();
  const raw = client.ws as unknown as EventEmitter;
  const key = { guild_id: "1", channel_id: "2", id: "14" };
  raw.emit("MESSAGE_UPDATE", { ...key, content: "編集", edited_timestamp: "2026-01-01T00:00:00Z" });
  raw.emit("MESSAGE_DELETE", key);
  await state.settled();
  expect(events).toEqual(["create", "edit", "delete"]);
  discover.mockRejectedValueOnce(Error("合成"));
  client.emit(Events.ChannelUpdate, channel as never, channel as never);
  emit();
  await state.settled();
  expect(state.ready("1")).toBe(false);
  expect(events).toHaveLength(3);
  const history = clientHistory(client, new Set(["1"]), state.ready);
  expect(history.readable(place)).toBe(false);
  await expect(history.page(place, "15")).rejects.toBeInstanceOf(HistoryDenied);
  await expect(history.threads(place)).rejects.toBeInstanceOf(HistoryDenied);
  expect(client.rest.get).not.toHaveBeenCalled();
  client.emit(Events.GuildAvailable, guild as never);
  await state.settled();
  expect(state.ready("1")).toBe(true);
  expect(history.readable(place)).toBe(true);
});

it("起動時に既知のスレッドを再確認し取得不能な場所を復活させず、停止中に離脱した先を区別する", async () => {
  const { client, guild, thread } = fixture();
  const discover = vi.fn(async () => {});
  const mark = vi.fn(async () => {});
  vi.mocked(client.channels.fetch).mockImplementation(async (id) => {
    if (id === "6") throw { status: 403 };
    const t = thread(id);
    guild.channels.cache.set(id, t);
    return t as never;
  });
  const state = bindGateway(client, async () => true, mark, {
    allowed: new Set(["1", "7"]),
    discover,
    known: () => ["5", "6"],
  });
  client.emit(Events.ClientReady, client as Client<true>);
  await state.settled();
  expect(discover).toHaveBeenCalledWith(
    expect.objectContaining({
      nodes: expect.arrayContaining([expect.objectContaining({ id: "5", accessible: true })]),
    }),
  );
  expect(discover).not.toHaveBeenCalledWith(
    expect.objectContaining({
      nodes: expect.arrayContaining([expect.objectContaining({ id: "6", accessible: true })]),
    }),
  );
  expect(mark).toHaveBeenCalledWith({ guildId: "7", state: "left" });
});

it("正常な再検出の途中と切断中は権限拒否と区別して履歴を中断する", async () => {
  const { client, guild, channel, get } = fixture();
  const state = bindGateway(
    client,
    async () => true,
    async () => {},
    { allowed: new Set(["1"]), discover: async () => {} },
  );
  client.emit(Events.GuildCreate, guild as never);
  await state.settled();
  const source = clientHistory(client, new Set(["1"]), state.ready);
  get.mockImplementationOnce(async () => {
    client.emit(Events.ChannelUpdate, channel as never, channel as never);
    return [];
  });
  const page = source.page(place, "12");
  await expect(page).rejects.toThrow("手動取得を中断");
  await expect(page).rejects.not.toBeInstanceOf(HistoryDenied);
  await state.settled();
  expect(source.readable(place)).toBe(true);
  (client as unknown as EventEmitter).emit(Events.ShardDisconnect, {}, 0);
  expect(() => source.readable(place)).toThrow("手動取得を中断");
  (client as unknown as EventEmitter).emit(Events.ShardResume, 0, 0);
  await state.settled();
  expect(source.readable(place)).toBe(true);
});

it("検出後にキャッシュから消えたスレッドは再検出で閲覧可否を確認し直す", async () => {
  const { client, guild, channel, thread } = fixture();
  const state = bindGateway(
    client,
    async () => true,
    async () => {},
    { allowed: new Set(["1"]), discover: async () => {} },
  );
  client.emit(Events.GuildCreate, guild as never);
  await state.settled();
  guild.channels.cache.delete("4");
  vi.mocked(client.channels.fetch).mockImplementation(async (id) => {
    const c = thread(id);
    guild.channels.cache.set(id, c);
    return c as never;
  });
  client.emit(Events.ChannelUpdate, channel as never, channel as never);
  await state.settled();
  expect(client.channels.fetch).toHaveBeenCalledWith("4");
  expect(
    clientHistory(client, new Set(["1"]), state.ready).readable({ ...place, channelId: "4" }),
  ).toBe(true);
});

it("一時切断で履歴を中断し、再識別と再開の両方で全シャードの復帰後に再検出する", async () => {
  const { client, guild } = fixture();
  const discover = vi.fn(async () => {});
  const missed = vi.fn();
  const state = bindGateway(
    client,
    async () => true,
    async () => {},
    { allowed: new Set(["1"]), discover, missed },
  );
  const events = client as unknown as EventEmitter;
  events.emit(Events.ClientReady, client);
  await state.settled();
  const history = clientHistory(client, new Set(["1"]), state.ready);
  events.emit(Events.ShardReconnecting, 0);
  events.emit(Events.ShardReconnecting, 1);
  expect(missed).toHaveBeenCalled();
  expect(() => history.readable(place)).toThrow("手動取得を中断");
  guild.name = "再識別後";
  events.emit(Events.ShardReady, 0);
  await state.settled();
  expect(() => history.readable(place)).toThrow("手動取得を中断");
  events.emit(Events.ShardResume, 1, 0);
  await state.settled();
  expect(discover).toHaveBeenLastCalledWith(expect.objectContaining({ name: "再識別後" }));
  expect(history.readable(place)).toBe(true);
  events.emit(Events.ShardReconnecting, 0);
  guild.name = "再参加";
  events.emit(Events.ShardReady, 0);
  await state.settled();
  expect(discover).toHaveBeenLastCalledWith(expect.objectContaining({ name: "再参加" }));
  expect(history.readable(place)).toBe(true);
});

it("再開の直前に再送された投稿を権限再確認後に受信順で保存し、切断が続く間はチェックポイントを進めない", async () => {
  const { client } = fixture();
  const saved: string[] = [];
  const state = bindGateway(
    client,
    async (e) => {
      saved.push(e.kind);
      return true;
    },
    async () => {},
    { allowed: new Set(["1"]), discover: async () => {} },
  );
  const events = client as unknown as EventEmitter;
  events.emit(Events.ClientReady, client);
  await state.settled();
  events.emit(Events.ShardReconnecting, 0);
  events.emit(Events.MessageCreate, {
    ...place,
    id: "20",
    author: { username: "合成" },
    content: "投稿",
    createdTimestamp: 10,
  });
  const raw = client.ws as unknown as EventEmitter;
  const key = { guild_id: "1", channel_id: "2", id: "20" };
  raw.emit("MESSAGE_UPDATE", { ...key, content: "編集", edited_timestamp: "2026-01-01T00:00:00Z" });
  raw.emit("MESSAGE_DELETE", key);
  for (let i = 0; i < 3; i++) await state.synced();
  expect(saved).toEqual([]);
  events.emit(Events.ShardResume, 0, 0);
  await state.settled();
  expect(saved).toEqual(["create", "edit", "delete"]);
  expect(state.connected()).toBe(true);
  events.emit(Events.ShardDisconnect, {}, 0);
  for (let i = 0; i < 3; i++) expect(state.connected()).toBe(false);
});
it("自動検出では起動時と新たに参加したサーバーを検出する", async () => {
  const { client, guild } = fixture();
  const discover = vi.fn(async () => {});
  const allowed = new Set<string>();
  const session = bindGateway(
    client,
    async () => true,
    async () => {},
    { allowed, discover, automatic: allowed },
  );
  client.emit(Events.ClientReady, client as Client<true>);
  await session.settled();
  expect(allowed.has("1")).toBe(true);
  client.emit(Events.GuildCreate, { ...guild, id: "55" } as never);
  await session.settled();
  expect(allowed.has("55")).toBe(true);
  expect(discover).toHaveBeenCalledTimes(2);
});
