import { expect } from "@playwright/test";
import * as search from "../../packages/search/src/index.js";
import { Then } from "../fixtures.ts";

const place = { guildId: "1", channelId: "2" };
const post = (id: number) => ({
  ...place,
  id: String(id),
  createdAt: new Date(id),
  current: 1,
  revision: 1,
  content: "発言" + id,
  images: [],
  reference: null,
});
const reply = (id: number) => ({ kind: "reply" as const, id: String(id) });
Then("同じ場所の13投稿は「1〜10、4〜13」、15投稿に増えると「1〜10、6〜15」になる", async () => {
  const ranges = (n: number) =>
    search
      .vectorUnits(
        place,
        Array.from({ length: n }, (_, i) => post(i + 1)),
      )
      .conversations.map((c) => [c.primary[0], c.primary.at(-1)]);
  expect(ranges(13)).toEqual([
    ["1", "10"],
    ["4", "13"],
  ]);
  expect(ranges(15)).toEqual([
    ["1", "10"],
    ["6", "15"],
  ]);
});
Then(
  "月曜の返事には同じ場所の金曜の質問と回答だけを補い、別の話題や親チャンネルの投稿は補わない",
  async () => {
    const rows = [
      { ...post(1), channelId: "3" },
      { ...post(2), reference: reply(1), content: "予算は？" },
      post(3),
      { ...post(4), reference: reply(2), content: "5万円" },
      { ...post(5), createdAt: new Date(72 * 3600000), reference: reply(4), content: "それで確定" },
    ];
    const result = search.vectorUnits(place, rows).conversations.at(-1);
    expect(result).toEqual({
      primary: ["5"],
      replies: ["2", "4"],
      text: "発言: 予算は？\n発言: 5万円\n発言: それで確定",
    });
  },
);
Then(
  "4枚をまとめた投稿は会話内の1件で、4枚の説明はその位置に入り、画像の生成対象は4件になる",
  async () => {
    const images = ["11", "12", "13", "14"].map((id) => ({
      id,
      caption: "魚" + id,
      status: "saved" as const,
    }));
    const result = search.vectorUnits(place, [
      post(1),
      { ...post(2), content: "", images },
      post(3),
    ]);
    expect(result.images).toEqual(images.map((i) => ({ messageId: "2", attachmentId: i.id })));
    expect(result.conversations).toEqual([
      {
        primary: ["1", "2", "3"],
        replies: [],
        text: "発言: 発言1\n画像: 魚11\n画像: 魚12\n画像: 魚13\n画像: 魚14\n発言: 発言3",
      },
    ]);
  },
);
