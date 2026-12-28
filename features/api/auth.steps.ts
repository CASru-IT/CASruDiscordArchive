import { expect } from "@playwright/test";
import { Then, When } from "../server-fixtures.ts";

When("未ログインでサーバー一覧を要求する", async ({ request, exchange, healthUrl }) => {
  exchange.response = await request.get(new URL("/api/guilds", healthUrl).href);
});
Then("サーバーの情報を返さずにログインを求める", async ({ exchange }) => {
  expect(exchange.response?.status()).toBe(401);
  expect(await exchange.response?.json()).toEqual({ ok: false });
});
