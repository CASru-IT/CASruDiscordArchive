import { expect } from "@playwright/test";
import * as scope from "../../packages/scope/src/index.js";
import { Then } from "../fixtures.ts";

function guild(id: string): scope.Guild {
  const node = (key: string, kind: scope.Node["kind"], parentId: string | null): scope.Node => ({
    id: key,
    name: "雑談",
    kind,
    parentId,
    rule: "exclude",
    accessible: false,
    removed: true,
  });
  return {
    id,
    name: "保存済み",
    enabledSince: null,
    source: "left",
    nodes: [
      node("10", "category", null),
      node("11", "channel", "10"),
      node("12", "thread", "11"),
      node("13", "thread", "11"),
      node("14", "channel", null),
    ],
  };
}
const guilds = [guild("1"), guild("2")];
const select = (guildId: string, nodeId: string | null) => ({ guildId, nodeId });
const channel = select("1", "11");
function places(roots: scope.Selection[], includeThreads?: boolean) {
  const result = scope.searchScope(guilds, roots, { includeThreads: includeThreads ?? true });
  expect(result.unknown).toEqual([]);
  return result.places.map((p) => `${p.guildId}/${p.channelId}`).sort();
}
Then("現在のチャンネルとその配下の全スレッドだけを検索する", async () => {
  const result = scope.searchScope(guilds, [channel]);
  expect(result.places.map((p) => p.channelId).sort()).toEqual(["11", "12", "13"]);
  expect(result.places.every((p) => p.guildId === "1")).toBe(true);
});
Then("保存対象から外れた場所も含め、同名の場所を区別して一度ずつ検索する", async () => {
  expect(
    places([select("1", "10"), channel, channel, select("2", null), select("2", "12")]),
  ).toEqual(["1/11", "1/12", "1/13", "2/11", "2/12", "2/13", "2/14"]);
});
Then("チャンネル直下と明示的に選んだスレッドだけを検索する", async () => {
  expect(places([channel, select("1", "12")], false)).toEqual(["1/11", "1/12"]);
});
Then("不明な範囲を該当なしや部分的な検索と区別する", async () => {
  const missing = select("1", "99"),
    absent = select("3", null);
  const result = scope.searchScope(guilds, [channel, missing, absent, missing]);
  expect(result.unknown).toEqual([missing, absent]);
  expect(result.places).toHaveLength(3);
});
