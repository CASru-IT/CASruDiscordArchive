import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it.each(["/api/capture-gaps", "/api/capacity"])("%s は管理者だけに公開する", async (url) => {
  const app = await buildApp();
  try {
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(app.swagger().paths?.[url]?.get?.responses).toMatchObject({
      200: expect.anything(),
      401: expect.anything(),
    });
  } finally {
    await app.close();
  }
});
