import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("場所ごとの自動更新は管理者と変更ヘッダーが必要", async () => {
  const url = "/api/vector-updates";
  const payload = { selection: [{ guildId: "1", nodeId: null }], enabled: true };
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    vectorJobs: {
      configure: async (input: typeof payload) => input.selection[0]?.guildId === "1",
      updates: async () => [],
    },
  } as unknown as Parameters<typeof buildApp>[0]);
  try {
    expect((await app.inject({ url })).statusCode).toBe(401);
    const auth = {
      cookies: { casru_session_8123: "synthetic" },
      headers: { host: "127.0.0.1:8123" },
    };
    expect((await app.inject({ ...auth, url, method: "PUT", payload })).statusCode).toBe(403);
    const put = {
      ...auth,
      url,
      method: "PUT" as const,
      headers: { ...auth.headers, "x-casru": "1" },
    };
    expect((await app.inject({ ...put, payload })).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          ...put,
          payload: { ...payload, selection: [{ guildId: "9", nodeId: null }] },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await app.inject({ ...put, payload: { ...payload, enabled: "false" } })).statusCode,
    ).toBe(400);
    expect((await app.inject({ ...auth, url })).json()).toEqual([]);
  } finally {
    await app.close();
  }
});
