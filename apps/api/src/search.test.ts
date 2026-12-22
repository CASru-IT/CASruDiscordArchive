import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("検索の契約に、変更用ヘッダーと失敗ごとの応答を載せる", async () => {
  const app = await buildApp();
  try {
    await app.ready();
    const post = app.swagger().paths?.["/api/search"]?.post;
    expect(Object.keys(post?.responses ?? {}).sort()).toEqual(
      ["200", "400", "401", "403", "410", "422", "503", "504"].sort(),
    );
    expect(post?.parameters).toEqual([
      expect.objectContaining({ in: "header", name: "x-casru", required: true }),
    ]);
  } finally {
    await app.close();
  }
});

it("形の崩れた依頼は検索せずに400で断る", async () => {
  let calls = 0;
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    searchPosts: async () => {
      calls++;
    },
  } as unknown as Parameters<typeof buildApp>[0]);
  const condition = { type: "text", value: "学祭" };
  const scope = { selection: [{ guildId: "1", nodeId: null }] };
  try {
    for (const payload of [
      { condition },
      { scope },
      { scope: { selection: [{ guildId: 1, nodeId: null }] }, condition },
      { scope: { ...scope, includeThreads: "false" }, condition },
      { scope, condition, includeHistory: "false" },
      { scope, condition, cursor: 1 },
    ]) {
      const reply = await app.inject({
        method: "POST",
        url: "/api/search",
        headers: { host: "127.0.0.1:8123", "x-casru": "1" },
        cookies: { casru_session_8123: "synthetic" },
        payload,
      });
      expect([reply.statusCode, reply.json()], JSON.stringify(payload)).toEqual([
        400,
        { ok: false },
      ]);
    }
    expect(calls).toBe(0);
  } finally {
    await app.close();
  }
});

it("1MiB未満の検索依頼とnullの続き位置を受け付ける", async () => {
  const calls: unknown[] = [];
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    searchPosts: async (...args: unknown[]) => {
      calls.push(args);
      return { ok: true, hits: [], nextCursor: null, indexPending: false };
    },
  } as unknown as Parameters<typeof buildApp>[0]);
  try {
    const payload = {
      scope: {
        selection: Array.from({ length: 8000 }, (_, i) => ({
          guildId: String(BigInt(i) + 100000000000000000n),
          nodeId: null,
        })),
      },
      condition: { type: "text", value: "学祭" },
      cursor: null,
    };
    const reply = await app.inject({
      method: "POST",
      url: "/api/search",
      headers: { host: "127.0.0.1:8123", "x-casru": "1" },
      cookies: { casru_session_8123: "synthetic" },
      payload,
    });
    expect(reply.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
    const json = JSON.stringify(payload);
    expect(Buffer.byteLength(json)).toBeGreaterThan(131072);
    for (const [size, status] of [
      [1048575, 200],
      [1048576, 200],
      [1048577, 413],
    ] as const) {
      const padded = json + " ".repeat(size - Buffer.byteLength(json));
      const boundary = await app.inject({
        method: "POST",
        url: "/api/search",
        headers: { host: "127.0.0.1:8123", "x-casru": "1", "content-type": "application/json" },
        cookies: { casru_session_8123: "synthetic" },
        payload: padded,
      });
      expect(boundary.statusCode, String(size)).toBe(status);
    }
    expect(calls).toHaveLength(3);
  } finally {
    await app.close();
  }
});
