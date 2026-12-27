import { expect, it } from "vitest";
import * as search from "../index.js";

const place = { guildId: "1", channelId: "2" };
const gap = 36 * 3600000;
const post = (n: number) => ({
  ...place,
  id: String(n),
  createdAt: new Date(n),
  current: 1,
  revision: 1,
  content: String(n),
  images: [],
  reference: null,
});
const reply = (id: string) => ({ kind: "reply" as const, id });
const range = (n: number) => Array.from({ length: n }, (_, i) => post(i + 1));
it("保存先やモデルに接続せず生成単位を取得できる", () => {
  expect(search).toHaveProperty("vectorUnits");
});
it.each([
  [1, []],
  [2, [1]],
  [9, [1]],
  [10, [1]],
  [11, [1, 2]],
  [13, [1, 4]],
  [15, [1, 6]],
  [16, [1, 6, 7]],
] as const)("末尾まで%d投稿を数える", (n, starts) => {
  const result = search.vectorUnits(place, range(n).reverse());
  expect(result.conversations.map((c) => Number(c.primary[0]))).toEqual(starts);
  if (n > 1) expect(result.conversations.at(-1)?.primary.at(-1)).toEqual(String(n));
});
it("隣同士の36時間で分け、区間全体の長さでは分けない", () => {
  const rows = [0, gap - 1, gap * 2 - 2, gap * 3 - 2].map((at, i) => ({
    ...post(i + 1),
    createdAt: new Date(at),
  }));
  expect(search.vectorUnits(place, rows).conversations.map((c) => c.primary)).toEqual([
    ["1", "2", "3"],
  ]);
});
it("同時刻は十進IDで並べ、遅れて保存された過去版を除く", () => {
  const id = "9007199254740993";
  const a = { ...post(1), id };
  const result = search.vectorUnits(place, [
    a,
    { ...a, id: "9007199254740992" },
    a,
    { ...a, revision: 2, content: "旧版", images: [{ id: "10", status: "saved" }] },
  ]);
  expect(result.conversations).toEqual([
    { primary: ["9007199254740992", id], replies: [], text: "発言: 1\n発言: 1" },
  ]);
  expect(result.images).toEqual([]);
});
it("消去済みと参照不可を除き、保存済みの画像だけを単独でも残す", () => {
  const a = {
    ...post(1),
    content: "",
    images: [
      { id: "11", status: "saved" as const },
      { id: "12", status: "pending" as const },
    ],
  };
  const rows = [a, { ...a, id: "3", erased: true }, { ...a, id: "4", inaccessible: true }, post(5)];
  const result = search.vectorUnits(place, rows);
  expect(result.images).toEqual([{ messageId: "1", attachmentId: "11" }]);
  expect(result.conversations).toEqual([]);
  expect(search.vectorUnits(place, [a]).images).toEqual(result.images);
});
it("補完後に同じ場所だけをたどり循環、転送、重複を止める", () => {
  const old = { ...post(1), reference: reply("1") };
  const recent = { ...post(2), reference: reply("1"), createdAt: new Date(gap + 1) };
  expect(search.vectorUnits(place, [recent]).conversations).toEqual([]);
  for (const extra of [
    { guildId: "7" },
    { channelId: "8" },
    { inaccessible: true },
    { erased: true },
  ])
    expect(search.vectorUnits(place, [recent, { ...old, ...extra }]).conversations).toEqual([]);
  expect(
    search.vectorUnits(place, [{ ...recent, reference: { kind: "forward", id: "1" } }, old])
      .conversations,
  ).toEqual([]);
  const rows = [old, recent, { ...recent, id: "3" }];
  expect(search.vectorUnits(place, rows).conversations[0]?.replies).toEqual(["1"]);
  expect(old.reference).toEqual(reply("1"));
});
it("上限ちょうどを含め、超過時は投稿の切れ目で組み直す", () => {
  const max = Buffer.byteLength("発言: 1\n発言: 2");
  const result = search.vectorUnits(place, range(4), max);
  expect(result.conversations.map((c) => c.primary)).toEqual([
    ["1", "2"],
    ["2", "3"],
    ["3", "4"],
  ]);
  const oversized = search.vectorUnits(
    place,
    [{ ...post(1), content: "長文".repeat(30) }, post(2), post(3)],
    max,
  );
  expect(oversized.skipped).toContainEqual({ id: "1", reason: "limit" });
  expect(oversized.conversations[0]?.primary).toEqual(["2", "3"]);
  const replyOnly = search.vectorUnits(
    place,
    [post(1), { ...post(2), createdAt: new Date(gap + 1), reference: reply("1") }],
    max - 1,
  );
  expect(replyOnly.skipped).toContainEqual({ id: "2", reason: "limit" });
  expect(replyOnly.conversations).toHaveLength(0);
});
it("上限で遠い返信元を外しても直接の返信元を残す", () => {
  const rows = [
    post(1),
    { ...post(2), reference: reply("1") },
    { ...post(3), reference: reply("2"), createdAt: new Date(gap + 2) },
  ];
  expect(
    search.vectorUnits(place, rows, Buffer.byteLength("発言: 2\n発言: 3")).conversations.at(-1)
      ?.replies,
  ).toEqual(["2"]);
});
