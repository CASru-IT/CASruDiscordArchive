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

it("大量の新着と途中補完が重なっても、閲覧中の投稿と補完分を一緒に読み直せる", async () => {
  const saved = posts(1, 222);
  const read = saved.slice(0, 122).filter((row) => row.id !== "8");
  const fresh = await reloadBackfill(read, saved.slice(-100), undefined, async (id) => {
    const index = saved.findIndex((row) => row.id === id);
    return saved.slice(Math.max(0, index - 49), index + 51);
  });
  expect(fresh.rows.slice(0, 122)).toEqual(saved.slice(0, 122));
});

it("補完の応答を待つ間に移動した先から読み続けられる", async () => {
  const saved = posts(1, 271);
  const read = [...saved.slice(0, 20), ...saved.slice(-101)];
  let visible = "1";
  const fresh = await reloadBackfill(
    read,
    saved.slice(-100),
    undefined,
    async (id) => {
      visible = "263";
      const index = saved.findIndex((row) => row.id === id);
      return saved.slice(Math.max(0, index - 49), index + 51);
    },
    () => visible,
  );
  expect(fresh.rows.some((row) => row.id === visible)).toBe(true);
});
