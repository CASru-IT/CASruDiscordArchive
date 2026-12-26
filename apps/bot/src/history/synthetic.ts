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

const reactors = {
  "👍": [
    { id: "501", name: "三浦 透" },
    { id: "502", name: "佐々木 凛" },
  ],
  casru: [{ id: "501", name: "三浦 透" }],
} as const;
// Only the newest post of 「議事録」 carries reactions.
const reacted = (guildId: string) => ({
  mark: "0",
  items: [
    { emoji: { id: null, name: "👍", animated: false }, count: 2, burst: 0 },
    { emoji: { id: guildId + "900", name: "casru", animated: false }, count: 1, burst: 0 },
  ],
});
// A 1x1 PNG standing in for a custom emoji.
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkWP2/HgAFCgJ/lV8xWwAAAABJRU5ErkJggg==";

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
        reactions:
          channelId.endsWith("11") && n === 0 ? reacted(guildId) : { mark: "0", items: [] },
      });
    }
    return page;
  },
  async reactors(_place, _messageId, { name }, burst, after) {
    if (burst || after) return [];
    return [...(reactors[name as keyof typeof reactors] ?? [])];
  },
  async image() {
    return Buffer.from(pixel, "base64");
  },
};
