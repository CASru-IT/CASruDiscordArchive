import { expect } from "@playwright/test";
import * as index from "../../packages/search/src/index.js";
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
function post(search: { id: string; versions: { body: string; file: string }[] }) {
  return {
    id: search.id,
    guildId: "1",
    channelId: "2",
    author: "3",
    createdAt: new Date(0),
    deletedAt: null,
    current: search.versions.length,
    versions: search.versions.map(({ body, file }, i) => ({
      revision: i + 1,
      at: new Date(i),
      content: body,
      files: [{ id: String(i), name: file, size: 123 }],
    })),
  };
}
When("投稿の全版を検索記録にまとめる", ({ search }) => {
  search.document = index.project(post(search));
});
When("消去の反映後に編集後、初版、編集後の順に古い書込みが届く", async ({ search }) => {
  let latest = 0n;
  const { id } = search;
  const writes: bigint[] = [];
  for (const sequence of [3n, 2n, 1n, 2n]) {
    const snapshot =
      sequence === 3n
        ? { id, erased: true as const }
        : post({ id, versions: search.versions.slice(0, Number(sequence)) });
    const result = await index.sync(
      { id, sequence, lease: "test" },
      {
        read: async () => snapshot,
        complete: async () => {},
        retry: async () => {
          throw new Error("反映失敗");
        },
      },
      async (document, version) => {
        writes.push(version);
        if (version > latest) {
          latest = version;
          search.document = document;
        }
      },
    );
    expect(result).toBe("done");
  }
  expect(writes).toEqual([3n, 2n, 1n, 2n]);
});
Then("「{word}」の検索記録には識別子と消去状態だけが残る", ({ search }, id: string) => {
  expect(search.document).toEqual({ id, erased: true });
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
