import { expect, it } from "vitest";
import { criteria, query, setup } from "../adapters/opensearch/regex-delivery.integration.js";

it("正規表現検索の時間切れは0件ではなく失敗として返す", async () => {
  const { service, closed } = setup(true);
  expect(await service.page(criteria)).toEqual({ ok: false, code: "timeout" });
  expect(closed).toEqual(["pit-2", "pit-1"]);
});
it("正規表現検索のページ途中の時間切れは結果の完了として扱わない", async () => {
  const { service, closed } = setup(false);
  const first = await service.page(criteria);
  expect(first.ok).toBe(true);
  if (!first.ok) throw Error("最初のページが失敗しました");
  expect(first.hits.map((p: { id: string }) => p.id)).toEqual(["1"]);
  expect(await service.page(criteria, first.nextCursor)).toEqual({ ok: false, code: "timeout" });
  expect(closed).toEqual(["pit-2"]);
  const listing = setup(false);
  const result = await listing.service.list(query);
  expect(result.ok).toBe(true);
  if (!result.ok) throw Error("一覧を開始できませんでした");
  const iterator = result.ids[Symbol.asyncIterator]();
  expect(await iterator.next()).toEqual({ value: "1", done: false });
  await expect(iterator.next()).rejects.toMatchObject({ code: "timeout" });
  expect(listing.closed).toEqual(["pit-2"]);
});
