import { expect, it } from "vitest";
import { refreshRange } from "./conversationRange";

const posts = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: String(start + i) }));

it("取得済みの前後に投稿が増えても、読んでいた範囲から両端に進める", () => {
  const read = posts(1, 121);
  expect(refreshRange(read, posts(22, 100))).toEqual({ rows: read, before: true, after: false });
  expect(refreshRange(read, posts(11, 100), "60")).toEqual({
    rows: read,
    before: true,
    after: true,
  });
  expect(refreshRange(read, posts(122, 100))).toEqual({ rows: read, before: true, after: true });
});
