import { expect, it, vi } from "vitest";
import type { Observation } from "../domain/observation.js";
import { type StorePort, store } from "./store.js";

const event: Observation = {
  kind: "create",
  guildId: "1",
  channelId: "2",
  id: "3",
  author: "葵",
  content: "例",
  createdAt: "2026-02-01T00:00:00Z",
  reference: null,
};
const guild = {
  id: "1",
  name: "例",
  enabledSince: "2026-01-01T00:00:00Z",
  nodes: [
    {
      id: "2",
      name: "広場",
      kind: "channel" as const,
      accessible: true,
      parentId: null,
      rule: "inherit" as const,
    },
  ],
};
function port(): StorePort {
  return {
    scope: async () => guild,
    blocked: async () => false,
    append: vi.fn(async () => "new" as const),
  };
}
it("本人削除済みの投稿は再取得できない", async () => {
  const tx = port();
  expect(await store({ ...tx, blocked: async () => true }, event, "manual")).toBe("blocked");
  expect(tx.append).not.toHaveBeenCalled();
});
it("有効化前の新着を遅れて受け取っても取り込まない", async () => {
  const tx = port();
  const old = { ...event, createdAt: "2025-12-31T23:59:59Z" };
  expect(await store(tx, old, "live")).toBe("skipped");
  expect(await store(tx, old, "manual")).toBe("new");
  expect(tx.append).toHaveBeenCalledTimes(1);
});
it("手動でも保存対象を確認する", async () => {
  const tx = port();
  expect(
    await store({ ...tx, scope: async () => ({ ...guild, enabledSince: null }) }, event, "manual"),
  ).toBe("skipped");
  expect(tx.append).not.toHaveBeenCalled();
});
it("チャンネルと同じIDでもカテゴリには保存しない", async () => {
  const tx = port();
  const category = {
    ...guild,
    nodes: guild.nodes.map((node) => ({ ...node, kind: "category" as const })),
  };
  expect(await store({ ...tx, scope: async () => category }, event, "live")).toBe("skipped");
  expect(tx.append).not.toHaveBeenCalled();
});
it("除外後もIDだけの削除通知は照合し、禁止したIDは触らない", async () => {
  const denied = { ...guild, nodes: guild.nodes.map((n) => ({ ...n, accessible: false })) };
  const tx = {
    ...port(),
    scope: async () => denied,
    append: vi.fn(async () => "deleted" as const),
  };
  const deletion = { kind: "delete" as const, guildId: "1", channelId: "2", id: "3" };
  expect(await store(tx, deletion, "live")).toBe("deleted");
  expect(await store({ ...tx, blocked: async () => true }, deletion, "live")).toBe("blocked");
  expect(tx.append).toHaveBeenCalledOnce();
});
