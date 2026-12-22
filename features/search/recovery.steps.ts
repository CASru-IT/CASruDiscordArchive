import { expect } from "@playwright/test";
import * as search from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

Given("「初版」から「最新版」に編集した投稿の更新依頼がある", ({ delivery }) => {
  const job = { id: "1", sequence: 3n, lease: "test" };
  const at = new Date(0);
  delivery.send = search.indexStep({
    claim: async () => job,
    read: async () =>
      delivery.erased
        ? { id: "1", erased: true as const }
        : {
            id: "1",
            guildId: "1",
            channelId: "2",
            author: "合成",
            createdAt: at,
            deletedAt: null,
            current: 2,
            versions: ["初版", "最新版"].map((content, i) => ({
              revision: i + 1,
              content,
              at,
              files: [],
            })),
          },
    retry: async () => {
      delivery.actions.push("retry");
    },
    complete: async () => {
      delivery.actions.push("done");
    },
    prepare: async () => {},
    write: async (document) => {
      if (delivery.offline) throw Error("offline");
      delivery.written.push(document);
    },
  });
});
When("検索が止まった状態で依頼を送る", async ({ delivery }) => {
  delivery.offline = true;
  await delivery.send?.();
});
Then("依頼は完了せず、再試行の対象として残る", ({ delivery }) => {
  expect(delivery.actions).toEqual(["retry"]);
});
When("検索が復帰して同じ依頼を送り直す", async ({ delivery }) => {
  delivery.offline = false;
  await delivery.send?.();
});
When("投稿が消去された後に検索が復帰して同じ依頼を送り直す", async ({ delivery }) => {
  expect(delivery.actions).toEqual(["retry"]);
  delivery.erased = true;
  delivery.offline = false;
  await delivery.send?.();
});
Then("依頼が完了し、最新の本文と編集履歴の旧版が同じ文書に含まれる", ({ delivery }) => {
  expect(delivery.actions).toEqual(["retry", "done"]);
  expect(delivery.written).toMatchObject([
    { current: 2, versions: [{ content: "初版" }, { content: "最新版" }] },
  ]);
});
Then("旧版を含む消去した内容を送らず、投稿の番号と消去済みの印だけを送る", ({ delivery }) => {
  expect(delivery.actions).toEqual(["retry", "done"]);
  expect(delivery.written).toEqual([{ id: "1", erased: true }]);
});
