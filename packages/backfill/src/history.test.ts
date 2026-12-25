import type { IncomingObservation } from "@casru/archive";
import { expect, it } from "vitest";
import { periodPercent } from "./application/progress.js";

it("作成から依頼までの期間を遡り、上限や中断では終端扱いにしない", () => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const id = (days: number) => String(BigInt(firstBefore(new Date(start + days * 86400000))) - 1n);
  const requested = new Date(start + 10 * 86400000);
  expect(periodPercent(requested, id(0), null, null)).toBe(0);
  expect(periodPercent(requested, id(0), firstBefore(requested), null)).toBe(0);
  expect(periodPercent(requested, id(0), id(5), null)).toBe(50);
  expect(periodPercent(requested, id(0), id(5), "interrupted")).toBe(50);
  expect(periodPercent(requested, id(0), id(0), "limit")).toBe(99);
  expect(periodPercent(requested, id(10), id(10), null)).toBe(0);
  expect(periodPercent(requested, id(0), firstBefore(requested), "end")).toBe(100);
});

import { consume, firstBefore, type PageCursor } from "./index.js";

const cursor: PageCursor = { before: "1001", scanned: 0, added: 0 };
function post(id: string): Extract<IncomingObservation, { kind: "create" }> {
  return {
    guildId: "1",
    channelId: "101",
    id,
    kind: "create",
    author: "合成",
    content: "合成",
    createdAt: "2015-01-01T00:00:00.000Z",
    reference: null,
  };
}
it("同じミリ秒の投稿はすべて対象に含め、その次からを含めない", () => {
  const time = new Date("2026-06-01T12:34:56.789Z");
  const before = BigInt(firstBefore(time));
  expect((before - 1n) >> 22n).toBe(BigInt(time.getTime() - 1420070400000));
  expect(before & ((1n << 22n) - 1n)).toBe(0n);
});
it("IDは桁数をまたいでも新しい順で、100件目が既存でも次のページへ進む", async () => {
  const page = Array.from({ length: 100 }, (_, i) => post(String(1000 - i)));
  const next = await consume(
    cursor,
    null,
    page,
    () => true,
    async () => false,
  );
  expect(next).toMatchObject({ before: "901", scanned: 100, added: 0, reason: null });
  expect(
    await consume(
      next,
      null,
      [],
      () => true,
      async () => true,
    ),
  ).toMatchObject({ before: "901", reason: "end" });
});
it("上限以降や順序の崩れた応答でカーソルを進めない", async () => {
  for (const ids of [["1001"], ["900", "900"], ["900", "999"]]) {
    await expect(
      consume(
        cursor,
        2,
        ids.map(post),
        () => true,
        async () => true,
      ),
    ).rejects.toThrow();
  }
});
it("走査中もアクセスを再評価し、失効後の投稿には触れない", async () => {
  let seen = 0;
  const next = await consume(
    cursor,
    null,
    [post("990"), post("989")],
    () => seen === 0,
    async () => {
      seen++;
      return true;
    },
  );
  expect(next).toMatchObject({ scanned: 1, added: 1, before: "990", reason: "denied" });
  expect(seen).toBe(1);
});
