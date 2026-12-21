import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("停止区間と対象は管理者だけに公開する", async () => {
  const app = await buildApp();
  try {
    const url = "/api/capture-gaps";
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(app.swagger().paths?.[url]?.get?.responses).toMatchObject({
      200: expect.anything(),
      401: expect.anything(),
    });
  } finally {
    await app.close();
  }
});
