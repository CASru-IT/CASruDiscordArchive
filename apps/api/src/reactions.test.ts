import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("リアクションの履歴と独自の絵文字の画像は管理者だけに返す", async () => {
  const app = await buildApp();
  try {
    for (const url of ["/api/guilds/1/channels/111/messages/9601/reactions", "/api/emojis/1901"])
      expect((await app.inject({ url })).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});
