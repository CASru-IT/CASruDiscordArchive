import { expect } from "@playwright/test";
import * as search from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

const at = new Date(0);
function post(id: string, ...texts: string[]): search.Snapshot {
  return {
    id,
    guildId: "4",
    channelId: "411",
    createdAt: at,
    author: "合成",
    deletedAt: null,
    current: texts.length,
    versions: texts.map((content, i) => ({ revision: i + 1, content, at, files: [] })),
  };
}
function sample() {
  const rows = new Map<string, search.Snapshot>([
    ["1", post("1", "初版")],
    ["2", post("2", "消去前")],
  ]);
  const docs = new Map<string, search.SearchDocument>();
  let active = "old",
    cursor = 0;
  const pages = ["1", "2"];
  const rebuild = {
    enqueue: async () => {
      const id = pages[cursor++];
      if (!id) return false;
      docs.set(id, search.project(rows.get(id) ?? { id, erased: true }));
      return true;
    },
    ids: async (after: string) => [...rows.keys()].filter((id) => id > after),
    read: async (id: string) => rows.get(id) ?? { id, erased: true as const },
    documents: async (ids: string[]) => ids.map((id) => docs.get(id)),
    count: async () => [...docs.values()].filter((d) => !d.erased).length,
    finish: async (ok: boolean) => {
      if (ok) active = "new";
    },
  };
  return { rows, docs, rebuild, active: () => active };
}
const states = new WeakMap<object, ReturnType<typeof sample>>();
function scenario(state: object) {
  const value = states.get(state);
  expect(value).toBeDefined();
  if (!value) throw Error("前提がありません");
  return value;
}
Given("新索引への投入が一部まで完了した", async ({ search: state }) => {
  const s = sample();
  states.set(state, s);
  await s.rebuild.enqueue();
});
When("再開している間に投稿の作成と編集と消去があった", async ({ search: state }) => {
  const s = scenario(state);
  for (const value of [
    post("1", "初版", "編集"),
    post("3", "新着"),
    { id: "2", erased: true as const },
  ]) {
    s.rows.set(value.id, value);
    s.docs.set(value.id, search.project(value));
  }
});
Then("正本の全版と消去状態を照合してから新索引を公開する", async ({ search: state }) => {
  const s = scenario(state);
  expect(s.active()).toBe("old");
  await search.rebuild(s.rebuild);
  expect(s.active()).toBe("new");
});
Given("新索引への投入が完了した", async ({ search: state }) => {
  const s = sample();
  states.set(state, s);
  while (await s.rebuild.enqueue()) {
    /* 全件投入 */
  }
});
When("新索引に正本と異なる本文が残っていた", async ({ search: state }) => {
  scenario(state).docs.set("1", search.project(post("1", "破損")));
});
Then("参照先は旧索引のまま維持される", async ({ search: state }) => {
  const s = scenario(state);
  expect(await search.rebuild(s.rebuild)).toBe(false);
  expect(s.active()).toBe("old");
});
