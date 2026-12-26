import { EventEmitter } from "node:events";
import { type Client, Events, GatewayDispatchEvents, PermissionFlagsBits } from "discord.js";
import { expect, it, vi } from "vitest";
import { bindGateway } from "./dispatch.js";

it("キャッシュ済みの本文を含む編集済み投稿も、通知が本文を省略した場合は再記録しない", () => {
  const guild = { id: "1", members: { me: {} } };
  const channel = {
    id: "2",
    guild,
    isTextBased: () => true,
    isDMBased: () => false,
    permissionsFor: () => ({ bitfield: PermissionFlagsBits.ViewChannel }),
  };
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    options: { intents: { has: () => true } },
    channels: { cache: new Map([["2", channel]]) },
  });
  const save = vi.fn(async () => true);
  bindGateway(client as unknown as Client, save, async () => {});
  const cached = {
    guild,
    channel,
    id: "3",
    guildId: "1",
    channelId: "2",
    content: "以前の本文",
    editedTimestamp: 1500,
    inGuild: () => true,
  };
  const update = { guild_id: "1", channel_id: "2", id: "3", embeds: [] };
  client.ws.emit(GatewayDispatchEvents.MessageUpdate, update);
  client.emit(Events.MessageUpdate, cached, cached);
  expect(save).not.toHaveBeenCalled();
  const edited_timestamp = "2026-01-01T00:00:00.000Z";
  client.ws.emit(GatewayDispatchEvents.MessageUpdate, { ...update, content: "", edited_timestamp });
  expect(save).toHaveBeenCalledExactlyOnceWith({
    guildId: "1",
    channelId: "2",
    id: "3",
    kind: "edit",
    content: "",
    editedAt: edited_timestamp,
    extra: null,
  });
});

it("編集されていない投稿に後から付いた埋め込みは、本文を変えずに記録する", () => {
  const guild = { id: "1", members: { me: {} } };
  const channel = {
    guild,
    isTextBased: () => true,
    isDMBased: () => false,
    permissionsFor: () => ({ bitfield: PermissionFlagsBits.ViewChannel }),
  };
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    options: { intents: { has: () => true } },
    channels: { cache: new Map([["2", channel]]) },
  });
  const save = vi.fn(async () => true);
  bindGateway(client as unknown as Client, save, async () => {});
  const timestamp = "2026-01-01T00:00:00.000Z";
  const embeds = [{ title: "合成のプレビュー" }];
  client.ws.emit(GatewayDispatchEvents.MessageUpdate, {
    guild_id: "1",
    channel_id: "2",
    id: "3",
    content: "https://example.com",
    timestamp,
    edited_timestamp: null,
    embeds,
  });
  expect(save).toHaveBeenCalledExactlyOnceWith({
    guildId: "1",
    channelId: "2",
    id: "3",
    kind: "edit",
    editedAt: timestamp,
    extra: { embeds },
  });
});

it("チャンネルとスレッドの消失・一時障害・離脱を投稿の削除と区別する", () => {
  const ws = new EventEmitter();
  const client = Object.assign(new EventEmitter(), { ws });
  const save = vi.fn(async () => true);
  const record = vi.fn(async () => {});
  bindGateway(client as unknown as Client, save, record);
  ws.emit("CHANNEL_DELETE", { guild_id: "1", id: "2" });
  ws.emit("THREAD_DELETE", { guild_id: "1", id: "3" });
  ws.emit("GUILD_DELETE", { id: "1", unavailable: true });
  ws.emit("GUILD_DELETE", { id: "1" });
  expect(save).not.toHaveBeenCalled();
  expect(record.mock.calls).toEqual([
    [{ guildId: "1", channelId: "2", state: "removed" }],
    [{ guildId: "1", channelId: "3", state: "removed" }],
    [{ guildId: "1", state: "unavailable" }],
    [{ guildId: "1", state: "left" }],
  ]);
});

it("同じ投稿の削除は作成の確定を待つが別の投稿を待たせない", async () => {
  const ws = new EventEmitter();
  const guild = { id: "1", members: { me: {} } };
  const channel = {
    guild,
    isTextBased: () => true,
    isDMBased: () => false,
    permissionsFor: () => ({ bitfield: PermissionFlagsBits.ViewChannel }),
  };
  const client = Object.assign(new EventEmitter(), {
    ws,
    channels: { cache: new Map([["2", channel]]) },
    options: { intents: { has: () => true } },
  });
  let finish!: (saved: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  let deleted!: () => void;
  const reached = new Promise<void>((resolve) => {
    deleted = resolve;
  });
  const events: string[] = [];
  bindGateway(
    client as unknown as Client,
    async (event) => {
      events.push(event.kind + event.id);
      if (event.kind === "delete" && event.id === "3") deleted();
      return event.kind === "create" ? pending : true;
    },
    async () => {},
  );
  client.emit(Events.MessageCreate, {
    guildId: "1",
    channelId: "2",
    id: "3",
    content: "合成",
    author: { username: "葵" },
    createdTimestamp: 1000,
  });
  ws.emit("MESSAGE_DELETE_BULK", { guild_id: "1", channel_id: "2", ids: ["3", "4"] });
  expect(events).toEqual(["create3", "delete4"]);
  finish(true);
  await reached;
  expect(events).toEqual(["create3", "delete4", "delete3"]);
});
