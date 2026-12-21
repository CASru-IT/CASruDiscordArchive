import { decide, type Guild } from "@casru/scope";

export type Selection = { guildId: string; nodeId: string | null };
export type JobRequest = { requestId: string; selection: Selection[]; limit: number | null };
export type Receipt = { id: string } | "conflict" | "invalid";

// Keep the original roots, so discovery can add archived threads under selected parents.
export function canonical(selection: Selection[]) {
  const roots = new Map(selection.map((s) => [`${s.guildId}/${s.nodeId ?? ""}`, s] as const));
  return [...roots.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, s]) => s);
}

export function expand(guild: Guild, roots: Selection[]) {
  const selected = new Set(roots.map((root) => root.nodeId));
  const nodes = new Map(guild.nodes.map((n) => [n.id, n]));
  for (const id of selected) if (id !== null && !nodes.has(id)) return;
  return guild.nodes
    .filter((node) => {
      if (node.kind === "category") return false;
      if (selected.has(null) || selected.has(node.id)) return true;
      if (node.parentId === null) return false;
      if (selected.has(node.parentId)) return true;
      if (node.kind !== "thread") return false;
      const category = nodes.get(node.parentId)?.parentId;
      return category != null && selected.has(category);
    })
    .map((node) => {
      const decision = decide(guild, node.id);
      return {
        guildId: guild.id,
        channelId: node.id,
        state: decision === "included" ? ("queued" as const) : ("skipped" as const),
        reason: decision === "included" ? null : decision,
      };
    });
}
