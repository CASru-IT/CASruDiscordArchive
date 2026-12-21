import { expect } from "@playwright/test";
import { store } from "../../packages/archive/src/application/store.js";
import { Given, Then, When } from "../fixtures.ts";

Given("「議事録」の投稿が再取得禁止になっている", async ({ archive }) => {
  archive.blocked.add("123");
});
When("同じ投稿を新着と手動取得で受け取る", async ({ scope, archive }) => {
  const event = {
    kind: "create" as const,
    id: "123",
    channelId: "11",
    guildId: "1",
    author: "テスト",
    content: "本文",
    createdAt: "2026-02-01T00:00:00Z",
    reference: null,
  };
  for (const source of ["live", "manual"] as const) {
    archive.results.push(
      await store(
        {
          scope: async () => scope.guild,
          blocked: async (_, id) => archive.blocked.has(id),
          append: async () => {
            archive.calls++;
            return "new";
          },
        },
        event,
        source,
      ),
    );
  }
});
Then("どちらも再取得禁止となり保存処理も新規件数の加算も発生しない", async ({ archive }) => {
  expect(archive.results).toEqual(["blocked", "blocked"]);
  expect(archive.calls).toBe(0);
  expect(archive.results.filter((r) => r === "new")).toHaveLength(0);
});

When("「議事録」を除外してから保存済みの投稿の削除通知が来る", async ({ archive, scope }) => {
  const guild = scope.guild;
  if (!guild) throw Error("前提のサーバーがありません");
  const node = guild.nodes.find((n) => n.id === "11");
  if (!node) throw Error("議事録がありません");
  node.rule = "exclude";
  archive.results.push(
    await store(
      {
        scope: async () => guild,
        blocked: async () => false,
        append: async (event) => {
          expect(event).toEqual({ kind: "delete", guildId: "1", channelId: "11", id: "123" });
          return "deleted";
        },
      },
      { kind: "delete", guildId: "1", channelId: "11", id: "123" },
      "live",
    ),
  );
});
Then("新たな本文を取得せず保存済みの投稿に削除を反映する", async ({ archive }) => {
  expect(archive.results).toEqual(["deleted"]);
});
