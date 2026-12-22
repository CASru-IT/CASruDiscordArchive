import { expect } from "@playwright/test";
import * as search from "../../packages/search/src/index.js";
import { Then } from "../fixtures.ts";

async function recover(erased: boolean) {
  let offline = true,
    removed = false;
  const job = { id: "1", sequence: 3n, lease: "test" };
  const actions: string[] = [];
  const documents: search.SearchDocument[] = [];
  const at = new Date(0);
  const step = search.indexStep({
    claim: async () => job,
    read: async () =>
      removed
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
      actions.push("retry");
    },
    complete: async () => {
      actions.push("done");
    },
    prepare: async () => {},
    write: async (document) => {
      if (offline) throw Error("offline");
      documents.push(document);
    },
  });
  await step();
  expect(actions).toEqual(["retry"]);
  removed = erased;
  offline = false;
  await step();
  expect(actions).toEqual(["retry", "done"]);
  return documents;
}

Then("停止中は依頼を残し、復帰後に最新の本文と編集履歴の旧版が同じ文書に含まれる", async () => {
  expect(await recover(false)).toMatchObject([
    { current: 2, versions: [{ content: "初版" }, { content: "最新版" }] },
  ]);
});
Then("再試行で正本を読み直し、旧版を含む消去した内容を書き戻さない", async () => {
  expect(await recover(true)).toEqual([{ id: "1", erased: true }]);
});
