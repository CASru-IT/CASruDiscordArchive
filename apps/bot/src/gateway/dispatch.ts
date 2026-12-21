import type { Observation } from "@casru/archive";
import {
  type Client,
  Events,
  GatewayIntentBits,
  type Message,
  type PartialMessage,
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
  function dispatch(kind: Observation["kind"], message: Message | PartialMessage) {
    if (!message.inGuild() || !message.guild.members.me) return;
    const permissions = message.channel.permissionsFor(message.guild.members.me)?.bitfield ?? 0n;
    void receive(
      save,
      kind,
      message,
      permissions,
      client.options.intents.has(GatewayIntentBits.MessageContent),
    ).catch(() => console.error("新着の保存に失敗しました"));
  }
  client.on(Events.MessageCreate, (message) => dispatch("create", message));
  client.on(Events.MessageUpdate, (_, message) => dispatch("edit", message));
  client.on(Events.MessageDelete, (message) => dispatch("delete", message));
}
