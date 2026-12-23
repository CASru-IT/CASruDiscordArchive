import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

When("実接続の管理APIで参加先を確認して模擬投稿を試みる", async ({ backfill }) => {
  const app = await asAdministrator({
    discord: true,
    listGuilds: async () => [{ id: "1", name: "合成", enabledSince: null, nodes: [] }],
    simulate: async () => {
      backfill.requests.push({});
      return true;
    },
  });
  try {
    const res = await app.inject({
      ...adminRequest,
      method: "POST",
      url: "/api/guilds/1/channels/2/simulate",
    });
    backfill.status = res.statusCode;
    const guilds = await app.inject({ ...adminRequest, method: "GET", url: "/api/guilds" });
    expect(guilds.json()).toMatchObject([{ id: "1", discord: true, enabledSince: null }]);
  } finally {
    await app.close();
  }
});
Then("模擬投稿は404で拒否され、模擬Gatewayに届かない", ({ backfill }) => {
  expect(backfill.status).toBe(404);
  expect(backfill.requests).toHaveLength(0);
});
