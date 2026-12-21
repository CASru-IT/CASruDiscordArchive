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

it("ジョブの一覧と再開は管理者だけに許し、新たに再開できない理由を区別する", async () => {
  const app = await buildApp();
  try {
    const url = "/api/backup-jobs";
    const resume = url + "/00000000-0000-4000-8000-000000000001/resume";
    const method = "POST";
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ method, url: resume })).statusCode).toBe(403);
    expect(
      (await app.inject({ method, url: resume, headers: { "x-casru": "1" } })).statusCode,
    ).toBe(401);
    const paths = app.swagger().paths;
    expect(paths?.[url]?.get?.responses).toMatchObject({
      200: expect.anything(),
      401: expect.anything(),
    });
    expect(paths?.[url + "/{id}/resume"]?.post?.responses).toMatchObject({
      202: expect.anything(),
      400: expect.anything(),
      401: expect.anything(),
      403: expect.anything(),
      404: expect.anything(),
      409: expect.anything(),
    });
  } finally {
    await app.close();
  }
});
