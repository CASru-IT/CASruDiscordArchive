type Tree<T> = { id: string; nodes: T[] };
type Item = { id: string; kind: string };

export function firstChannel<T extends Item>(guild: Tree<T>) {
  return guild.nodes.find((n) => n.kind === "channel") ?? guild.nodes[0];
}
export function selectLocation<T extends Tree<Item>>(guilds: T[], path: string) {
  const [guildId, nodeId] = path.split("/");
  const guild =
    guilds.find((g) => g.id === guildId) ?? guilds.find((g) => g.nodes.length > 0) ?? guilds[0];
  const node =
    guild && (guild.id === guildId ? guild.nodes.find((n) => n.id === nodeId) : undefined);
  return {
    guild,
    node: (node ?? (guild && firstChannel(guild))) as T["nodes"][number] | undefined,
  };
}
