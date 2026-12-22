import { expect, it } from "vitest";
import { parseSearchInput } from "./query";

it("本文と投稿者と履歴指定を同じ欄から組み合わせる", () => {
  expect(parseSearchInput("学祭 from:佐藤 history:true")).toEqual({
    ok: true,
    condition: {
      type: "and",
      clauses: [
        { type: "text", value: "学祭" },
        { type: "author", value: "佐藤" },
      ],
    },
    history: true,
    includeThreads: true,
  });
});
it("括弧とAND・OR・NOTと正規表現を構造化する", () => {
  expect(parseSearchInput('(学祭 OR regex:"展示.*準備") AND NOT is:deleted')).toEqual({
    ok: true,
    condition: {
      type: "and",
      clauses: [
        {
          type: "or",
          clauses: [
            { type: "text", value: "学祭" },
            { type: "regex", value: "展示.*準備" },
          ],
        },
        { type: "not", clause: { type: "deleted", value: true } },
      ],
    },
    history: false,
    includeThreads: true,
  });
});
it("添付・日時・ID・編集状態とスレッド除外を表す", () => {
  expect(
    parseSearchInput(
      'has:attachment ext:pdf file:"議事 録" after:2026-05-01T00:00:00Z before:2026-05-31T00:00:00Z id:123 is:edited threads:false',
    ),
  ).toEqual({
    ok: true,
    condition: {
      type: "and",
      clauses: [
        { type: "hasAttachment", value: true },
        { type: "attachmentExtension", value: "pdf" },
        { type: "attachmentName", value: "議事 録" },
        { type: "createdAt", from: "2026-05-01T00:00:00Z" },
        { type: "createdAt", to: "2026-05-31T00:00:00Z" },
        { type: "messageId", value: "123" },
        { type: "edited", value: true },
      ],
    },
    history: false,
    includeThreads: false,
  });
});
it("途中の式と未知の条件を拒否して原因を示す", () => {
  for (const input of ["学祭 OR", "(学祭", "from:", "unknown:値", "history:maybe"])
    expect(parseSearchInput(input)).toMatchObject({ ok: false, message: expect.any(String) });
});
it("引用された正規表現のバックスラッシュを保持する", () => {
  const result = parseSearchInput('regex:"[0-9]\\d+"');
  expect(result).toMatchObject({ ok: true, condition: { type: "regex", value: "[0-9]\\d+" } });
});
it("履歴とスレッド指定を否定やORの対象にせず、矛盾を拒否する", () => {
  for (const input of [
    "学祭 NOT history:true",
    "history:true OR 学祭",
    "学祭 OR threads:false",
    "学祭 history:true history:false",
  ]) {
    expect(parseSearchInput(input)).toMatchObject({ ok: false, message: expect.any(String) });
  }
});
it("検索欄の投稿IDと日時と逆転した日時を送信前に拒否する", () => {
  for (const input of [
    "id:abc",
    "after:abc",
    "after:2026-05-10T00:00:00Z before:2026-05-01T00:00:00Z",
  ])
    expect(parseSearchInput(input)).toMatchObject({ ok: false, message: expect.any(String) });
});
it("引用されたORを演算子ではなく本文として扱う", () => {
  expect(parseSearchInput('"OR"')).toMatchObject({
    ok: true,
    condition: { type: "text", value: "OR" },
  });
});
it("正規表現も共有する構文検証で拒否する", () => {
  expect(parseSearchInput('regex:"["')).toMatchObject({
    ok: false,
    message: "正規表現の構文が不正です",
  });
});
