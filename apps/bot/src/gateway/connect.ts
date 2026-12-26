import { once } from "node:events";
import type { Guild } from "@casru/scope";
import { Client, Events, GatewayIntentBits } from "discord.js";
import { clientHistory, historyTransport } from "../history/discord.js";
import type { Discovery } from "./discovery.js";
import { bindGateway } from "./dispatch.js";

export async function connectDiscord(
  allowed: Set<string>,
  token: string,
  previous: Guild[],
  save: Parameters<typeof bindGateway>[1],
  mark: Parameters<typeof bindGateway>[2],
  discover: Discovery["discover"],
  missed: () => void,
) {
  const started = Date.now();
  const client = new Client({
    rest: { makeRequest: historyTransport },
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.MessageContent,
    ],
  });
  const state = bindGateway(client, save, mark, {
    allowed,
    discover,
    missed,
    known: (id) =>
      previous
        .find((g) => g.id === id)
        ?.nodes.filter((n) => n.kind === "thread" && !n.removed)
        .map((n) => n.id) ?? [],
  });
  client.on(Events.Error, () => {
    missed();
    console.error("Discordに接続できません");
  });
  client.on(Events.ShardError, () => missed());
  try {
    const ready = once(client, Events.ClientReady, { signal: AbortSignal.timeout(90000) });
    await Promise.all([ready, client.login(token)]);
    await state.synced();
    for (const guild of previous)
      if (!allowed.has(guild.id)) await mark({ guildId: guild.id, state: "unavailable" });
    const retry = setInterval(() => {
      if (!client.isReady()) return;
      for (const id of allowed) {
        const guild = client.guilds.cache.get(id);
        if (guild?.available && state.retry?.(id)) state.refresh?.(guild, true);
      }
    }, 60000);
    retry.unref();
    return {
      source: clientHistory(client, allowed, state.ready, state.remember),
      connected: state.connected,
      // discord.js updates lastPingTimestamp on ACK, with the time the heartbeat was sent.
      confirmedAt: () => {
        let oldest = Date.now();
        for (const shard of client.ws.shards.values()) {
          oldest = Math.min(
            oldest,
            shard.lastPingTimestamp > 0 ? shard.lastPingTimestamp : started,
          );
        }
        return new Date(client.ws.shards.size ? oldest : started);
      },
      close: async () => {
        clearInterval(retry);
        await client.destroy();
      },
    };
  } catch {
    await client.destroy().catch(() => {});
    throw Error("Discordに接続できません");
  }
}
