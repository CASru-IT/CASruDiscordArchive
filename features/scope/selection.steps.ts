import { expect } from "@playwright/test";
import { decide } from "../../packages/scope/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

Given("保存を有効にしたサーバーに「運営」カテゴリがある", async ({ scope }) => {
  const category = {
    id: "10",
    name: "運営",
    kind: "category" as const,
    parentId: null,
    accessible: true,
    rule: "inherit" as const,
  };
  const channel = {
    ...category,
    id: "11",
    name: "議事録",
    kind: "channel" as const,
    parentId: "10",
  };
  scope.guild = {
    id: "1",
    name: "合成データ",
    enabledSince: "2026-01-01T00:00:00.000Z",
    nodes: [
      category,
      channel,
      { ...channel, id: "12", name: "運営相談" },
      { ...channel, id: "13", kind: "thread", parentId: "11", name: "確認事項" },
    ],
  };
});
Given("「運営」を除外して「議事録」を例外にした", async ({ scope }) => {
  for (const n of scope.guild?.nodes ?? []) {
    if (n.id === "10") n.rule = "exclude";
    if (n.id === "11") n.rule = "include";
  }
});
When("「議事録」と「運営相談」の新着を判定する", async ({ scope }) => {
  const { guild } = scope;
  if (!guild) throw Error("未設定");
  scope.selected = guild.nodes
    .filter((n) => n.kind !== "category" && decide(guild, n.id) === "included")
    .map((n) => n.name);
});
Then("「議事録」とそのスレッドだけが保存対象になる", async ({ scope }) => {
  expect(scope.selected).toEqual(["議事録", "確認事項"]);
});
