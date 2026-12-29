import type { Selection } from "@casru/scope";
import { scopeNames } from "./query.js";
import type { SearchGuild } from "./types.js";

const locationId = /^#(\d+)\/(\d+|\*)$/;
function locations(guilds: SearchGuild[]) {
  return guilds.flatMap((g) => [
    { guildId: g.id, nodeId: null as string | null, name: g.name, path: g.name },
    ...g.nodes.map((n) => ({
      guildId: g.id,
      nodeId: n.id,
      name: n.name,
      path: g.name + "/" + n.name,
    })),
  ]);
}
export function scopeToken(guilds: SearchGuild[], root: Selection) {
  const all = locations(guilds);
  const row = all.find((r) => r.guildId === root.guildId && r.nodeId === root.nodeId);
  const value =
    row &&
    !locationId.test(row.path) &&
    all.filter((r) => r.path === row.path || r.name === row.path).length === 1
      ? row.path
      : "#" + root.guildId + "/" + (root.nodeId ?? "*");
  return "in:" + JSON.stringify(value);
}
export function textRoots(guilds: SearchGuild[], input: string, currentGuild: string) {
  const names = scopeNames(input);
  if (!names.length) return null;
  const all = locations(guilds);
  const roots: Selection[] = [];
  for (const name of names) {
    const id = locationId.exec(name);
    let matches = all.filter((r) =>
      id ? r.guildId === id[1] && (r.nodeId ?? "*") === id[2] : r.name === name || r.path === name,
    );
    if (matches.length > 1 && !name.includes("/")) {
      const local = matches.filter((r) => r.guildId === currentGuild);
      if (local.length === 1) matches = local;
    }
    const item = matches[0];
    if (!item || matches.length !== 1)
      throw Error(
        matches.length
          ? "同名の場所があります。所属を確認して候補から選んでください。"
          : "in: の後に保存済みの場所を指定してください。",
      );
    const { guildId, nodeId } = item;
    if (!roots.some((r) => r.guildId === guildId && r.nodeId === nodeId))
      roots.push({ guildId, nodeId });
  }
  return roots;
}
