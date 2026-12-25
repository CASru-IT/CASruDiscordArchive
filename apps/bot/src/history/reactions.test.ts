import { PermissionFlagsBits as flags } from "discord.js";
import { expect, it } from "vitest";
import { discordHistory, type Lookup } from "./discord.js";

const key = { guildId: "1", channelId: "111" };
const make = (get: Lookup["get"]) =>
  discordHistory({
    get,
    permissions: () => flags.ViewChannel | flags.ReadMessageHistory,
    intent: true,
    wait: async () => {},
  });

it("履歴の応答にあるリアクションの件数を、独自の絵文字とスーパーの内訳ごと引き継ぐ", async () => {
  const source = make(async () => [
    {
      id: "499",
      channel_id: "111",
      content: "内容",
      author: { username: "合成" },
      timestamp: "2015-01-01T00:00:00.000Z",
      attachments: [],
      reactions: [
        { emoji: { id: null, name: "👍" }, count: 3, count_details: { normal: 2, burst: 1 } },
        {
          emoji: { id: "7", name: "party", animated: true },
          count: 1,
          count_details: { normal: 1, burst: 0 },
        },
      ],
    },
  ]);
  const [post] = await source.page(key, "500");
  expect((post as { reactions?: unknown }).reactions).toMatchObject({
    items: [
      { emoji: { id: null, name: "👍", animated: false }, count: 3, burst: 1 },
      { emoji: { id: "7", name: "party", animated: true }, count: 1, burst: 0 },
    ],
  });
});

it("付けた人を絵文字と通常・スーパーの別に100人ずつ取得する", async () => {
  const calls: string[] = [];
  const source = make(async (path, params) => {
    calls.push(`${path}?${params}`);
    return [{ id: "501", username: "葵" }];
  });
  const users = await source.reactors?.(key, "499", { id: "7", name: "party" }, true, "400");
  expect(users).toEqual([{ id: "501", name: "葵" }]);
  expect(calls).toEqual([
    "/channels/111/messages/499/reactions/party%3A7?type=1&limit=100&after=400",
  ]);
});
