import { expect } from "@playwright/test";
import { buildApp } from "../../apps/api/src/app.js";
import { Then, When } from "../fixtures.ts";

When("管理者が保存済みの1件を「{word}」で削除する", async ({ archive }, action: string) => {
  const personal = action === "本人依頼";
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    erase: async (guild: string, channel: string, id: string, block: boolean) => {
      archive.results.push([guild, channel, id, block ? "禁止" : "通常"].join("/"));
      return { blocked: block, pending: 0 };
    },
  } as unknown as Parameters<typeof buildApp>[0]);
  try {
    const reply = await app.inject({
      headers: { host: "127.0.0.1:8123", "x-casru": "1" },
      cookies: { casru_session_8123: "synthetic" },
      method: personal ? "POST" : "DELETE",
      url: "/api/guilds/1/channels/11/messages/123" + (personal ? "/erasure" : ""),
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
Then("削除後の再取得は「{word}」と表示できる", async ({ archive }, expected: string) => {
  expect(archive.results.at(-1)).toBe(expected);
});
