import { expect, it } from "vitest";
import { decide, type Guild, type Node, reopenedIds } from "./selection.js";

const category: Node = {
  id: "10",
  name: "運営",
  kind: "category",
  parentId: null,
  rule: "exclude",
  accessible: true,
};
const channel: Node = {
  ...category,
  id: "11",
  name: "記録",
  kind: "channel",
  parentId: "10",
  rule: "inherit",
};
const thread: Node = { ...channel, id: "12", kind: "thread", parentId: "11" };
const guild: Guild = {
  id: "1",
  name: "例",
  enabledSince: "2026-01-01T00:00:00.000Z",
  nodes: [category, channel, thread],
};

it("サーバーは明示的に有効化する", () => {
  expect(decide({ ...guild, enabledSince: null }, "11")).toBe("disabled");
});
it("カテゴリの除外を継承し明示した例外を改名後も優先する", () => {
  expect(decide(guild, "12")).toBe("excluded");
  const changed = {
    ...guild,
    nodes: [category, { ...channel, name: "変更済", rule: "include" as const }, thread],
  };
  expect(decide(changed, "11")).toBe("included");
  expect(decide(changed, "12")).toBe("included");
});
it("カテゴリ外へ移動後は現在の階層を使う", () => {
  expect(decide({ ...guild, nodes: [{ ...channel, parentId: null }, thread] }, "12")).toBe(
    "included",
  );
});
it("不明な階層、循環や権限不足を許可しない", () => {
  expect(decide(guild, "99")).toBe("unknown");
  expect(decide({ ...guild, nodes: [thread] }, "12")).toBe("unknown");
  expect(decide({ ...guild, nodes: [{ ...channel, parentId: "11", rule: "include" }] }, "11")).toBe(
    "unknown",
  );
  expect(
    decide(
      { ...guild, nodes: [category, { ...channel, accessible: false, rule: "include" }, thread] },
      "12",
    ),
  ).toBe("denied");
});
it("除外の直接設定は移動後も残り、継承は新しいカテゴリに従う", () => {
  const parent = { ...category, id: "55", rule: "include" as const };
  const moved = { ...channel, parentId: "55" };
  expect(decide({ ...guild, nodes: [parent, moved, thread] }, "12")).toBe("included");
  expect(decide({ ...guild, nodes: [parent, { ...moved, rule: "exclude" }, thread] }, "12")).toBe(
    "excluded",
  );
});
it("親不明とカテゴリなしを区別し、例外で閲覧権限を超えない", () => {
  expect(decide({ ...guild, nodes: [{ ...channel, rule: "include" }] }, "11")).toBe("unknown");
  expect(
    decide(
      {
        ...guild,
        nodes: [
          { ...category, accessible: false },
          { ...channel, rule: "include" },
        ],
      },
      "11",
    ),
  ).toBe("denied");
  expect(
    decide({ ...guild, nodes: [category, channel, { ...thread, rule: "include" }] }, "12"),
  ).toBe("excluded");
});
it("新しく検出したスレッドの初投稿は復帰時刻で切り捨てない", () => {
  const before = { ...guild, nodes: [category, channel] };
  const after: Guild = { ...guild, nodes: [category, { ...channel, rule: "include" }, thread] };
  expect(reopenedIds(before, after)).toEqual(["11"]);
  expect(reopenedIds(guild, after)).toEqual(["11", "12"]);
});
