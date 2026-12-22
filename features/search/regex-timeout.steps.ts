import { expect } from "@playwright/test";
import {
  criteria,
  query,
  setup,
} from "../../packages/search/src/adapters/opensearch/regex-delivery.integration.js";
import { Then, When } from "../fixtures.ts";

const results = new WeakMap<object, unknown[]>();
When("正規表現検索で部分ヒット付きの時間切れとHTTP 500の時間切れが起きる", async ({ search }) => {
  const first = setup(true);
  const later = setup(false, "http");
  const page = await later.service.page(criteria);
  const next = page.ok ? await later.service.page(criteria, page.nextCursor) : page;
  const listing = setup(false, "http");
  const list = await listing.service.list(query);
  let item: unknown;
  let error: unknown;
  if (list.ok) {
    const iterator = list.ids[Symbol.asyncIterator]();
    item = await iterator.next();
    try {
      await iterator.next();
    } catch (reason) {
      error = reason;
    }
  }
  results.set(search, [await first.service.page(criteria), page, next, item, error]);
});
Then("該当なしや検索完了にせず時間切れを返す", ({ search }) => {
  const [first, page, next, item, error] = results.get(search) ?? [];
  expect(first).toEqual({ ok: false, code: "timeout" });
  expect(page).toMatchObject({ ok: true, hits: [{ id: "1" }] });
  expect(next).toEqual({ ok: false, code: "timeout" });
  expect(item).toEqual({ value: "1", done: false });
  expect(error).toMatchObject({ code: "timeout" });
});
