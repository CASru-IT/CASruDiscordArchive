import { EventEmitter } from "node:events";
import { HistoryDenied } from "@casru/backfill";
import { PermissionFlagsBits as bits, ChannelType, type Client, Events } from "discord.js";
import { expect, it, vi } from "vitest";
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
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    isReady: () => true,
    options: { intents: { has: () => true } },
    guilds: { cache: new Map([["1", guild]]) },
    channels: { cache: channels },
  });
  const permissions = { bitfield: bits.ViewChannel | bits.ReadMessageHistory };
  const fetch = vi.fn(async () => new Map());
  const fetchArchived = vi.fn();
  const channel = {
    id: "2",
    guild,
    guildId: "1",
    type: ChannelType.GuildText,
    name: "広場",
    parentId: "3",
    messages: { fetch },
    threads: { fetchArchived },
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
  return {
    client: client as unknown as Client,
    guild,
    channel,
    permissions,
    fetch,
    fetchArchived,
    thread,
  };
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
  const { client, fetch, permissions } = fixture();
  const { discordHistory } = await import("../history/discord.js");
  const source = discordHistory(client, new Set(["1"]));
  expect(discordHistory(client, new Set()).readable(place)).toBe(false);
  fetch.mockResolvedValueOnce(
    new Map([
      [
        "9",
        {
          ...place,
          id: "9",
          createdTimestamp: 10,
          content: "合成",
          author: { username: "投稿者" },
          attachments: new Map([
            [
              "10",
              { id: "10", size: 1, name: "a", url: "https://cdn.discordapp.com/attachments/a" },
            ],
          ]),
        },
      ],
    ]),
  );
  const posts = await source.page(place, "11");
  expect(fetch).toHaveBeenCalledWith({ before: "11", limit: 100, cache: false });
  expect(posts).toMatchObject([
    { ...place, id: "9", kind: "create", content: "合成", attachments: [{ id: "10", name: "a" }] },
  ]);
  expect(JSON.stringify(posts)).not.toContain("https:");
  fetch.mockRejectedValueOnce({ status: 403 });
  await expect(source.page(place, "11")).rejects.toBeInstanceOf(HistoryDenied);
  fetch.mockRejectedValueOnce({ status: 503 });
  await expect(source.page(place, "11")).rejects.not.toBeInstanceOf(HistoryDenied);
  permissions.bitfield = bits.ViewChannel;
  expect(source.readable(place)).toBe(false);
  await expect(source.page(place, "11")).rejects.toBeInstanceOf(HistoryDenied);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("活動中、公開の次ページと参加した非公開を列挙し、管理権限があれば全非公開を見る", async () => {
  const { client, thread, fetchArchived, permissions } = fixture();
  const { discordHistory } = await import("../history/discord.js");
  const source = discordHistory(client, new Set(["1"]));
  const batch = (id: string, hasMore = false) => ({
    threads: new Map([[id, thread(id)]]),
    hasMore,
  });
  fetchArchived
    .mockResolvedValueOnce(batch("5", true))
    .mockResolvedValueOnce(batch("6"))
    .mockResolvedValueOnce(batch("7", true))
    .mockResolvedValueOnce(batch("8"));
  expect((await source.threads(place)).map((t) => t.id).sort()).toEqual(["4", "5", "6", "7", "8"]);
  expect(fetchArchived.mock.calls[1]?.[0]).toMatchObject({ type: "public", before: new Date(100) });
  expect(fetchArchived.mock.calls[3]?.[0]).toMatchObject({
    type: "private",
    fetchAll: false,
    before: "7",
  });
  permissions.bitfield |= bits.ManageThreads;
  fetchArchived.mockResolvedValueOnce(batch("5")).mockResolvedValueOnce(batch("7"));
  await source.threads(place);
  expect(fetchArchived.mock.calls.at(-1)?.[0]).toMatchObject({ type: "private", fetchAll: true });
});
