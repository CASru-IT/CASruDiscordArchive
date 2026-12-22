import { expect, it } from "vitest";
import { project } from "../index.js";

const at = new Date("2026-01-01T00:00:00Z");
const file = { id: "7", name: "a.png", size: 10, key: "private", status: "saved" };
const message = {
  id: "1",
  guildId: "2",
  channelId: "3",
  author: "4",
  createdAt: at,
  deletedAt: new Date(3000000000000),
  current: 2,
  versions: [
    { revision: 1, at, content: "初版", files: [file] },
    { revision: 2, at: new Date(at.getTime() + 1), content: "編集", files: [] },
  ],
};
it("Discord削除後も投稿者、日時、各版の判定情報と拡張子を残し、保存先と転送状態を除く", () => {
  const shared = {
    id: "1",
    author: "4",
    createdAt: at.toISOString(),
    edited: true,
    deleted: true,
  };
  expect(project(message)).toEqual({
    ...message,
    createdAt: at.toISOString(),
    deletedAt: message.deletedAt.toISOString(),
    erased: false,
    versions: [
      {
        revision: 1,
        current: false,
        ...shared,
        at: at.toISOString(),
        content: "初版",
        files: [{ id: "7", name: "a.png", size: 10, extensions: ["png"] }],
      },
      {
        revision: 2,
        current: true,
        ...shared,
        at: new Date(at.getTime() + 1).toISOString(),
        content: "編集",
        files: [],
      },
    ],
  });
});
it("未編集・初回編集済み・同時刻編集・遅れた旧版ごとに最新版と編集削除状態を判定する", () => {
  const base = { guildId: "2", channelId: "3", author: "4", createdAt: at, deletedAt: null };
  const unedited = project({
    ...base,
    id: "10",
    current: 1,
    versions: [{ revision: 1, at, content: "そのまま", files: [] }],
  });
  expect(unedited).toMatchObject({
    versions: [{ revision: 1, current: true, id: "10", edited: false, deleted: false }],
  });
  const firstSeenEdited = project({
    ...base,
    id: "11",
    current: 1,
    versions: [{ revision: 1, at: new Date(at.getTime() + 1000), content: "既編集", files: [] }],
  });
  expect(firstSeenEdited).toMatchObject({
    versions: [{ revision: 1, current: true, id: "11", edited: true, deleted: false }],
  });
  const sameTimeEdit = project({
    ...base,
    id: "12",
    current: 2,
    versions: [
      { revision: 1, at, content: "初版", files: [] },
      { revision: 2, at, content: "同時刻編集", files: [] },
    ],
  });
  expect(sameTimeEdit).toMatchObject({
    versions: [
      { revision: 1, current: false, id: "12", edited: true, deleted: false },
      { revision: 2, current: true, id: "12", edited: true, deleted: false },
    ],
  });
  const lateRevision = project({
    ...base,
    id: "13",
    current: 2,
    versions: [
      { revision: 1, at, content: "初版", files: [] },
      { revision: 2, at: new Date(at.getTime() + 2000), content: "最新", files: [] },
      { revision: 3, at: new Date(at.getTime() + 1000), content: "遅着", files: [] },
    ],
  });
  expect(lateRevision).toMatchObject({
    versions: [
      { revision: 1, current: false, edited: true, deleted: false },
      { revision: 2, current: true, edited: true, deleted: false },
      { revision: 3, current: false, edited: true, deleted: false },
    ],
  });
});
it("添付の拡張子は大小文字と末尾空白を正規化し複合拡張子と境界値を判定する", () => {
  const exact50 = "a".repeat(50);
  const cases: [string, string[]][] = [
    ["写真.PNG", ["png"]],
    ["配布.TAR.gz  \t", ["gz", "tar.gz"]],
    ["backup.v1.tar.gz", ["gz", "tar.gz", "v1.tar.gz"]],
    ["偽装.exe.txt", ["txt", "exe.txt"]],
    ["exe", []],
    ["末尾ドット.", []],
    ["", []],
    [".env", ["env"]],
    [".tar.gz", ["gz", "tar.gz"]],
    ["tar.gz", ["gz"]],
    ["a..tar.gz", ["gz", "tar.gz"]],
    ["会議.資料.tar.gz", ["gz", "tar.gz"]],
    ["会議 資料.tar.gz", ["gz", "tar.gz"]],
    ["記録.日本語", []],
    ["設計.c++", ["c++"]],
    [`境界.${exact50}`, [exact50]],
    [`超過.${"a".repeat(51)}`, []],
    [`複合超過.${"a".repeat(48)}.gz`, ["gz"]],
  ];
  const projected = project({
    id: "20",
    guildId: "2",
    channelId: "3",
    author: "4",
    createdAt: at,
    deletedAt: null,
    current: 1,
    versions: [
      {
        revision: 1,
        at,
        content: "",
        files: cases.map(([name], i) => ({ id: String(i + 1), name, size: 1 })),
      },
    ],
  });
  expect(projected.erased).toBe(false);
  if (projected.erased) return;
  const got = projected.versions[0]?.files.map(
    (f) => [f.name, (f as { extensions?: string[] }).extensions] as const,
  );
  expect(got).toEqual(cases);
});
it("管理者が消去した投稿には識別子と消去状態だけを残す", () => {
  expect(project({ id: "1", erased: true })).toEqual({ id: "1", erased: true });
});
