import { expect } from "@playwright/test";
import { ensureIndex, InvalidIndex } from "../../packages/search/src/adapters/opensearch/index.js";
import * as search from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

const at = new Date(0);
const previousMappings = {
  dynamic: "strict",
  properties: {
    id: { type: "keyword" },
    erased: { type: "boolean" },
    guildId: { type: "keyword" },
    channelId: { type: "keyword" },
    author: { type: "keyword" },
    createdAt: { type: "date" },
    deletedAt: { type: "date" },
    current: { type: "integer" },
    versions: {
      type: "nested",
      dynamic: "strict",
      properties: {
        revision: { type: "integer" },
        at: { type: "date" },
        content: {
          type: "text",
          analyzer: "kuromoji",
          fields: { raw: { type: "keyword", ignore_above: 8191 } },
        },
        files: {
          type: "nested",
          dynamic: "strict",
          properties: {
            id: { type: "keyword" },
            name: {
              type: "text",
              analyzer: "kuromoji",
              fields: { raw: { type: "keyword", ignore_above: 8191 } },
            },
            size: { type: "long" },
          },
        },
      },
    },
  },
};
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
function sample(
  initial: [string, search.Snapshot][] = [
    ["1", post("1", "初版")],
    ["2", post("2", "消去前")],
  ],
) {
  const rows = new Map<string, search.Snapshot>(initial);
  const docs = new Map<string, unknown>();
  let active = "old",
    cursor = 0;
  const pages = [...rows.keys()];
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
    count: async () =>
      [...docs.values()].filter((d) => !(d as { erased?: boolean } | undefined)?.erased).length,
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
When(
  "新索引に版ごとの情報や拡張子を持たない旧形式の文書が残っていた",
  async ({ search: state }) => {
    const s = scenario(state);
    const attachment = { id: "10", name: "配布.TAR.gz", size: 64 };
    s.rows.set("1", {
      id: "1",
      guildId: "4",
      channelId: "411",
      createdAt: at,
      author: "合成",
      deletedAt: null,
      current: 1,
      versions: [{ revision: 1, at, content: "初版", files: [attachment] }],
    });
    s.docs.set("1", {
      id: "1",
      guildId: "4",
      channelId: "411",
      author: "合成",
      createdAt: at.toISOString(),
      deletedAt: null,
      current: 1,
      erased: false,
      versions: [{ revision: 1, at: at.toISOString(), content: "初版", files: [attachment] }],
    });
  },
);
Given("添付付きの編集済み投稿と消去済み投稿が正本にある", async ({ search: state }) => {
  const editedAt = new Date(1000);
  const s = sample([
    [
      "1",
      {
        id: "1",
        guildId: "4",
        channelId: "411",
        createdAt: at,
        author: "合成",
        deletedAt: null,
        current: 2,
        versions: [
          {
            revision: 1,
            at,
            content: "初版",
            files: [{ id: "10", name: "配布.TAR.gz", size: 64 }],
          },
          { revision: 2, at: editedAt, content: "最新版", files: [] },
        ],
      },
    ],
    ["2", { id: "2", erased: true }],
  ]);
  states.set(state, s);
});
When("既存の再構築手順で新しい索引へ移行する", async ({ search: state }) => {
  const s = scenario(state);
  expect(await search.rebuild(s.rebuild)).toBe(true);
  expect(s.active()).toBe("new");
});
Then(
  "新索引の投稿には版ごとの情報と添付の拡張子がそろい、消去済み投稿には識別子と消去状態だけが残る",
  async ({ search: state }) => {
    const s = scenario(state);
    expect(s.docs.get("1")).toEqual({
      id: "1",
      guildId: "4",
      channelId: "411",
      author: "合成",
      createdAt: at.toISOString(),
      deletedAt: null,
      current: 2,
      erased: false,
      versions: [
        {
          revision: 1,
          current: false,
          id: "1",
          author: "合成",
          createdAt: at.toISOString(),
          edited: true,
          deleted: false,
          at: at.toISOString(),
          content: "初版",
          files: [{ id: "10", name: "配布.TAR.gz", size: 64, extensions: ["gz", "tar.gz"] }],
        },
        {
          revision: 2,
          current: true,
          id: "1",
          author: "合成",
          createdAt: at.toISOString(),
          edited: true,
          deleted: false,
          at: new Date(1000).toISOString(),
          content: "最新版",
          files: [],
        },
      ],
    });
    expect(s.docs.get("2")).toEqual({ id: "2", erased: true });
  },
);
Then("旧形式の索引定義は新定義と一致しないと判定される", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json({ "posts-v1": { mappings: previousMappings } })) as typeof fetch;
  try {
    await expect(ensureIndex("http://search:9200", "posts-v1", false)).rejects.toThrow(
      InvalidIndex,
    );
  } finally {
    globalThis.fetch = original;
  }
});
Then("参照先は旧索引のまま維持される", async ({ search: state }) => {
  const s = scenario(state);
  expect(await search.rebuild(s.rebuild)).toBe(false);
  expect(s.active()).toBe("old");
});
