import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

const replies = new WeakMap<object, { status: number; body: unknown; args: unknown[] }>();
async function get(key: object, exists: boolean) {
  const args: unknown[] = [];
  const app = await asAdministrator({
    timeline: async (...input: unknown[]) => {
      args.push(...input);
      return exists
        ? [
            {
              id: "100",
              author: "合成",
              referenceKind: null,
              referenceTarget: null,
              content: "古い投稿",
              createdAt: new Date("2026-01-01T00:00:00Z"),
              deletedAt: null,
              edited: false,
            },
          ]
        : null;
    },
  });
  try {
    const res = await app.inject({
      ...adminRequest,
      method: "GET",
      url: "/api/guilds/1/channels/11/messages?around=100",
    });
    replies.set(key, { status: res.statusCode, body: res.json(), args });
  } finally {
    await app.close();
  }
}
When("管理者が古い投稿の前後を取得する", async ({ archive }) => get(archive, true));
Then("指定した投稿を含む会話が返る", ({ archive }) => {
  const value = replies.get(archive);
  expect(value?.status).toBe(200);
  expect(value?.args).toEqual(["1", "11", "100"]);
  expect(value?.body).toEqual([expect.objectContaining({ id: "100" })]);
});
When("管理者が見つからない投稿の前後を取得する", async ({ archive }) => get(archive, false));
Then("投稿が見つからないと返る", ({ archive }) => {
  expect(replies.get(archive)?.status).toBe(404);
});

When("前後の会話の取得中に指定した投稿が消去される", async ({ archive }) => get(archive, false));
