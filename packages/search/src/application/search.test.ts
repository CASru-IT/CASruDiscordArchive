import { expect, it } from "vitest";
import * as search from "../index.js";

const query: search.ResolvedSearchQuery = {
  places: [{ guildId: "1", channelId: "11" }],
  condition: { type: "text", value: "学祭" },
  includeHistory: false,
};
const criteria: search.SearchCriteria = {
  scope: { selection: [{ guildId: "1", nodeId: "11" }] },
  condition: query.condition,
};
function prepare(change: Partial<search.SearchIndex> = {}, broken?: { posts: Error }) {
  const open = new Set<string>();
  const queries: search.ResolvedSearchQuery[] = [];
  // Newest first. The archive says that post 3 belongs to another channel.
  const ids = ["5", "4", "3", "2", "1"];
  const ports: search.SearchPorts = {
    guilds: async () => [
      {
        id: "1",
        name: "合成",
        enabledSince: null,
        nodes: ["11", "12"].map((id) => ({
          id,
          name: "雑談",
          kind: "channel" as const,
          parentId: null,
          rule: "inherit" as const,
          accessible: true,
        })),
      },
    ],
    pending: async () => false,
    posts: async (wanted) => {
      if (broken) throw broken.posts;
      return wanted.map((id) => ({
        id,
        guildId: "1",
        channelId: id === "3" ? "12" : "11",
        author: "合成",
        content: "学祭",
        createdAt: new Date(Number(id)),
        deletedAt: null,
        edited: false,
      }));
    },
    index: {
      open: async () => {
        const snapshot = `snapshot-${open.size}`;
        open.add(snapshot);
        return snapshot;
      },
      read: async (snapshot, asked, after, size) => {
        queries.push(asked);
        const from = after ? ids.indexOf(after[1]) + 1 : 0;
        const candidates = ids
          .slice(from, from + size)
          .map((id) => ({ id, position: [Number(id), id] as const }));
        return { snapshot, candidates };
      },
      close: async (snapshot) => {
        open.delete(snapshot);
      },
      ...change,
    },
  };
  return { open, queries, service: search.createSearch(ports, { pageSize: 2 }) };
}
async function listed(service: search.SearchService) {
  const result = await service.list(query);
  if (!result.ok) throw Error(result.code);
  return result.ids;
}
const failed = (code: "timeout" | "unavailable") => async () => {
  throw new search.SearchError(code);
};

it("壊れた続きの位置では検索せず、無効と知らせる", async () => {
  const { service, queries, open } = prepare();
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  for (const cursor of ["", "壊れた値", "e30", encode(null), encode([]), encode({ snapshot: 1 })])
    expect(await service.page(criteria, cursor), cursor).toEqual({
      ok: false,
      code: "invalid_cursor",
    });
  expect(queries).toEqual([]);
  expect(open.size).toBe(0);
});

it("解決した範囲と履歴の指定を索引へ渡し、正本の場所が範囲外の候補は返さない", async () => {
  const { service, queries } = prepare();
  const first = await service.page(criteria);
  const history = await service.page({ ...criteria, includeHistory: true });
  expect(queries[0]).toEqual(query);
  expect(queries.at(-1)).toEqual({ ...query, includeHistory: true });
  expect(history.ok).toBe(true);
  if (!first.ok) throw Error(first.code);
  const second = await service.page(criteria, first.nextCursor);
  if (!second.ok) throw Error(second.code);
  expect([...first.hits, ...second.hits].map((post) => post.id)).toEqual(["5", "4", "2", "1"]);
});

it("最後まで読んだ検索と、途中でやめた全件の列挙は、索引の読み取り位置を解放する", async () => {
  const { service, open } = prepare();
  let cursor: string | null = null;
  do {
    const page: search.SearchPage | search.SearchFailure = await service.page(criteria, cursor);
    if (!page.ok) throw Error(page.code);
    cursor = page.nextCursor;
    expect(open.size).toBe(cursor === null ? 0 : 1);
  } while (cursor !== null);

  for await (const id of await listed(service)) {
    expect(id).toBe("5");
    expect(open.size).toBe(1);
    break;
  }
  expect(open.size).toBe(0);
  const ids: string[] = [];
  for await (const id of await listed(service)) ids.push(id);
  expect(ids).toEqual(["5", "4", "2", "1"]);
  expect(open.size).toBe(0);
});

it("続きを渡せずに失敗した検索も索引の読み取り位置を解放する", async () => {
  const { service, open } = prepare({ read: failed("timeout") });
  expect(await service.page(criteria)).toEqual({ ok: false, code: "timeout" });
  expect(open.size).toBe(0);
  await expect(
    (async () => {
      for await (const _ of await listed(service)) throw Error("結果はないはず");
    })(),
  ).rejects.toMatchObject({ code: "timeout" });
  expect(open.size).toBe(0);
});

it("読み取り位置を解放できなくても、見つかった投稿を失わない", async () => {
  const { service } = prepare({ close: failed("unavailable") });
  const ids: string[] = [];
  for await (const id of await listed(service)) ids.push(id);
  expect(ids).toEqual(["5", "4", "2", "1"]);
});

it("正本を読めないときは、該当なしにも検索側の障害にも見せない", async () => {
  const error = Error("DBに接続できません");
  const { service, open } = prepare({}, { posts: error });
  await expect(service.page(criteria)).rejects.toBe(error);
  expect(open.size).toBe(0);
});
