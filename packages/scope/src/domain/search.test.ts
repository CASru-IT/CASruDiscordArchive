import { expect, it } from "vitest";
import * as scope from "../index.js";

const guild: scope.Guild = {
  id: "1",
  name: "保存済み",
  enabledSince: null,
  nodes: [
    { id: "1", name: "議事録", parentId: "9", kind: "thread", accessible: false, rule: "inherit" },
    { id: "2", name: "循環", parentId: "2", kind: "channel", accessible: false, rule: "inherit" },
  ],
};
it("空の指定で全体に広げない", () => {
  expect(scope.searchScope([guild], [])).toEqual({ places: [], unknown: [] });
});
it.each(["1", "2"])("親が欠落・循環しても明示した場所 %s を検索できる", (id) => {
  expect(
    scope.searchScope([guild], [{ guildId: "1", nodeId: id }], { includeThreads: false }),
  ).toEqual({ places: [{ guildId: "1", channelId: id }], unknown: [] });
});
it("手動取得向けの階層展開では不明な選択を拒否する", () => {
  expect(scope.coverage(guild, [{ guildId: "1", nodeId: "9" }])).toBeUndefined();
});
