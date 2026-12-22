import { expect } from "@playwright/test";
import { project } from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

Given(
  "投稿「{word}」の初版は「{word}」と「{word}」である",
  ({ search }, id: string, body: string, file: string) => {
    search.id = id;
    search.versions.push({ body, file });
  },
);
Given("次の版は「{word}」と「{word}」である", ({ search }, body: string, file: string) => {
  search.versions.push({ body, file });
});
When("投稿の全版を検索記録にまとめる", ({ search }) => {
  search.document = project({
    id: search.id,
    guildId: "1",
    channelId: "2",
    author: "3",
    createdAt: new Date(0),
    deletedAt: null,
    current: 2,
    versions: search.versions.map(({ body, file }, i) => ({
      revision: i + 1,
      at: new Date(i),
      content: body,
      files: [{ id: String(i), name: file, size: 123 }],
    })),
  });
});
function version(content: string, name: string) {
  return expect.objectContaining({ content, files: [expect.objectContaining({ name })] });
}
Then(
  "「{word}」の検索記録で「{word}」と「{word}」は同じ版にある",
  ({ search }, id: string, body: string, file: string) => {
    expect(search.document).toMatchObject({
      id,
      versions: expect.arrayContaining([version(body, file)]),
    });
  },
);
Then(
  "「{word}」と「{word}」を同じ版に持つ検索記録はない",
  ({ search }, body: string, file: string) => {
    expect(search.document).not.toMatchObject({
      versions: expect.arrayContaining([version(body, file)]),
    });
  },
);
