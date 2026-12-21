import { EventEmitter } from "node:events";
import { expect } from "@playwright/test";
import { bindGateway } from "../../apps/bot/src/gateway/dispatch.js";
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

When("投稿の翌日に編集済みのメッセージを初めて取得する", async ({ discord }) => {
  discord.event = normalize("create", {
    ...base,
    author: { username: "葵" },
    content: "訂正版",
    createdTimestamp: 0,
    editedTimestamp: 86400000,
  });
});
Then("投稿日時と取得できた版の編集日時を区別して残す", async ({ discord }) => {
  expect(discord.event).toMatchObject({
    content: "訂正版",
    createdAt: "1970-01-01T00:00:00.000Z",
    editedAt: "1970-01-02T00:00:00.000Z",
  });
});
When("サーバーで1件の削除と2件の一括削除が届き、続いてDMの削除が届く", async ({ discord }) => {
  const results: unknown[] = [];
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    channels: { cache: new Map() },
  });
  bindGateway(
    client as unknown as Parameters<typeof bindGateway>[0],
    async (event) => {
      results.push(event);
      return true;
    },
    async () => {},
  );
  const where = { guild_id: "1", channel_id: "20" };
  client.ws.emit("MESSAGE_DELETE", { ...where, id: "121" });
  client.ws.emit("MESSAGE_DELETE_BULK", { ...where, ids: ["122", "123"] });
  client.ws.emit("MESSAGE_DELETE", { channel_id: "21", id: "124" });
  discord.event = results;
});
Then("サーバー内の3件だけが本文のない削除通知として保存先へ渡る", async ({ discord }) => {
  await expect
    .poll(() => discord.event, { timeout: 600 })
    .toEqual(["121", "122", "123"].map((id) => ({ ...base, id, kind: "delete" })));
});
