import type { HistorySource, Place, Thread } from "@casru/backfill";
import { servers } from "../gateway/servers.js";

export function archived({ guildId, channelId }: Place): Thread[] {
  return channelId === guildId + "21"
    ? [
        { id: guildId + "25", name: "過去の企画" },
        { id: guildId + "26", name: "準備メモ" },
      ]
    : [];
}

// Keep the same synthetic IDs across requests and restarts. Generate only one page.
export const synthetic: HistorySource = {
  readable(place) {
    const { guildId, channelId } = place;
    const server = servers.find((s) => s.id === guildId);
    if (!server) return false;
    return (
      server.nodes.some((n) => n.id === channelId && n.accessible && n.kind !== "category") ||
      archived({ guildId, channelId: guildId + "21" }).some((n) => n.id === channelId)
    );
  },
  async threads(place) {
    const active =
      servers
        .find((s) => s.id === place.guildId)
        ?.nodes.filter((n) => n.kind === "thread" && n.parentId === place.channelId) ?? [];
    return [...active, ...archived(place)];
  },
  async page({ channelId, guildId }, before) {
    const size =
      channelId === "101" ? 3000 : channelId === "221" ? 12000 : channelId.endsWith("12") ? 1 : 12;
    const last = Date.UTC(2024, 9, 1);
    const end = BigInt(before);
    const page = [];
    for (let n = 0; n < size && page.length < 100; n++) {
      const time = last - 60000 * n;
      const id = (BigInt(time - 1420070400000) << 22n) + BigInt(channelId);
      if (id >= end) continue;
      page.push({
        kind: "create" as const,
        channelId,
        guildId,
        id: String(id),
        createdAt: new Date(time).toISOString(),
        author: "小林 葵",
        content: `展示会の準備メモ（${size - n}）`,
        reference: null,
      });
    }
    return page;
  },
};
