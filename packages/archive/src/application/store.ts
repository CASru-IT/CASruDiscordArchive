import { decide, type Guild } from "@casru/scope";
import type { Observation } from "../domain/observation.js";
export type StorePort = {
  scope: (id: string) => Promise<Guild | undefined>;
  blocked: (guildId: string, id: string) => Promise<boolean>;
  append: (event: Observation) => Promise<"new" | "revision" | "deleted" | "existing" | "skipped">;
};

export async function store(port: StorePort, event: Observation, source: "live" | "manual") {
  const guild = await port.scope(event.guildId);
  if (!guild?.enabledSince || decide(guild, event.channelId) !== "included") return "skipped";
  const target = guild.nodes.find((n) => n.id === event.channelId);
  if (guild.id !== event.guildId || !target || target.kind === "category") return "skipped";
  if (source === "live" && event.kind === "create") {
    const since = target.since;
    const start = Math.max(Date.parse(guild.enabledSince), since ? Date.parse(since) : 0);
    if (!(Date.parse(event.createdAt) >= start)) return "skipped";
  }
  if (await port.blocked(event.guildId, event.id)) return "blocked";
  return port.append(event);
}
