import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("ネットワークを開かず API の起動を確認できる", async () => {
  const app = await buildApp();
  try {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  } finally {
    await app.close();
  }
});

it("未ログインならサーバーを列挙できない", async () => {
  const app = await buildApp();
  try {
    const res = await app.inject({ method: "GET", url: "/api/guilds" });
    expect(res.statusCode).toBe(401);
  } finally {
    await app.close();
  }
});
it("変更に必要なヘッダーと認証エラーを契約に含める", async () => {
  const app = await buildApp();
  try {
    await app.ready();
    const spec = app.swagger();
    const post = spec.paths?.["/api/session"]?.post;
    expect(post?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ in: "header", name: "x-casru", required: true }),
      ]),
    );
    expect(spec.paths?.["/api/guilds"]?.get?.responses).toMatchObject({
      401: expect.anything(),
      403: expect.anything(),
    });
  } finally {
    await app.close();
  }
});

it("更新確認と開始はログイン必須で、変更用ヘッダーも必要", async () => {
  const app = await buildApp();
  try {
    await app.ready();
    const path = "/api/updates";
    expect(app.swagger().paths?.[path]).toMatchObject({
      get: expect.anything(),
      post: expect.anything(),
    });
    for (const method of ["GET", "POST"] as const) {
      const r = await app.inject({
        method,
        url: path,
        headers: { host: "127.0.0.1:4100", "x-casru": "1" },
      });
      expect(r.statusCode).toBe(401);
    }
    expect(
      (await app.inject({ method: "POST", url: path, headers: { host: "127.0.0.1:4100" } }))
        .statusCode,
    ).toBe(403);
  } finally {
    await app.close();
  }
});
