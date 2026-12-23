import { expect, it } from "vitest";
import { capacityReader } from "./index.js";

it("保存先別の使用率の境界を判定し、計測不能時は取得を止める", () => {
  for (const [source, target] of [
    ["db", "/usage/db"],
    ["attachments", "/attachments"],
    ["search", "/usage/search"],
  ] as const) {
    for (const [used, level] of [
      [79, "normal"],
      [80, "warning"],
      [89, "warning"],
      [90, "text"],
      [94, "text"],
      [95, "stop"],
    ] as const) {
      const read = capacityReader("80,90,95", (path) => ({
        blocks: 100,
        bavail: path === target ? 100 - used : 100,
      }));
      expect(read()).toEqual({ source, level, used });
    }
    expect(
      capacityReader("80,90,95", (path) => {
        if (path === target) throw Error();
        return { blocks: 100, bavail: 5 };
      })(),
    ).toEqual({ source, level: "stop", used: null });
  }
  expect(() => capacityReader("90,80,95")).toThrow();
});
it("同率ならDB、添付、索引の順で示す", () => {
  const read = (db: number) =>
    capacityReader("80,90,95", (path) => ({
      blocks: 100,
      bavail: path === "/usage/db" ? db : 5,
    }))();
  expect(read(5).source).toBe("db");
  expect(read(6).source).toBe("attachments");
});
