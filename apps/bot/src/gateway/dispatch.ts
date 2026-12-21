import type { Observation } from "@casru/archive";
import {
  type Client,
  Events,
  GatewayDispatchEvents,
  GatewayIntentBits,
  type GatewayMessageUpdateDispatchData,
} from "discord.js";
import { access, normalize } from "./normalize.js";

type Accept = (event: Observation) => Promise<boolean>;
export function receive(
  save: Accept,
  kind: Observation["kind"],
  message: Parameters<typeof normalize>[1],
  permissions: bigint,
  contentIntent: boolean,
) {
  if (!access(permissions, contentIntent, "live")) return Promise.resolve(false);
  const event = normalize(kind, message);
  return event ? save(event) : Promise.resolve(false);
}

// The local entry point never creates or logs in a Discord client.
export function bindGateway(client: Client, save: Accept) {
  function dispatch(kind: Observation["kind"], message: Parameters<typeof normalize>[1]) {
    const channel = client.channels.cache.get(message.channelId);
    if (
      !channel?.isTextBased() ||
      channel.isDMBased() ||
      channel.guild.id !== message.guildId ||
      !channel.guild.members.me
    )
      return;
    const permissions = channel.permissionsFor(channel.guild.members.me)?.bitfield ?? 0n;
    void receive(
      save,
      kind,
      message,
      permissions,
      client.options.intents.has(GatewayIntentBits.MessageContent),
    ).catch(() => console.error("新着の保存に失敗しました"));
  }
  client.on(Events.MessageCreate, (message) => dispatch("create", message));
  // The high-level MessageUpdate has already merged omitted fields from the cache.
  client.ws.on(
    GatewayDispatchEvents.MessageUpdate,
    (data: Partial<GatewayMessageUpdateDispatchData>) => {
      if (
        !data.guild_id ||
        !data.id ||
        !data.channel_id ||
        typeof data.content !== "string" ||
        !data.edited_timestamp
      )
        return;
      const editedTimestamp = Date.parse(data.edited_timestamp);
      if (!Number.isFinite(editedTimestamp)) return;
      dispatch("edit", {
        guildId: data.guild_id,
        channelId: data.channel_id,
        id: data.id,
        content: data.content,
        editedTimestamp,
      });
    },
  );
  client.on(Events.MessageDelete, (message) => dispatch("delete", message));
}
