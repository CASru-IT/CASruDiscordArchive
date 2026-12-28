import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("手動構築の受付と再開を保護し、依頼の衝突を区別する", async () => {
  const url = "/api/vector-jobs";
  const requestId = crypto.randomUUID();
  const payload = { requestId, selection: [{ guildId: "1", nodeId: null }], limit: 10 };
  let calls = 0;
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    vectorJobs: {
      request: async () => {
        calls++;
        return "conflict";
      },
      resume: async () => ({ id: requestId }),
    },
  } as unknown as Parameters<typeof buildApp>[0]);
  try {
    expect((await app.inject({ url })).statusCode).toBe(401);
    const auth = {
      cookies: { casru_session_8123: "synthetic" },
      headers: { host: "127.0.0.1:8123" },
    };
    expect((await app.inject({ ...auth, method: "POST", url, payload })).statusCode).toBe(403);
    const post = { ...auth, method: "POST" as const, headers: { ...auth.headers, "x-casru": "1" } };
    expect((await app.inject({ ...post, url, payload: { ...payload, limit: 0 } })).statusCode).toBe(
      400,
    );
    expect((await app.inject({ ...post, url, payload })).statusCode).toBe(409);
    expect(calls).toBe(1);
    expect((await app.inject({ ...post, url: url + "/" + requestId + "/resume" })).statusCode).toBe(
      202,
    );
    expect(app.swagger().paths?.[url]?.post?.responses).toMatchObject({
      202: expect.anything(),
      409: expect.anything(),
      503: expect.anything(),
    });
  } finally {
    await app.close();
  }
});
