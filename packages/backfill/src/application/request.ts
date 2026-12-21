import { decide, type Guild } from "@casru/scope";

export type Selection = { guildId: string; nodeId: string | null };
export type JobRequest = { requestId: string; selection: Selection[]; limit: number | null };
export type Receipt = { id: string } | "conflict" | "invalid";

// Keep the original roots, so discovery can add archived threads under selected parents.
export function canonical(selection: Selection[]) {
  const roots = new Map(selection.map((s) => [`${s.guildId}/${s.nodeId ?? ""}`, s] as const));
  return [...roots.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, s]) => s);
}

export function coverage(guild: Guild, roots: Selection[]) {
  const selected = new Set(roots.map((root) => root.nodeId));
  const nodes = new Map(guild.nodes.map((n) => [n.id, n]));
  for (const id of selected) if (id !== null && !nodes.has(id)) return;
  const inherited = new Set<string>();
  for (const node of guild.nodes) {
    const parent = node.parentId;
    const category = node.kind === "thread" && parent !== null ? nodes.get(parent)?.parentId : null;
    if (
      selected.has(null) ||
      (parent !== null && selected.has(parent)) ||
      (category != null && selected.has(category))
    )
      inherited.add(node.id);
  }
  return { selected, inherited };
}
export function expand(guild: Guild, roots: Selection[]) {
  const covered = coverage(guild, roots);
  if (!covered) return;
  return guild.nodes
    .filter(
      (n) => n.kind !== "category" && (covered.selected.has(n.id) || covered.inherited.has(n.id)),
    )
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
