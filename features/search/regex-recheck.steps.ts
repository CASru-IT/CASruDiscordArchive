import { expect } from "@playwright/test";
import { createSearch, type SearchService } from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

const states = new WeakMap<object, { service: SearchService; ids: string[] }>();
Given("検索索引の確定後に正本の投稿がDiscord側で削除された", ({ search: key }) => {
  const at = new Date("2026-05-01T00:00:00Z");
  const source = {
    id: "1",
    guildId: "1",
    channelId: "11",
    author: "合成",
    createdAt: at,
    deletedAt: at,
    current: 1,
    versions: [{ revision: 1, at, content: "正本印", files: [] }],
  };
  const service = createSearch({
    guilds: async () => [
      {
        id: "1",
        name: "合成",
        enabledSince: null,
        nodes: [
          {
            id: "11",
            name: "合成",
            kind: "channel",
            parentId: null,
            rule: "inherit",
            accessible: true,
          },
        ],
      },
    ],
    pending: async () => true,
    posts: async () => [
      {
        id: "1",
        guildId: "1",
        channelId: "11",
        author: "合成",
        content: "正本印",
        createdAt: at,
        deletedAt: at,
        edited: false,
        source,
      },
    ],
    index: {
      open: async () => "pit",
      close: async () => {},
      read: async () => ({ snapshot: "pit", candidates: [{ id: "1", position: [1, "1"] }] }),
      verifyVersions: async (snapshot, _query, versions) => ({
        snapshot,
        results: versions.map((version) => ({
          exists: true,
          matches: version.known?.[JSON.stringify({ type: "deleted", value: false })] !== false,
        })),
      }),
    },
  });
  states.set(key, { service, ids: [] });
});
When("印を含み、削除されていないか存在しない語を含む投稿を検索する", async ({ search: key }) => {
  const state = states.get(key)!;
  const result = await state.service.page({
    scope: { selection: [{ guildId: "1", nodeId: "11" }] },
    condition: {
      type: "and",
      clauses: [
        { type: "regex", value: "印" },
        {
          type: "or",
          clauses: [
            { type: "deleted", value: false },
            { type: "text", value: "存在しない語" },
          ],
        },
      ],
    },
  });
  expect(result.ok).toBe(true);
  if (result.ok) state.ids = result.hits.map((hit) => hit.id);
});
Then("古い索引の削除状態ではなく正本の削除状態を使い該当なしとする", ({ search: key }) => {
  expect(states.get(key)?.ids).toEqual([]);
});

const lateStates = new WeakMap<object, { service: SearchService; code?: string }>();
Given("検索索引の確定後に遅着編集が同じ版番号の本文と添付を更新した", ({ search: key }) => {
  const at = new Date("2026-05-01T00:00:00Z");
  const source = {
    id: "1",
    guildId: "1",
    channelId: "11",
    author: "合成",
    createdAt: at,
    deletedAt: null,
    current: 2,
    versions: [
      {
        revision: 2,
        at,
        content: "新しい語 正本印",
        files: [{ id: "9", name: "new.pdf", size: 1 }],
      },
    ],
  };
  const service = createSearch({
    guilds: async () => [
      {
        id: "1",
        name: "合成",
        enabledSince: null,
        nodes: [
          {
            id: "11",
            name: "合成",
            kind: "channel",
            parentId: null,
            rule: "inherit",
            accessible: true,
          },
        ],
      },
    ],
    pending: async () => true,
    posts: async () => [
      {
        id: "1",
        guildId: "1",
        channelId: "11",
        author: "合成",
        content: "新しい語 正本印",
        createdAt: at,
        deletedAt: null,
        edited: true,
        source,
      },
    ],
    index: {
      open: async () => "pit",
      close: async () => {},
      read: async () => ({ snapshot: "pit", candidates: [{ id: "1", position: [1, "1"] }] }),
      verifyVersions: async (snapshot, _query, versions) => ({
        snapshot,
        results: versions.map((version) => ({
          exists: version.fingerprint === undefined,
          matches: true,
        })),
      }),
    },
  });
  lateStates.set(key, { service });
});
When("古い語と印を含む投稿を検索する", async ({ search: key }) => {
  const state = lateStates.get(key)!;
  const result = await state.service.page({
    scope: { selection: [{ guildId: "1", nodeId: "11" }] },
    condition: {
      type: "and",
      clauses: [
        { type: "regex", value: "印" },
        { type: "text", value: "古い語" },
      ],
    },
  });
  state.code = result.ok ? "success" : result.code;
});
Then("古い版の語句で誤一致させず検索不能を返す", ({ search: key }) => {
  expect(lateStates.get(key)?.code).toBe("unavailable");
});

const deadlineResults = new WeakMap<object, string>();
When("正規表現検索の正本取得が期限を超えて空の結果を返す", async ({ search: key }) => {
  const original = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const service = createSearch({
      guilds: async () => [
        {
          id: "1",
          name: "合成",
          enabledSince: null,
          nodes: [
            {
              id: "11",
              name: "合成",
              kind: "channel",
              parentId: null,
              rule: "inherit",
              accessible: true,
            },
          ],
        },
      ],
      pending: async () => false,
      posts: async () => {
        now = 1000;
        return [];
      },
      index: {
        open: async () => "pit",
        close: async () => {},
        read: async () => ({ snapshot: "pit", candidates: [{ id: "1", position: [1, "1"] }] }),
      },
    });
    const result = await service.page({
      scope: { selection: [{ guildId: "1", nodeId: "11" }] },
      condition: { type: "regex", value: "印" },
    });
    deadlineResults.set(key, result.ok ? "success" : result.code);
  } finally {
    Date.now = original;
  }
});
Then("空結果として完了せず時間切れを返す", ({ search: key }) => {
  expect(deadlineResults.get(key)).toBe("timeout");
});
