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
