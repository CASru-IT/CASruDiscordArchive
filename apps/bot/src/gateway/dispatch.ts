import type { IncomingObservation as Observation, Reaction } from "@casru/archive";
import type { SourceChange } from "@casru/scope";
import {
  type Client,
  Events,
  GatewayDispatchEvents,
  GatewayIntentBits,
  type GatewayMessageUpdateDispatchData,
} from "discord.js";
import { type Discovery, permissions as granted, trackGuilds } from "./discovery.js";
import { access, normalize } from "./normalize.js";

type Accept = (event: Observation) => Promise<boolean>;
type PostKind = Exclude<Observation["kind"], "react">;
export function receive(
  save: Accept,
  kind: PostKind,
  message: Parameters<typeof normalize>[1],
  permissions: bigint,
  contentIntent: boolean,
) {
  if (!access(permissions, contentIntent, "live")) return Promise.resolve(false);
  const event = normalize(kind, message);
  return event ? save(event) : Promise.resolve(false);
}

// The local entry point never creates or logs in a Discord client.
export function bindGateway(
  client: Client,
  save: Accept,
  markSource: (event: SourceChange) => Promise<void>,
  options?: Discovery,
) {
  const tracker = options ? trackGuilds(client, options, markSource) : undefined;
  function accept(event: Observation) {
    if (!tracker) return save(event);
    return tracker.beforeSave(event.guildId).then(() => {
      if (event.kind !== "delete") {
        const ch = client.guilds.cache.get(event.guildId)?.channels.cache.get(event.channelId);
        if (!tracker.ready(event.guildId) || !ch || !access(granted(ch), true, "live"))
          return false;
      }
      return save(event);
    });
  }
  // Serialize writes to one ID without making unrelated channels wait.
  const pending = new Map<string, Promise<boolean>>();
  function ordered(event: Observation) {
    if (options && !options.allowed.has(event.guildId)) return Promise.resolve(false);
    const previous = pending.get(event.id);
    const task = (previous ? previous.then(() => accept(event)) : accept(event))
      .catch(() => {
        options?.missed?.();
        console.error("通知の保存に失敗しました");
        return false;
      })
      .finally(() => {
        if (pending.get(event.id) === task) pending.delete(event.id);
      });
    pending.set(event.id, task);
    return task;
  }
  function dispatch(kind: PostKind, message: Parameters<typeof normalize>[1]) {
    const channel = client.channels.cache.get(message.channelId);
    if (
      !channel?.isTextBased() ||
      channel.isDMBased() ||
      channel.guild.id !== message.guildId ||
      !channel.guild.members.me
    )
      return;
    const permissions = options
      ? granted(channel)
      : (channel.permissionsFor(channel.guild.members.me)?.bitfield ?? 0n);
    void receive(
      ordered,
      kind,
      message,
      permissions,
      client.options.intents.has(GatewayIntentBits.MessageContent),
    ).catch(() => console.error("新着の保存に失敗しました"));
  }
  client.on(Events.MessageCreate, (message) =>
    dispatch("create", {
      id: message.id,
      channelId: message.channelId,
      guildId: message.guildId,
      author: message.author,
      content: message.content,
      createdTimestamp: message.createdTimestamp,
      editedTimestamp: message.editedTimestamp,
      reference: message.reference,
      attachments: message.attachments?.values() ?? [],
      embeds: message.embeds,
      components: message.components,
      stickers: message.stickers?.values(),
    }),
  );
  // Raw events also cover posts that the cache no longer holds.
  type Reacted = {
    guild_id?: string | undefined;
    channel_id: string;
    message_id: string;
  };
  type EmojiData = { id: string | null; name: string | null; animated?: boolean | undefined };
  const emojiOf = ({ id, name, animated }: EmojiData) => ({
    id,
    // Discord omits the name of an emoji it has already deleted.
    name: name ?? id ?? "",
    animated: !!animated,
  });
  function react(data: Reacted, reaction: Reaction) {
    const { guild_id: guildId, channel_id: channelId, message_id: id } = data;
    const channel = client.channels.cache.get(channelId);
    if (
      !guildId ||
      !channel?.isTextBased() ||
      channel.isDMBased() ||
      channel.guild.id !== guildId ||
      !channel.guild.members.me
    )
      return;
    const permissions = options
      ? granted(channel)
      : (channel.permissionsFor(channel.guild.members.me)?.bitfield ?? 0n);
    if (!access(permissions, client.options.intents.has(GatewayIntentBits.MessageContent), "live"))
      return;
    void ordered({ kind: "react", guildId, channelId, id, ...reaction });
  }
  type One = Reacted & { user_id: string; emoji: EmojiData; burst?: boolean };
  client.ws.on(
    GatewayDispatchEvents.MessageReactionAdd,
    (data: One & { member?: { user?: { username?: string } } | undefined }) => {
      const userName = data.member?.user?.username;
      react(data, {
        action: "add",
        emoji: emojiOf(data.emoji),
        userId: data.user_id,
        ...(userName ? { userName } : {}),
        burst: !!data.burst,
      });
    },
  );
  client.ws.on(GatewayDispatchEvents.MessageReactionRemove, (data: One) =>
    react(data, {
      action: "remove",
      emoji: emojiOf(data.emoji),
      userId: data.user_id,
      burst: !!data.burst,
    }),
  );
  client.ws.on(GatewayDispatchEvents.MessageReactionRemoveAll, (data: Reacted) =>
    react(data, { action: "clear" }),
  );
  client.ws.on(
    GatewayDispatchEvents.MessageReactionRemoveEmoji,
    (data: Reacted & { emoji: EmojiData }) =>
      react(data, { action: "clear", emoji: emojiOf(data.emoji) }),
  );
  // The high-level MessageUpdate has already merged omitted fields from the cache.
  client.ws.on(
    GatewayDispatchEvents.MessageUpdate,
    (data: Partial<GatewayMessageUpdateDispatchData>) => {
      if (!data.guild_id || !data.id || !data.channel_id) return;
      // A link preview arrives after the post without counting as an edit. Only what was added
      // is taken then, dated as the post itself.
      if (!data.edited_timestamp) {
        const createdTimestamp = Date.parse(data.timestamp ?? "");
        if (data.embeds?.length && Number.isFinite(createdTimestamp))
          dispatch("edit", {
            guildId: data.guild_id,
            channelId: data.channel_id,
            id: data.id,
            embeds: data.embeds,
            ...(data.components ? { components: data.components } : {}),
            ...(data.sticker_items ? { stickers: data.sticker_items } : {}),
            editedTimestamp: createdTimestamp,
          });
        return;
      }
      if (typeof data.content !== "string" && !Array.isArray(data.attachments)) return;
      const editedTimestamp = Date.parse(data.edited_timestamp);
      if (!Number.isFinite(editedTimestamp)) return;
      dispatch("edit", {
        guildId: data.guild_id,
        channelId: data.channel_id,
        id: data.id,
        ...(data.content === undefined ? {} : { content: data.content }),
        ...(data.embeds ? { embeds: data.embeds } : {}),
        ...(data.components ? { components: data.components } : {}),
        ...(data.sticker_items ? { stickers: data.sticker_items } : {}),
        ...(data.attachments
          ? {
              attachments: data.attachments.map((f) => ({
                id: f.id,
                name: f.filename,
                size: f.size,
                url: f.url,
              })),
            }
          : {}),
        editedTimestamp,
      });
    },
  );
  // Raw deletion events contain IDs even when the cache has already evicted the message.
  const deleted = (data: { guild_id?: string; channel_id: string }, id: string) => {
    if (data.guild_id && data.channel_id && id)
      void ordered({ kind: "delete", guildId: data.guild_id, channelId: data.channel_id, id });
  };
  client.ws.on(GatewayDispatchEvents.MessageDelete, (data) => deleted(data, data.id));
  client.ws.on(GatewayDispatchEvents.MessageDeleteBulk, (data) => {
    for (const id of data.ids) deleted(data, id);
  });
  function lost(event: SourceChange) {
    if (tracker) return tracker.lost(event);
    void markSource(event).catch(() => console.error("取得元の状態を記録できませんでした"));
  }
  const removed = (data: { guild_id?: string; id: string }) => {
    if (data.guild_id) lost({ guildId: data.guild_id, channelId: data.id, state: "removed" });
  };
  client.ws.on(GatewayDispatchEvents.ChannelDelete, removed);
  client.ws.on(GatewayDispatchEvents.ThreadDelete, removed);
  client.ws.on(GatewayDispatchEvents.GuildDelete, (data) =>
    lost({ guildId: data.id, state: data.unavailable ? "unavailable" : "left" }),
  );
  return {
    ready: (id: string) => tracker?.historyReady(id) ?? false,
    connected: () => tracker?.connected() ?? false,
    remember: tracker?.remember,
    refresh: tracker?.refresh,
    retry: tracker?.retry,
    async settled() {
      await tracker?.settled();
      await Promise.all(pending.values());
    },
    synced: () => tracker?.settled(),
  };
}
