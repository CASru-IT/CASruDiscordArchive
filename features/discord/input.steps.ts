import { expect } from "@playwright/test";
import { normalize } from "../../apps/bot/src/gateway/normalize.js";
import { Then, When } from "../fixtures.ts";

const base = { id: "123", channelId: "20", guildId: "1" };
When("本文が省略された編集通知を受け取る", async ({ discord }) => {
  discord.event = normalize("edit", { ...base, editedTimestamp: 1200 });
});
Then("本文を変更するイベントを発行しない", async ({ discord }) => {
  expect(discord.event).toBeNull();
});
When("元投稿のスナップショットを含む転送が届く", async ({ discord }) => {
  const input = {
    ...base,
    reference: { messageId: "42", type: 1 },
    content: "",
    createdTimestamp: 0,
    author: { username: "送信者" },
    messageSnapshots: [{ content: "元の本文", attachments: [{ url: "非公開" }] }],
  };
  discord.event = normalize("create", input);
});
Then("転送関係と参照先IDだけを元投稿の情報として残す", async ({ discord }) => {
  expect(discord.event).toEqual({
    ...base,
    kind: "create",
    createdAt: new Date(0).toISOString(),
    content: "",
    author: "送信者",
    reference: { kind: "forward", id: "42" },
  });
});
