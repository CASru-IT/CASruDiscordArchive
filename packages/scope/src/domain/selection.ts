export type CapturePlace = { guildId: string; channelId: string };
export type CaptureGap = { from: string; to: string; places: CapturePlace[] };
export type Rule = "inherit" | "exclude" | "include";
export type Node = {
  id: string;
  parentId: string | null;
  name: string;
  kind: "category" | "channel" | "thread";
  accessible: boolean;
  removed?: boolean;
  // Order in the source listing. Only discovery supplies it.
  position?: number;
  rule: Rule;
  since?: string | null;
};
export type SourceChange = { guildId: string } & (
  | { state: "left" | "unavailable" }
  | { state: "removed"; channelId: string }
);
export type Guild = {
  icon?: string | null;
  source?: "available" | "left" | "unavailable";
  id: string;
  name: string;
  enabledSince: string | null;
  nodes: Node[];
};
export type Decision = "included" | "excluded" | "denied" | "disabled" | "unknown";

// Only the three valid paths exist: category, channel (optional category), thread → channel.
export function decide(guild: Guild, id: string): Decision {
  if (!guild.enabledSince) return "disabled";
  const find = (id: string | null) => guild.nodes.find((n) => n.id === id);
  const node = find(id);
  if (!node) return "unknown";
  if ((guild.source && guild.source !== "available") || node.removed || !node.accessible)
    return "denied";
  const owner = node.kind === "thread" ? find(node.parentId) : node;
  if (!owner || (node.kind === "thread" && owner.kind !== "channel")) return "unknown";
  const parent = find(owner.parentId);
  if (
    owner.parentId !== null &&
    (owner.kind !== "channel" || parent?.kind !== "category" || parent.parentId !== null)
  )
    return "unknown";
  if (owner.removed || parent?.removed || !owner.accessible || parent?.accessible === false)
    return "denied";
  const rule = owner.rule === "inherit" ? parent?.rule : owner.rule;
  return rule === "exclude" ? "excluded" : "included";
}
export function reopenedIds(before: Guild, after: Guild) {
  return before.nodes
    .filter((n) => decide(before, n.id) !== "included" && decide(after, n.id) === "included")
    .map((n) => n.id);
}
