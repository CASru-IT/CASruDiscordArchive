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
  bindGateway(client as unknown as Client, save);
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
  });
});
