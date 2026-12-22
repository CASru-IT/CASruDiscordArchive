import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

const states = new WeakMap<object, { status: number; body: unknown; calls: unknown[][] }>();
async function ask(key: object, unknown: boolean) {
  const calls: unknown[][] = [];
  const guilds = [
    {
      id: "1",
      name: "サーバーA",
      enabledSince: "2026-01-01T00:00:00Z",
      nodes: [
        {
          id: "11",
          name: "雑談",
          kind: "channel",
          parentId: null,
          rule: "inherit",
          accessible: true,
        },
        {
          id: "12",
          name: "スレッド",
          kind: "thread",
          parentId: "11",
          rule: "inherit",
          accessible: true,
        },
      ],
    },
    {
      id: "2",
      name: "サーバーB",
      enabledSince: "2026-01-01T00:00:00Z",
      nodes: [
        {
          id: "21",
          name: "雑談",
          kind: "channel",
          parentId: null,
          rule: "exclude",
          accessible: false,
        },
      ],
    },
  ];
  const app = await asAdministrator({
    listGuilds: async () => guilds,
    searchAuthors: async (...args: unknown[]) => {
      calls.push(args);
      return [{ name: "佐藤", guildIds: ["1", "2"] }];
    },
  });
  try {
    const reply = await app.inject({
      ...adminRequest,
      method: "POST",
      url: "/api/search/authors",
      payload: {
        scope: {
          selection: [
            { guildId: "1", nodeId: unknown ? "999" : "11" },
            { guildId: "2", nodeId: "21" },
          ],
          includeThreads: true,
        },
        query: "佐",
      },
    });
    states.set(key, { status: reply.statusCode, body: reply.json(), calls });
  } finally {
    await app.close();
  }
}
When("管理者が保存範囲と投稿者名を指定して候補を求める", async ({ archive }) =>
  ask(archive, false),
);
Then("選択範囲内の候補と所属サーバーが返る", ({ archive }) => {
  const result = states.get(archive);
  expect(result?.status).toBe(200);
  expect(result?.body).toEqual({ authors: [{ name: "佐藤", guildIds: ["1", "2"] }] });
  expect(result?.calls).toEqual([
    [
      [
        { guildId: "1", channelId: "11" },
        { guildId: "1", channelId: "12" },
        { guildId: "2", channelId: "21" },
      ],
      "佐",
    ],
  ]);
});
When("管理者が未知の範囲で投稿者の候補を求める", async ({ archive }) => ask(archive, true));
Then("範囲の訂正を求めて候補取得を行わない", ({ archive }) => {
  expect(states.get(archive)?.status).toBe(422);
  expect(states.get(archive)?.calls).toEqual([]);
});
