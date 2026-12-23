import { EventEmitter } from "node:events";
import { HistoryDenied } from "@casru/backfill";
import { PermissionFlagsBits as bits, ChannelType, type Client, Events } from "discord.js";
import { expect, it, vi } from "vitest";
import { clientHistory } from "../history/discord.js";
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
  const session = bindGateway(client, save, async () => {}, { allowed: new Set(["1"]), discover });
  client.emit(Events.ClientReady, client as Client<true>);
  await session?.settled();
  expect(discover).toHaveBeenCalledWith({
    id: "1",
    name: "合成",
    nodes: [
      { id: "2", name: "広場", kind: "channel", parentId: "3", accessible: true },
      { id: "3", name: "合成カテゴリ", kind: "category", parentId: null, accessible: true },
      { id: "4", name: "話題", kind: "thread", parentId: "2", accessible: true },
    ],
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

it("履歴は読める対象に限定し、上限と添付、権限喪失、取得拒否を区別する", async () => {
  const { client, get, permissions, guild } = fixture();
  const source = clientHistory(client, new Set(["1"]));
  expect(clientHistory(client, new Set()).readable(place)).toBe(false);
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

it("公開と参加した非公開の次ページまで列挙し、キャッシュにないスレッドを確認する", async () => {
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
