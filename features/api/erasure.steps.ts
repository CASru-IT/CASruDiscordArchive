import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

When("管理者が保存済みの1件を「{word}」で削除する", async ({ archive }, action: string) => {
  const personal = action === "本人依頼";
  const app = await asAdministrator({
    erase: async (guild: string, channel: string, id: string, block: boolean) => {
      archive.results.push([guild, channel, id, block ? "禁止" : "通常"].join("/"));
      return { blocked: block, pending: 0 };
    },
  });
  try {
    const target = {
      ...adminRequest,
      method: personal ? ("POST" as const) : ("DELETE" as const),
      url: "/api/guilds/1/channels/11/messages/123" + (personal ? "/erasure" : ""),
    };
    const preview = await app.inject(target);
    expect(preview.json()).toEqual({
      guildId: "1",
      channelId: "11",
      messageId: "123",
      prevent: personal,
      execute: false,
    });
    expect(archive.results).toEqual([]);
    const reply = await app.inject({
      ...target,
      headers: { ...adminRequest.headers, "x-casru-execute": "1" },
    });
    expect(reply.statusCode).toBe(200);
    archive.results.push(reply.json().blocked ? "不可" : "可能");
  } finally {
    await app.close();
  }
});
Then("同じ1件への「{word}」だけを保存先に指示する", async ({ archive }, mode: string) => {
  expect(archive.results.slice(0, -1)).toEqual([`1/11/123/${mode}`]);
});
Then("今後の再取得は「{word}」と応答する", async ({ archive }, expected: string) => {
  expect(archive.results.at(-1)).toBe(expected);
});
