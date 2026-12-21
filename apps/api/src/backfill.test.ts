import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("手動取得は管理者のセッションと変更用ヘッダーを必要とする", async () => {
  const app = await buildApp();
  try {
    const url = "/api/backup-jobs";
    const method = "POST";
    expect((await app.inject({ method, url })).statusCode).toBe(403);
    expect((await app.inject({ method, url, headers: { "x-casru": "1" } })).statusCode).toBe(401);
    const post = app.swagger().paths?.[url]?.post;
    expect(post?.responses).toMatchObject({
      202: expect.anything(),
      400: expect.anything(),
      401: expect.anything(),
      403: expect.anything(),
      409: expect.anything(),
      422: expect.anything(),
    });
    expect(post?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ in: "header", name: "x-casru", required: true }),
      ]),
    );
  } finally {
    await app.close();
  }
});
