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
      expect.objectContaining({ in: "header", name: "x-casru-content", required: false }),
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

it("検索ページの端をまたぐ連続投稿だけを結び、間にある非該当投稿のIDを返さない", async () => {
  let problem = "";
  let erased = 0n;
  const hits = ["3", "2", "1"].map((id) => ({
    id,
    guildId: "1",
    channelId: "11",
    author: "合成",
    content: "海",
    createdAt: new Date(),
    edited: false,
    deletedAt: null,
  }));
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    searchPosts: async () => ({ ok: true, hits, nextCursor: null, indexPending: false }),
    erasureCount: async () => erased,
    searchContext: async () => {
      if (problem === "消去") erased++;
      if (problem === "欠落") return new Map();
      if (problem === "障害") throw Error("合成障害");
      return new Map([
        ["4", { previous: "3", files: [] }],
        ["3", { previous: "非該当", files: [] }],
        ["2", { previous: "1", files: [{ id: "7", name: "海.png", size: 100 }] }],
        ["1", { previous: null, files: [] }],
      ]);
    },
  } as unknown as Parameters<typeof buildApp>[0]);
  try {
    const request = (details = true) =>
      app.inject({
        method: "POST",
        url: "/api/search",
        headers: {
          host: "127.0.0.1:8123",
          "x-casru": "1",
          ...(details ? { "x-casru-content": "1" } : {}),
        },
        cookies: { casru_session_8123: "synthetic" },
        payload: {
          scope: { selection: [{ guildId: "1", nodeId: "11" }] },
          condition: { type: "text", value: "海" },
          cursor: "page2",
          anchorId: "4",
        },
      });
    expect((await request(false)).json().hits).toEqual(
      hits.map(({ id, guildId, channelId }) => ({ id, guildId, channelId })),
    );
    const reply = await request();
    expect(reply.statusCode).toBe(200);
    expect(reply.json().hits.map((hit: { neighbors: string[] }) => hit.neighbors)).toEqual([
      ["4"],
      ["1"],
      ["2"],
    ]);
    expect(reply.body).not.toContain("非該当");
    expect(reply.json().hits[1].files[0].name).toBe("海.png");
    for (problem of ["消去", "欠落", "障害"]) {
      const failed = await request();
      expect(failed.statusCode, problem).toBe(503);
      expect(failed.json()).not.toHaveProperty("hits");
    }
  } finally {
    await app.close();
  }
});
