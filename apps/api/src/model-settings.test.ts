import { hash } from "@node-rs/argon2";
import { expect, it, vi } from "vitest";
import { buildApp } from "./app.js";

it("モデルAPI操作は認証セッションを区別し、確認と管理パスワードを検証する", async () => {
  const headers = { host: "127.0.0.1:8123", "x-casru": "1" };
  const token = "a".repeat(64);
  const apply = vi.fn(async (_actor: string, _token: string, ok: boolean) => ok);
  const test = vi.fn(async (_actor: string) => ({ token, targets: [], changes: "", error: "" }));
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    passwordHash: await hash("synthetic"),
    models: { apply, test },
  } as unknown as Parameters<typeof buildApp>[0]);
  try {
    for (const url of ["/api/models", "/api/models/history"]) {
      expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(401);
    }
    const post = (route: string, payload: object, session = "first") =>
      app.inject({
        method: "POST",
        headers,
        cookies: { casru_session_8123: session },
        url: "/api/models/" + route,
        payload,
      });
    const draft = {
      revision: 0,
      targets: [
        {
          purpose: "conversation",
          url: "https://example.org",
          dimensions: 2,
          model: "s",
          version: "1",
        },
      ],
    };
    expect((await post("test", draft)).statusCode).toBe(200);
    expect((await post("test", draft, "second")).statusCode).toBe(200);
    const actor = test.mock.calls[0]?.[0];
    expect(actor).toMatch(/^[a-f0-9]{20}$/);
    expect(actor).not.toBe(test.mock.calls[1]?.[0]);
    expect(
      (await post("apply", { token, password: "synthetic", confirmed: false })).statusCode,
    ).toBe(400);
    expect(apply).not.toHaveBeenCalled();
    expect((await post("apply", { token, password: "wrong", confirmed: true })).statusCode).toBe(
      422,
    );
    expect(apply).toHaveBeenCalledWith(actor, token, false);
    expect(
      (await post("apply", { token, password: "synthetic", confirmed: true })).statusCode,
    ).toBe(200);
    expect(apply).toHaveBeenCalledWith(actor, token, true);
  } finally {
    await app.close();
  }
});
