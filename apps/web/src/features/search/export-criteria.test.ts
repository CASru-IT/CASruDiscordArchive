import { expect, it } from "vitest";
import { buildSearchCriteria } from "./gateway";

it("検索とZIPに使う条件には確定範囲と検索条件を含めページ情報を含めない", () => {
  const result = buildSearchCriteria({
    draft: {
      query: "festival",
      mode: "plain",
      history: true,
      includeThreads: false,
      roots: [{ guildId: "g", nodeId: "c" }],
    },
    places: [{ guildId: "g", channelId: "c" }],
    cursor: "page",
  });
  expect(result).toMatchObject({
    selection: [{ guildId: "g", nodeId: "c" }],
    includeThreads: false,
    includeHistory: true,
  });
  expect(result).not.toHaveProperty("cursor");
  expect(result).toHaveProperty("condition");
});
