import { expect, it } from "vitest";
import { refreshRange, reloadBackfill } from "./conversationRange";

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

it("手動取得で読んだ範囲の途中に補完された投稿も重複せずに読める", async () => {
  const saved = posts(1, 122);
  for (const gap of ["8", "23"]) {
    const read = saved.filter((row) => row.id !== gap);
    const fresh = await reloadBackfill(read, saved.slice(-100), undefined, async (id) => {
      const index = saved.findIndex((row) => row.id === id);
      return saved.slice(Math.max(0, index - 49), index + 51);
    });
    expect(fresh.rows).toEqual(saved);
  }
});
