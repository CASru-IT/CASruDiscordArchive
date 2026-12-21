import { expect, it } from "vitest";
import { buildApp } from "./app.js";

it("ネットワークを開かず API の起動を確認できる", async () => {
  const app = buildApp();
  try {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  } finally {
    await app.close();
  }
});
