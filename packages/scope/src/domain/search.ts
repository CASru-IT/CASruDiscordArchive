import type { CapturePlace, Guild } from "./selection.js";
export type Selection = { guildId: string; nodeId: string | null };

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

// Unknown roots must be reported before querying. Empty places never mean "all".
export function searchScope(guilds: Guild[], roots: Selection[], { includeThreads = true } = {}) {
  const locations = new Map(
    guilds.map((g) => [
      g.id,
      { guild: g, ids: new Set(g.nodes.map((n) => n.id)), selected: [] as Selection[] },
    ]),
  );
  const unknown: Selection[] = [],
    places: CapturePlace[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const key = JSON.stringify([root.guildId, root.nodeId]);
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = locations.get(root.guildId);
    if (!entry || (root.nodeId !== null && !entry.ids.has(root.nodeId))) unknown.push(root);
    else entry.selected.push(root);
  }
  for (const { guild, selected } of locations.values()) {
    if (!selected.length) continue;
    const group = coverage(guild, selected);
    if (!group) throw Error("検証済みの選択範囲を展開できません");
    for (const node of guild.nodes) {
      if (node.kind === "category") continue;
      const inherited = group.inherited.has(node.id) && (includeThreads || node.kind !== "thread");
      if (group.selected.has(node.id) || inherited)
        places.push({ guildId: guild.id, channelId: node.id });
    }
  }
  return { places, unknown };
}
