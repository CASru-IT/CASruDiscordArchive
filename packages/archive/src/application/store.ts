import { decide, type Guild } from "@casru/scope";
import type { Observation } from "../domain/observation.js";
export type StorePort = {
  scope: (id: string) => Promise<Guild | undefined>;
  blocked: (guildId: string, id: string) => Promise<boolean>;
  append: (event: Observation) => Promise<"new" | "revision" | "deleted" | "existing" | "skipped">;
};

export async function store(port: StorePort, event: Observation, source: "live" | "manual") {
  const guild = await port.scope(event.guildId);
  // A deletion carries no new content. The adapter only marks a matching saved record.
  if (!guild || (event.kind !== "delete" && decide(guild, event.channelId) !== "included"))
    return "skipped";
  const target = guild.nodes.find((n) => n.id === event.channelId);
  if (guild.id !== event.guildId || !target || target.kind === "category") return "skipped";
  if (source === "live" && event.kind === "create") {
    const parentSince =
      target.kind === "thread" ? guild.nodes.find((n) => n.id === target.parentId)?.since : null;
    const start = Math.max(
      Date.parse(guild.enabledSince ?? ""),
      target.since ? Date.parse(target.since) : 0,
      parentSince ? Date.parse(parentSince) : 0,
    );
    if (!(Date.parse(event.createdAt) >= start)) return "skipped";
  }
  if (await port.blocked(event.guildId, event.id)) return "blocked";
  return port.append(event);
}
