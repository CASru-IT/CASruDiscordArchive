import { coverage, decide, type Guild, type Selection } from "@casru/scope";

export { coverage, type Selection } from "@casru/scope";
export type JobRequest = { requestId: string; selection: Selection[]; limit: number | null };
export type Receipt = { id: string } | "conflict" | "invalid";

// Keep the original roots, so discovery can add archived threads under selected parents.
export function canonical(selection: Selection[]) {
  const roots = new Map(selection.map((s) => [`${s.guildId}/${s.nodeId ?? ""}`, s] as const));
  return [...roots.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, s]) => s);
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
